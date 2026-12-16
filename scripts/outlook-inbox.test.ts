import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('Outlook sync only imports Inbox mail and reconciles cached threads after every complete Inbox scan', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'dailymail-outlook-inbox-'));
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
    body: { contentType: 'text', content: 'Complete message body from the Inbox.' },
    from: { emailAddress: { address: 'sender@example.com' } },
    receivedDateTime: now,
  };
  const inboxUrl = 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages';
  let inInbox = true;
  let onBodyPage = true;
  let secondPageFails = false;
  let nextLink = inboxUrl + '?$skiptoken=page2';
  const fetchInbox = t.mock.method(globalThis, 'fetch', async (input: string | URL) => {
    const url = new URL(input);
    assert.equal(url.origin + url.pathname, inboxUrl);
    if (url.searchParams.has('$filter')) {
      return Response.json({ value: inInbox && onBodyPage ? [message] : [] });
    }
    if (!url.searchParams.has('$skiptoken')) {
      return Response.json({ value: [], '@odata.nextLink': nextLink });
    }
    if (secondPageFails) return new Response('Unavailable', { status: 503 });
    return Response.json({ value: inInbox ? [{ id: message.id, conversationId: message.conversationId }] : [] });
  });

  assert.equal((await syncMailAccount('mailbox')).syncedCount, 1);
  assert.equal(fetchInbox.mock.callCount(), 1);
  const inboxState = () => db.prepare('SELECT outlook_outside_inbox FROM threads').get()?.outlook_outside_inbox;
  assert.equal(inboxState(), 0);
  assert.equal(db.prepare('SELECT body_text FROM messages').get()?.body_text, message.body.content);

  onBodyPage = false;
  assert.equal((await syncMailAccount('mailbox')).syncedCount, 0);
  assert.equal(fetchInbox.mock.callCount(), 4);
  assert.equal(inboxState(), 0);

  inInbox = false;
  secondPageFails = true;
  await assert.rejects(syncMailAccount('mailbox'), /Microsoft Graph Inbox error/);
  assert.equal(inboxState(), 0);

  secondPageFails = false;
  nextLink = 'https://example.com/?$skiptoken=page2';
  const callsBeforeInvalidLink = fetchInbox.mock.callCount();
  await assert.rejects(syncMailAccount('mailbox'), /invalid Inbox pagination link/);
  assert.equal(fetchInbox.mock.callCount(), callsBeforeInvalidLink + 2);
  assert.equal(inboxState(), 0);

  nextLink = inboxUrl + '?$skiptoken=page2';
  assert.equal((await syncMailAccount('mailbox')).syncedCount, 0);
  assert.equal(inboxState(), 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM messages').get()?.count, 1);

  inInbox = true;
  assert.equal((await syncMailAccount('mailbox')).syncedCount, 0);
  assert.equal(inboxState(), 0);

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
