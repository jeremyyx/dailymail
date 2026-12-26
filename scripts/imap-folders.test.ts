import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ImapFlow } from 'imapflow';

test('IMAP folder sync', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'dailymail-imap-'));
  process.env.DATA_DIR = dataDir;
  process.env.DB_PATH = path.join(dataDir, 'test.db');
  process.env.ATTACHMENTS_DIR = path.join(dataDir, 'attachments');
  const { db } = await import('../server/db.ts');
  t.after(() => {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const { encryptSecret } = await import('../server/crypto.ts');
  const { syncMailAccount, syncThreadFlagToServerIfEnabled } = await import('../server/mailService.ts');
  db.prepare(`
    INSERT INTO accounts (id, name, email, provider, auth_type, encrypted_secret, created_at, imap_host, imap_port, two_way_sync)
    VALUES ('custom', 'Custom', 'test@example.com', 'custom', 'password', ?, ?, 'imap.example.com', 993, 1)
  `).run(encryptSecret({ password: randomUUID() }), new Date().toISOString());

  const mailboxes = [
    { path: 'INBOX', name: 'INBOX', flags: new Set<string>(), subject: '', uidValidity: 1n },
    { path: 'Rules/Reports', name: 'Reports', flags: new Set<string>(), subject: 'Report', uidValidity: 10n },
    { path: 'Rules/Billing', name: 'Billing', flags: new Set<string>(), subject: 'Invoice', uidValidity: 20n },
    { path: 'Rules', name: 'Rules', flags: new Set(['\\Noselect']), subject: 'Container', uidValidity: 1n },
    { path: 'Junk', name: 'Junk', flags: new Set(['\\Junk']), subject: 'Spam', uidValidity: 1n },
    { path: 'Archive', name: 'Archive', flags: new Set<string>(), subject: 'Archived mail', uidValidity: 1n },
    { path: 'Trash', name: 'Trash', flags: new Set<string>(), subject: 'Trashed mail', uidValidity: 1n },
    { path: 'Sent', name: 'Sent', flags: new Set<string>(), specialUse: '\\Sent', subject: 'Sent mail', uidValidity: 1n },
  ];
  const messageFlags = new Map<string, string[]>();
  const opened: string[] = [];
  const writes: string[] = [];
  const moves: string[] = [];
  t.mock.method(ImapFlow.prototype, 'connect', async function (this: ImapFlow) { this.usable = true; });
  t.mock.method(ImapFlow.prototype, 'logout', async function (this: ImapFlow) { this.usable = false; });
  t.mock.method(ImapFlow.prototype, 'close', function (this: ImapFlow) { this.usable = false; });
  t.mock.method(ImapFlow.prototype, 'list', async () => mailboxes);
  t.mock.method(ImapFlow.prototype, 'getMailboxLock', async function (this: ImapFlow, path: string) {
    const folder = mailboxes.find((mailbox) => mailbox.path === path);
    assert.ok(folder);
    opened.push(path);
    this.mailbox = { path, delimiter: '/', flags: folder.flags, uidValidity: folder.uidValidity, uidNext: 2, exists: folder.subject ? 1 : 0 };
    return { path, release() {} };
  });
  let hasReply = false;
  const sequenceFetches: string[] = [];
  let unavailable = 'Unavailable';
  t.mock.method(ImapFlow.prototype, 'search', async function (this: ImapFlow, query: { draft?: boolean; deleted?: boolean }) {
    assert.ok(this.mailbox);
    if (hasReply && this.mailbox.path === 'INBOX') return [1, 2];
    if (this.mailbox.path === unavailable) return false;
    if (this.mailbox.path === 'Old mail') return [];
    if (this.mailbox.path === 'Draft copy' && query.draft === false) return [];
    if (this.mailbox.path === 'Deleted copy' && query.deleted === false) return [];
    return this.mailbox && this.mailbox.exists ? [1] : [];
  });
  t.mock.method(ImapFlow.prototype, 'fetch', async function* (this: ImapFlow, uids: number[] | string) {
    if (typeof uids === 'string') {
      assert.ok(this.mailbox);
      sequenceFetches.push(this.mailbox.path);
      return;
    }
    const folder = this.mailbox && mailboxes.find((mailbox) => this.mailbox && mailbox.path === this.mailbox.path);
    assert.ok(folder);
    for (const uid of uids) {
      yield {
        uid,
        size: 100,
        flags: new Set(uid === 2 ? ['\\Flagged'] : messageFlags.get(folder.path)),
        source: Buffer.from(`From: sender@example.com\r\nTo: test@example.com\r\nSubject: ${folder.subject}\r\n\r\nBody`),
      };
    }
  });
  t.mock.method(ImapFlow.prototype, 'messageFlagsAdd', async function (this: ImapFlow, uids: number[], flags: string[]) {
    assert.deepEqual(uids, [1]);
    assert.deepEqual(flags, ['\\Seen']);
    assert.ok(this.mailbox);
    writes.push(this.mailbox.path);
    return true;
  });

  t.mock.method(ImapFlow.prototype, 'messageMove', async function (this: ImapFlow, uids: number[], destination: string, options: { uid: boolean }) {
    assert.deepEqual(uids, [1]);
    assert.deepEqual(options, { uid: true });
    assert.ok(this.mailbox);
    moves.push(`${this.mailbox.path} -> ${destination}`);
    return true;
  });

  await t.test('imports routed mail with an empty INBOX and skips duplicates on repeat sync', async () => {
    assert.equal((await syncMailAccount('custom')).syncedCount, 3);
    assert.deepEqual(opened, ['INBOX', 'Rules/Reports', 'Rules/Billing', 'Sent']);
    assert.deepEqual(db.prepare('SELECT subject FROM messages ORDER BY subject').all().map((row) => row.subject), [
      'Invoice', 'Report', 'Sent mail',
    ]);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM messages WHERE external_uid IS NOT NULL').get()?.count, 0);
    assert.equal((await syncMailAccount('custom')).syncedCount, 0);
  });

  mailboxes[0].subject = 'Report';
  assert.equal((await syncMailAccount('custom')).syncedCount, 1);
  const thread = db.prepare("SELECT id FROM threads WHERE subject = 'Report'").get();
  assert.ok(thread && typeof thread.id === 'string');

  await t.test('combines flags across folders and preserves them on incomplete scans', async () => {
    const readFlags = () => db.prepare('SELECT is_unread, is_starred FROM threads WHERE id = ?').get(thread.id);
    messageFlags.set('INBOX', ['\\Seen']);
    messageFlags.set('Rules/Reports', ['\\Flagged']);
    assert.equal((await syncMailAccount('custom')).syncedCount, 0);
    assert.deepEqual({ ...readFlags() }, { is_unread: 1, is_starred: 1 });
    unavailable = 'Rules/Reports';
    messageFlags.set('Rules/Billing', ['\\Seen']);
    assert.equal((await syncMailAccount('custom')).syncedCount, 0);
    assert.deepEqual({ ...readFlags() }, { is_unread: 1, is_starred: 1 });
    const invoice = db.prepare("SELECT is_unread FROM threads WHERE subject = 'Invoice'").get();
    assert.equal(invoice?.is_unread, 0);
    unavailable = 'Unavailable';
    messageFlags.set('Rules/Reports', ['\\Seen']);
    assert.equal((await syncMailAccount('custom')).syncedCount, 0);
    assert.deepEqual({ ...readFlags() }, { is_unread: 0, is_starred: 0 });
  });

  await t.test('targets the right mailbox for read, archive and trash with overlapping UIDs', async () => {
    await syncThreadFlagToServerIfEnabled('custom', thread.id, { read: true });
    assert.deepEqual(writes.sort(), ['INBOX', 'Rules/Reports']);

    await syncThreadFlagToServerIfEnabled('custom', thread.id, { archived: true });
    assert.deepEqual(moves.sort(), ['INBOX -> Archive', 'Rules/Reports -> Archive']);

    moves.length = 0;
    await syncThreadFlagToServerIfEnabled('custom', thread.id, { trashed: true });
    assert.deepEqual(moves.sort(), ['INBOX -> Trash', 'Rules/Reports -> Trash']);
  });

  await t.test('skips stale writes and imports a reused UID after UIDVALIDITY changes', async () => {
    writes.length = 0;
    moves.length = 0;
    mailboxes[1].uidValidity = 11n;
    mailboxes[1].subject = 'Replacement report';
    await syncThreadFlagToServerIfEnabled('custom', thread.id, { read: true });
    assert.deepEqual(writes, ['INBOX']);
    await syncThreadFlagToServerIfEnabled('custom', thread.id, { trashed: true });
    assert.deepEqual(moves, ['INBOX -> Trash']);
    assert.equal((await syncMailAccount('custom')).syncedCount, 1);
    assert.equal((await syncMailAccount('custom')).syncedCount, 0);
  });

  await t.test('respects search filters and continues after a failed folder', async () => {
    for (const name of ['Unavailable', 'Old mail', 'Draft copy', 'Deleted copy', 'New folder']) {
      mailboxes.push({ path: name, name, flags: new Set<string>(), subject: name, uidValidity: 1n });
    }
    assert.equal((await syncMailAccount('custom')).syncedCount, 1);
    assert.deepEqual(sequenceFetches, []);
    assert.ok(db.prepare("SELECT 1 FROM messages WHERE subject = 'New folder'").get());
  });

  await t.test('a new reply stays unread and starred on a preset IMAP account', async () => {
    db.prepare(`
      INSERT INTO accounts (id, name, email, provider, auth_type, encrypted_secret, created_at, imap_host, imap_port, two_way_sync)
      VALUES ('preset', 'Preset', 'preset@example.com', 'fastmail', 'password', ?, ?, 'imap.example.com', 993, 1)
    `).run(encryptSecret({ password: randomUUID() }), new Date().toISOString());
    opened.length = 0;
    mailboxes[0].subject = 'Conversation';
    messageFlags.set('INBOX', ['\\Seen']);
    assert.equal((await syncMailAccount('preset')).syncedCount, 2);
    assert.deepEqual(opened, ['INBOX', 'Sent']);
    hasReply = true;
    assert.equal((await syncMailAccount('preset')).syncedCount, 1);
    const row = db.prepare(`
      SELECT message_count, is_unread, is_starred FROM threads
      WHERE account_id = 'preset' AND subject = 'Conversation'
    `).get();
    assert.deepEqual({ ...row }, { message_count: 2, is_unread: 1, is_starred: 1 });
  });
});
