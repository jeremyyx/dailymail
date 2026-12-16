import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('Outlook sync keeps ordinary folders and excludes Archive and Deleted Items', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'dailymail-outlook-folders-'));
  process.env.DATA_DIR = dataDir;
  const { db } = await import('../server/db.ts');
  t.after(() => {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const { encryptSecret } = await import('../server/crypto.ts');
  const { syncMailAccount, syncThreadFlagToServerIfEnabled } = await import('../server/mailService.ts');
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO accounts (id, name, email, provider, auth_type, encrypted_secret, created_at, two_way_sync)
    VALUES ('mailbox', 'Mailbox', 'test@example.com', 'outlook', 'oauth2', ?, ?, 1)
  `).run(encryptSecret({ accessToken: 'test-token' }), now);

  const message = {
    id: 'message-1',
    conversationId: 'conversation-1',
    subject: 'Example',
    bodyPreview: 'Short preview',
    body: { contentType: 'text', content: 'Complete message body from a project folder.' },
    from: { emailAddress: { address: 'sender@example.com' } },
    receivedDateTime: now,
  };
  const messagesUrl = 'https://graph.microsoft.com/v1.0/me/messages';
  let folder = 'project-id';
  let onBodyPage = true;
  let secondPageFails = false;
  let absentFromMailbox = false;
  let archiveMissing = false;
  let nextLink = messagesUrl + '?$skiptoken=metadata2';
  const fetchGraph = t.mock.method(globalThis, 'fetch', async (input: string | URL) => {
    const url = new URL(input);
    if (url.pathname === '/v1.0/me/mailFolders/archive') {
      return archiveMissing ? new Response(null, { status: 404 }) : Response.json({ id: 'archive-id' });
    }
    if (url.pathname === '/v1.0/me/mailFolders/deleteditems') return Response.json({ id: 'trash-id' });
    assert.equal(url.origin + url.pathname, messagesUrl);
    assert.ok(url.searchParams.get('$select')?.includes('parentFolderId') || url.searchParams.has('$skiptoken'));
    const fullMessage = { ...message, parentFolderId: folder };
    if (url.searchParams.has('$filter')) {
      return Response.json({
        value: [
          ...(archiveMissing ? [] : [{ ...message, id: 'other-archived-message', parentFolderId: 'archive-id' }]),
          { ...message, id: 'other-trashed-message', parentFolderId: 'trash-id' },
        ],
        '@odata.nextLink': messagesUrl + '?$skiptoken=bodies2',
      });
    }
    if (url.searchParams.get('$skiptoken') === 'bodies2') {
      return Response.json({ value: onBodyPage ? [fullMessage] : [] });
    }
    if (!url.searchParams.has('$skiptoken')) {
      return Response.json({ value: [], '@odata.nextLink': nextLink });
    }
    if (secondPageFails) return new Response('Unavailable', { status: 503 });
    if (absentFromMailbox) return Response.json({ value: [] });
    return Response.json({ value: [{ id: message.id, conversationId: message.conversationId, parentFolderId: folder }] });
  });

  assert.equal((await syncMailAccount('mailbox')).syncedCount, 1);
  assert.equal(fetchGraph.mock.callCount(), 4);
  const flags = () => {
    const row = db.prepare('SELECT is_archived, is_trashed FROM threads').get();
    return [row?.is_archived, row?.is_trashed];
  };
  assert.deepEqual(flags(), [0, 0]);
  assert.equal(db.prepare('SELECT body_text FROM messages').get()?.body_text, message.body.content);

  onBodyPage = false;
  assert.equal((await syncMailAccount('mailbox')).syncedCount, 0);
  assert.equal(fetchGraph.mock.callCount(), 10);
  assert.deepEqual(flags(), [0, 0]);

  folder = 'archive-id';
  secondPageFails = true;
  await assert.rejects(syncMailAccount('mailbox'), /Microsoft Graph error.*503/);
  assert.deepEqual(flags(), [0, 0]);

  secondPageFails = false;
  nextLink = 'https://example.com/?$skiptoken=metadata2';
  const callsBeforeInvalidLink = fetchGraph.mock.callCount();
  await assert.rejects(syncMailAccount('mailbox'), /invalid message pagination link/);
  assert.equal(fetchGraph.mock.callCount(), callsBeforeInvalidLink + 5);
  assert.deepEqual(flags(), [0, 0]);

  nextLink = messagesUrl + '?$skiptoken=metadata2';
  absentFromMailbox = true;
  await syncMailAccount('mailbox');
  assert.deepEqual(flags(), [0, 0]);
  absentFromMailbox = false;

  assert.equal((await syncMailAccount('mailbox')).syncedCount, 0);
  assert.deepEqual(flags(), [1, 0]);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM messages').get()?.count, 1);

  folder = 'trash-id';
  assert.equal((await syncMailAccount('mailbox')).syncedCount, 0);
  assert.deepEqual(flags(), [0, 1]);

  folder = 'inbox-id';
  assert.equal((await syncMailAccount('mailbox')).syncedCount, 0);
  assert.deepEqual(flags(), [0, 0]);

  archiveMissing = true;
  folder = 'project-id';
  assert.equal((await syncMailAccount('mailbox')).syncedCount, 0);
  assert.deepEqual(flags(), [0, 0]);

  // Moving out of Outlook's Deleted Items must leave a local Archive action in place.
  db.prepare('UPDATE threads SET is_archived = 1').run();
  folder = 'trash-id';
  await syncMailAccount('mailbox');
  assert.deepEqual(flags(), [1, 1]);
  folder = 'project-id';
  await syncMailAccount('mailbox');
  assert.deepEqual(flags(), [1, 0]);

  t.mock.restoreAll();
  const move = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  const threadId = String(db.prepare('SELECT id FROM threads').get()?.id);
  await syncThreadFlagToServerIfEnabled('mailbox', threadId, { trashed: true });
  assert.equal(move.mock.callCount(), 1);
  const [moveUrl, moveOptions] = move.mock.calls[0].arguments as unknown as [string, RequestInit];
  assert.equal(moveUrl, 'https://graph.microsoft.com/v1.0/me/messages/message-1/move');
  assert.equal(moveOptions.method, 'POST');
  assert.deepEqual(JSON.parse(String(moveOptions.body)), { destinationId: 'deleteditems' });
});
