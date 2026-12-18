import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';

test('Outlook two-way actions through the threads API', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'outlook-actions-'));
  process.env.DATA_DIR = dir;
  process.env.DB_PATH = path.join(dir, 'test.db');
  process.env.ATTACHMENTS_DIR = path.join(dir, 'attachments');
  const { db } = await import('../server/db.ts');
  const { encryptSecret } = await import('../server/crypto.ts');
  const request = globalThis.fetch;
  const calls: string[] = [];
  let failMethod = 'POST';
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit) => {
    const url = new URL(input);
    calls.push([init.method, url.origin + url.pathname, init.body].join(' '));
    return new Response(null, { status: init.method === failMethod ? 403 : 200 });
  });

  // Bind the real routes to loopback without running the production startup scheduler.
  let server: Server;
  t.mock.method(express.application, 'listen', function (this: express.Express) {
    server = createServer(this);
    return server.listen(0, '127.0.0.1');
  });
  t.after(() => {
    server?.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await import('../server/index.ts');
  if (!server!.listening) await once(server!, 'listening');
  const address = server!.address();
  assert.ok(address && typeof address !== 'string');
  const api = async (route: string, body: object) => {
    const response = await request(`http://127.0.0.1:${address.port}/api/threads/${route}`, {
      method: route.startsWith('bulk-') ? 'POST' : 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    await response.json();
    return response.status;
  };

  const now = new Date().toISOString();
  for (const [id, provider, auth, enabled] of [
    ['direct', 'outlook', 'oauth2', 1],
    ['disabled', 'outlook', 'oauth2', 0],
    ['gmail', 'gmail', 'oauth2', 1],
    ['imap', 'imap', 'password', 1],
    ['cloud', 'outlook', 'tiiny_cloud', 1],
  ] as const) {
    db.prepare(`INSERT INTO accounts (id,name,email,provider,auth_type,two_way_sync,encrypted_secret,created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(id, id, id + '@example.test', provider, auth, enabled, encryptSecret({ accessToken: 'synthetic' }), now);
    db.prepare('INSERT INTO threads (id,account_id,subject,last_message_at) VALUES (?,?,?,?)').run(id, id, id, now);
    db.prepare(`INSERT INTO messages (id,thread_id,account_id,from_email,subject,body_text,sent_at)
      VALUES (?,?,?,'sender@example.test','Example','Example',?)`).run('ms-msg-' + id, id, id, now);
  }
  const flags = (id: string) => {
    const row = db.prepare('SELECT is_archived,is_unread FROM threads WHERE id = ?').get(id);
    return [row?.is_archived, row?.is_unread];
  };
  const graph = 'https://graph.microsoft.com/v1.0/me/messages/direct';
  const archive = [`PATCH ${graph} {"isRead":true}`, `POST ${graph}/move {"destinationId":"archive"}`];
  const others = ['gmail', 'disabled', 'imap', 'cloud'];
  for (const route of ['bulk-archive', 'bulk-action']) {
    for (const position of [0, 2, others.length]) {
      await t.test(`${route} isolates Outlook failure at position ${position}`, async () => {
        db.exec('UPDATE threads SET is_archived = 0, is_unread = 1');
        calls.length = 0;
        const threadIds = [...others];
        threadIds.splice(position, 0, 'direct');
        const status = await api(route, { accountId: 'all', threadIds, action: 'archive' });
        for (const id of others) assert.deepEqual(flags(id), [1, 0], id);
        assert.equal(status, 502);
        assert.deepEqual(flags('direct'), [0, 1]);
        assert.deepEqual(calls, archive);
      });
    }
  }

  for (const route of ['bulk-archive', 'bulk-action']) {
    await t.test(`${route} keeps non-Graph and disabled accounts local`, async () => {
      calls.length = 0;
      db.exec('UPDATE threads SET is_archived = 0, is_unread = 1');
      assert.equal(await api(route, { accountId: 'all', threadIds: others, action: 'archive' }), 200);
      for (const id of others) assert.deepEqual(flags(id), [1, 0]);
      assert.deepEqual(flags('direct'), [0, 1]);
      assert.deepEqual(calls, []);
    });
  }

  await t.test('a rejected read PATCH stops the move and leaves local flags unchanged', async () => {
    calls.length = 0;
    failMethod = 'PATCH';
    assert.equal(await api('direct', { isArchived: true, isUnread: false }), 502);
    assert.deepEqual(calls, [archive[0]]);
    assert.deepEqual(flags('direct'), [0, 1]);
  });

  await t.test('failed archive and stale Undo never move custom-folder mail to Inbox', async () => {
    calls.length = 0;
    failMethod = 'POST';
    assert.equal(await api('direct', { isArchived: true, isUnread: false }), 502);
    failMethod = '';
    assert.equal(await api('direct', { isArchived: false }), 200);
    assert.deepEqual(flags('direct'), [0, 1]);
    assert.deepEqual(calls, archive);
  });

  await t.test('successful bulk archive and restore keep read status and isolate the disabled mailbox', async () => {
    calls.length = 0;
    failMethod = '';
    db.exec('UPDATE threads SET is_archived = 0, is_unread = 1');
    const threadIds = ['disabled', 'direct'];
    assert.equal(await api('bulk-archive', { accountId: 'all', threadIds }), 200);
    for (const id of threadIds) assert.deepEqual(flags(id), [1, 0]);
    assert.equal(await api('bulk-action', { threadIds, action: 'restore' }), 200);
    for (const id of threadIds) assert.deepEqual(flags(id), [0, 0]);
    assert.deepEqual(calls, [...archive, `POST ${graph}/move {"destinationId":"inbox"}`]);
  });
});
