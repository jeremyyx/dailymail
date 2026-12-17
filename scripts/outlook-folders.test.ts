import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('Direct Outlook OAuth folder sync', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'dailymail-outlook-'));
  process.env.DATA_DIR = dataDir;
  process.env.DB_PATH = path.join(dataDir, 'test.db');
  process.env.ATTACHMENTS_DIR = path.join(dataDir, 'attachments');
  const { db } = await import('../server/db.ts');
  t.after(() => {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const { encryptSecret } = await import('../server/crypto.ts');
  const { syncMailAccount, syncOutlookThreadAction, outlookBulkActions } = await import('../server/mailService.ts');
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO accounts (id, name, email, provider, auth_type, encrypted_secret, created_at, two_way_sync)
    VALUES ('mailbox', 'Mailbox', 'test@example.com', 'outlook', 'oauth2', ?, ?, 1)
  `).run(encryptSecret({ accessToken: 'test-token' }), now);

  const message = {
    id: 'immutable-id',
    internetMessageId: '<original@example.com>',
    conversationId: 'conversation-1',
    parentFolderId: 'project-id',
    isDraft: false,
    isRead: true,
    flag: { flagStatus: 'notFlagged' },
    subject: 'Example',
    body: { contentType: 'text', content: 'Complete message body from a project folder.' },
    from: { emailAddress: { address: 'sender@example.com' } },
    receivedDateTime: now,
  };
  const messagesUrl = 'https://graph.microsoft.com/v1.0/me/messages';
  let recent = true;
  let copies: typeof message[] = [];
  let changed = true;
  let mixed = false;
  let siblingDraft = false;
  let siblingFolder = 'project-id';
  const patches: unknown[] = [];
  let archiveMissing = false;
  let failedPage = false;
  let invalidLink = false;
  let failConversationPage = false;
  let moveFails = false;
  const moves: string[] = [];
  const queries: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL, options: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://graph.microsoft.com');
    assert.equal(new Headers(options.headers).get('Prefer'), 'IdType="ImmutableId"');
    if (url.pathname.includes('/mailFolders/')) {
      const folder = url.pathname.split('/').pop();
      if (archiveMissing && folder === 'archive') return new Response(null, { status: 404 });
      return Response.json({ id: folder + '-id' });
    }
    if (options.method === 'PATCH') {
      assert.equal(url.href, messagesUrl + '/immutable-id');
      patches.push(JSON.parse(String(options.body)));
      return new Response(null, { status: moveFails ? 403 : 200 });
    }
    if (options.method === 'POST') {
      assert.equal(url.href, messagesUrl + '/immutable-id/move');
      moves.push(JSON.parse(String(options.body)).destinationId);
      return new Response(null, { status: moveFails ? 403 : 201 });
    }
    assert.equal(url.origin + url.pathname, messagesUrl);
    const query = url.searchParams.get('$filter') || '';
    const token = url.searchParams.get('$skiptoken');
    if (token === 'conversation-2') return new Response('Unavailable', { status: 503 });
    if (token === 'more') {
      if (failedPage) return new Response('Unavailable', { status: 503 });
      return Response.json({ value: changed ? [message] : [] });
    }
    queries.push(query);
    if (url.searchParams.has('$orderby')) {
      assert.ok(query.includes('isDraft eq false'));
      assert.ok(!query.includes('sentitems-id'));
      for (const name of ['archive', 'deleteditems', 'junkemail']) {
        if (archiveMissing && name === 'archive') continue;
        assert.ok(query.includes(`parentFolderId ne '${name}-id'`));
      }
      return Response.json({ value: recent ? [message, ...copies] : [] });
    }
    if (query.startsWith('conversationId')) {
      if (failConversationPage) {
        return Response.json({ value: [message], '@odata.nextLink': messagesUrl + '?$skiptoken=conversation-2' });
      }
      const sibling = {
        ...message, id: 'sibling', internetMessageId: '<sibling>', parentFolderId: siblingFolder,
        isRead: false, flag: { flagStatus: 'flagged' }, isDraft: siblingDraft,
      };
      return Response.json({ value: mixed ? [message, sibling] : [message, ...copies] });
    }
    assert.match(query, /^(lastModifiedDateTime|receivedDateTime) ge /);
    return Response.json({
      value: [],
      '@odata.nextLink': invalidLink ? 'https://example.com/' : messagesUrl + '?$skiptoken=more',
    });
  });

  const sync = () => syncMailAccount('mailbox');
  const flags = () => {
    const row = db.prepare('SELECT is_archived, is_trashed, is_spam FROM threads').get();
    return [row?.is_archived, row?.is_trashed, row?.is_spam];
  };

  await t.test('imports ordinary mail and rejects excluded bodies even if Graph returns them', async () => {
    for (const folder of ['archive-id', 'deleteditems-id', 'junkemail-id']) {
      message.parentFolderId = folder;
      assert.equal((await sync()).syncedCount, 0);
    }
    message.parentFolderId = 'project-id';
    message.isDraft = true;
    assert.equal((await sync()).syncedCount, 0);
    message.isDraft = false;
    assert.equal((await sync()).syncedCount, 1);
    assert.deepEqual(flags(), [0, 0, 0]);
    assert.equal(db.prepare('SELECT body_text FROM messages').get()?.body_text, message.body.content);
  });

  const threadId = String(db.prepare('SELECT id FROM threads').get()?.id);
  await t.test('upgrades cached mutable IDs without reinserting a restored message', async () => {
    db.prepare("UPDATE messages SET id = 'ms-msg-legacy', outlook_immutable_id = NULL").run();
    db.prepare('UPDATE accounts SET outlook_folder_sync_at = NULL').run();
    recent = false;
    message.parentFolderId = 'deleteditems-id';
    failConversationPage = true;
    await assert.rejects(sync(), /Microsoft Graph error.*503/);
    assert.equal(db.prepare('SELECT outlook_immutable_id FROM messages').get()?.outlook_immutable_id, null);
    failConversationPage = false;
    await sync();
    assert.deepEqual(flags(), [0, 1, 0]);
    message.parentFolderId = 'inbox-id';
    recent = true;
    assert.equal((await sync()).syncedCount, 0);
    assert.deepEqual(flags(), [0, 0, 0]);
    assert.equal(db.prepare('SELECT message_count FROM threads').get()?.message_count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages').get()?.n, 1);
  });

  await t.test('failed pagination cannot advance the sync cursor or change flags', async () => {
    recent = false;
    message.parentFolderId = 'archive-id';
    const cursor = () => db.prepare('SELECT outlook_folder_sync_at FROM accounts').get()?.outlook_folder_sync_at;
    const before = cursor();
    failedPage = true;
    await assert.rejects(sync(), /Microsoft Graph error.*503/);
    failedPage = false;
    invalidLink = true;
    await assert.rejects(sync(), /invalid message pagination link/);
    invalidLink = false;
    assert.equal(cursor(), before);
    assert.deepEqual(flags(), [0, 0, 0]);
  });

  await t.test('unchanged archived mail needs only an incremental metadata query', async () => {
    await sync();
    assert.deepEqual(flags(), [1, 0, 0]);
    queries.length = 0;
    changed = false;
    await sync();
    assert.equal(queries.length, 2);
    assert.match(queries[1], /^lastModifiedDateTime ge /);
    assert.deepEqual(flags(), [1, 0, 0]);
    changed = true;
  });

  await t.test('mixed conversations stay active and Junk maps to Spam', async () => {
    mixed = true;
    await sync();
    assert.deepEqual(flags(), [0, 0, 0]);
    mixed = false;
    message.parentFolderId = 'junkemail-id';
    await sync();
    assert.deepEqual(flags(), [0, 0, 1]);
    message.parentFolderId = 'project-id';
    archiveMissing = true;
    await sync();
    assert.deepEqual(flags(), [0, 0, 0]);
    db.prepare('UPDATE threads SET is_archived = 1').run();
    message.parentFolderId = 'deleteditems-id';
    await sync();
    assert.deepEqual(flags(), [1, 1, 0]);
    message.parentFolderId = 'project-id';
    await sync();
    assert.deepEqual(flags(), [1, 0, 0]);
  });

  const status = () => {
    const row = db.prepare('SELECT is_unread, is_starred, is_sent_only FROM threads WHERE id = ?').get(threadId);
    return [row?.is_unread, row?.is_starred, row?.is_sent_only];
  };
  await t.test('refreshes read and follow-up changes on cached messages outside the import window', async () => {
    db.prepare('UPDATE threads SET is_archived = 0').run();
    message.isRead = false;
    message.flag.flagStatus = 'flagged';
    assert.equal((await sync()).syncedCount, 0);
    assert.deepEqual(status(), [1, 1, 0]);
    message.isRead = true;
    message.flag.flagStatus = 'complete';
    await sync();
    assert.deepEqual(status(), [0, 0, 0]);
  });

  await t.test('sent-only clears on an incoming reply and drafts do not affect conversation flags', async () => {
    message.parentFolderId = 'sentitems-id';
    mixed = true;
    siblingDraft = true;
    await sync();
    assert.deepEqual(status(), [0, 0, 1]);
    siblingDraft = false;
    siblingFolder = 'deleteditems-id';
    await sync();
    assert.deepEqual(flags(), [0, 0, 0]);
    assert.deepEqual(status(), [0, 0, 1]);
    siblingFolder = 'project-id';
    await sync();
    assert.deepEqual(status(), [1, 1, 0]);
    mixed = false;
    message.parentFolderId = 'project-id';
    await sync();
    assert.deepEqual(status(), [0, 0, 0]);
  });

  await t.test('pushes read and star changes with two-way sync enabled', async () => {
    await syncOutlookThreadAction(threadId, { read: true, starred: false });
    await syncOutlookThreadAction(threadId, { read: false, starred: true });
    assert.deepEqual(patches, [
      { isRead: true, flag: { flagStatus: 'notFlagged' } },
      { isRead: false, flag: { flagStatus: 'flagged' } },
    ]);
    moveFails = true;
    await assert.rejects(syncOutlookThreadAction(threadId, { starred: true }), /403/);
    moveFails = false;
  });

  await t.test('two-way moves and Undo target the immutable ID and surface failures', async () => {
    for (const key of ['trashed', 'archived', 'spam']) {
      await Promise.all([true, false].map(value => syncOutlookThreadAction(threadId, { [key]: value })));
    }
    assert.deepEqual(moves, ['deleteditems', 'inbox', 'archive', 'inbox', 'junkemail', 'inbox']);
    moveFails = true;
    await assert.rejects(syncOutlookThreadAction(threadId, { trashed: true }), /403/);
    db.prepare('UPDATE accounts SET two_way_sync = 0').run();
    assert.equal(await syncOutlookThreadAction(threadId, { trashed: true }), false);
    db.prepare("UPDATE accounts SET two_way_sync = 1, provider = 'gmail'").run();
    assert.equal(await syncOutlookThreadAction(threadId, { trashed: true }), false);
    assert.equal(moves.length, 7);
    db.prepare("UPDATE accounts SET provider = 'outlook'").run();
    moveFails = false;
  });

  await t.test('Undo does not move mail to Inbox after a rejected move', async () => {
    for (const key of ['trashed', 'archived', 'spam']) {
      moveFails = true;
      const before = moves.length;
      const move = syncOutlookThreadAction(threadId, { [key]: true });
      const undo = syncOutlookThreadAction(threadId, { [key]: false });
      await Promise.all([assert.rejects(move, /403/), assert.rejects(undo, /403/)]);
      moveFails = false;
      // The original toast can still offer Undo after the failed request has settled.
      await syncOutlookThreadAction(threadId, { [key]: false });
      assert.equal(moves.length, before + 1);
    }
  });

  await t.test('bulk moves mark messages read in Outlook just as they do locally', async () => {
    for (const [action, destination] of [['archive', 'archive'], ['trash', 'deleteditems'], ['spam', 'junkemail']]) {
      const before = patches.length;
      await syncOutlookThreadAction(threadId, outlookBulkActions.get(action)!);
      assert.deepEqual(patches.slice(before), [{ isRead: true }]);
      assert.equal(moves.at(-1), destination);
      const restore = action === 'archive' ? 'unarchive' : 'restore';
      await syncOutlookThreadAction(threadId, outlookBulkActions.get(restore)!);
      assert.equal(moves.at(-1), 'inbox');
      assert.deepEqual(flags(), [0, 0, 0]);
    }
  });

  await t.test('Undo waits until Graph confirms the move', async (t) => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const destinations: string[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
      const destination = JSON.parse(String(options.body)).destinationId;
      destinations.push(destination);
      if (destination === 'deleteditems') await gate;
      return new Response(null, { status: 201 });
    });
    const move = syncOutlookThreadAction(threadId, { trashed: true });
    const undo = syncOutlookThreadAction(threadId, { trashed: false });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(destinations, ['deleteditems']);
    assert.deepEqual(flags(), [0, 0, 0]);
    release();
    await Promise.all([move, undo]);
    assert.deepEqual(destinations, ['deleteditems', 'inbox']);
    assert.deepEqual(flags(), [0, 0, 0]);
  });

  await t.test('resync reflects a successful read PATCH even when the move fails', async (t) => {
    message.isRead = false;
    await sync();
    assert.equal(status()[0], 1);
    const original = globalThis.fetch;
    const methods: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
      if (!options.method) return original(url, options);
      methods.push(options.method);
      if (options.method === 'PATCH') {
        message.isRead = JSON.parse(String(options.body)).isRead;
        return new Response(null, { status: 200 });
      }
      return new Response(null, { status: 403 });
    });
    await assert.rejects(syncOutlookThreadAction(threadId, { archived: true, read: true }), /403/);
    assert.deepEqual(methods, ['PATCH', 'POST']);
    assert.deepEqual(flags(), [0, 0, 0]);
    assert.equal(status()[0], 1);
    await sync();
    assert.deepEqual(flags(), [0, 0, 0]);
    assert.equal(status()[0], 0);
  });

  await t.test('distinct Graph IDs survive a shared Internet Message-ID across syncs', async () => {
    recent = true;
    const copy = { ...message, id: 'copy-1', internetMessageId: '<copies@example.com>' };
    copies = [copy];
    assert.equal((await sync()).syncedCount, 1);
    copies.push({ ...copy, id: 'copy-2' });
    assert.equal((await sync()).syncedCount, 1);
    assert.equal((await sync()).syncedCount, 0);
    const rows = db.prepare('SELECT id FROM messages WHERE message_id_header = ? ORDER BY id').all(copy.internetMessageId);
    assert.deepEqual(rows.map(row => row.id), ['ms-msg-copy-1', 'ms-msg-copy-2']);
  });

  await t.test('resync keeps an active sibling visible after a partial conversation move', async (t) => {
    const original = globalThis.fetch;
    const attempted: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
      if (options.method !== 'POST') return original(url, options);
      const id = new URL(url).pathname.split('/').at(-2)!;
      attempted.push(id);
      assert.equal(JSON.parse(String(options.body)).destinationId, 'deleteditems');
      if (attempted.length === 2) return new Response(null, { status: 403 });
      const moved = [message, ...copies].find(item => item.id === id);
      assert.ok(moved);
      moved.parentFolderId = 'deleteditems-id';
      return new Response(null, { status: 201 });
    });
    await assert.rejects(syncOutlookThreadAction(threadId, { trashed: true }), /403/);
    assert.equal(new Set(attempted).size, 2);
    assert.deepEqual(flags(), [0, 0, 0]);
    assert.equal((await sync()).syncedCount, 0);
    assert.deepEqual(flags(), [0, 0, 0]);
    for (const item of [message, ...copies]) item.parentFolderId = 'deleteditems-id';
    await sync();
    assert.deepEqual(flags(), [0, 1, 0]);
  });
});
