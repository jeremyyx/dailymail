import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dailymail-issue2-test-'));
process.env.DATA_DIR = tmpDir;
process.env.DISABLE_AUTO_SYNC = '1';

const { db, ensureDefaults } = await import('../server/db.ts');
const { encryptSecret } = await import('../server/crypto.ts');
const { detectEmailLanguage } = await import('../server/language.ts');
const {
  getGoogleRedirectUriWarning,
  getOAuthCapabilities,
  resolveOAuthRedirectOrigin,
  saveOAuthCredentials,
} = await import('../server/oauthService.ts');
const {
  deriveGmailLabelsFromMessages,
  reconcileExternallyHandledThread,
  syncMailAccount,
} = await import('../server/mailService.ts');

ensureDefaults();

after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Issue #2 fixes', () => {
  it('detects private LAN Google OAuth redirect URIs and honors custom public HTTPS origin', () => {
    assert.equal(getGoogleRedirectUriWarning('http://localhost:51000'), undefined);
    assert.equal(getGoogleRedirectUriWarning('http://127.0.0.1:51000'), undefined);
    assert.equal(getGoogleRedirectUriWarning('https://mail.example.com'), undefined);
    assert.match(getGoogleRedirectUriWarning('http://192.168.1.50:51000') || '', /rejects private LAN/i);
    assert.match(getGoogleRedirectUriWarning('http://10.77.25.25:51000') || '', /rejects private LAN/i);
    assert.match(getGoogleRedirectUriWarning('http://tiinyhost.local:51000') || '', /rejects private LAN/i);
    assert.match(getGoogleRedirectUriWarning('http://mail.example.com') || '', /requires HTTPS/i);

    saveOAuthCredentials('gmail', 'test-client-id', 'test-client-secret', 'https://mail.frederik.be/');
    assert.equal(resolveOAuthRedirectOrigin('gmail', 'http://192.168.1.50:51000'), 'https://mail.frederik.be');

    const caps = getOAuthCapabilities('http://192.168.1.50:51000');
    assert.equal(caps.details.gmail.redirectUri, 'https://mail.frederik.be/api/oauth/gmail/callback');
    assert.equal(caps.details.gmail.redirectUriWarning, undefined);
  });

  it('reliably detects English vs Dutch (including English reply above quoted Dutch thread)', () => {
    const englishOverDutchQuote = [
      'Hi Frederik,',
      '',
      'Thanks for the update! Could you please confirm if Thursday afternoon works for the meeting?',
      'Best regards,',
      'Alex',
      '',
      'Op ma 21 dec 2026 schreef Frederik:',
      '> Beste Alex, bedankt voor je bericht. We kunnen volgende week graag even overleggen.',
    ].join('\n');

    assert.equal(detectEmailLanguage(englishOverDutchQuote), 'en');
    assert.equal(
      detectEmailLanguage('Beste Frederik,\n\nKunnen jullie vandaag nog even bevestigen of het voor volgende week past? Alvast bedankt!\n\nMet vriendelijke groet,\nJan'),
      'nl'
    );
    assert.equal(
      detectEmailLanguage('Hallo Frederik,\n\nvielen Dank für Ihre Nachricht. Können wir morgen kurz sprechen?\n\nMit freundlichen Grüßen,\nLukas'),
      'de'
    );
    assert.equal(
      detectEmailLanguage('Bonjour Frederik,\n\nMerci pour votre message. Pouvez-vous confirmer pour demain ?\n\nCordialement,\nMarie'),
      'fr'
    );
    assert.equal(detectEmailLanguage('你好，请问周四下午方便开会讨论一下项目进度吗？谢谢！'), 'zh');
  });

  it('derives Gmail labels cleanly without dropping active inbox threads', () => {
    const repliedStillInInbox = deriveGmailLabelsFromMessages([
      { labelIds: ['INBOX'] },
      { labelIds: ['SENT'] },
    ]);
    assert.equal(repliedStillInInbox.inInbox, true);
    assert.equal(repliedStillInInbox.isArchived, false);
    assert.equal(repliedStillInInbox.isTrashed, false);

    const archivedInGmail = deriveGmailLabelsFromMessages([
      { labelIds: ['CATEGORY_PERSONAL'] },
      { labelIds: ['SENT'] },
    ]);
    assert.equal(archivedInGmail.inInbox, false);
    assert.equal(archivedInGmail.isArchived, true);

    const trashedInGmail = deriveGmailLabelsFromMessages([{ labelIds: ['TRASH'] }]);
    assert.equal(trashedInGmail.isTrashed, true);
    assert.equal(trashedInGmail.isArchived, false);
  });

  it('2-way Gmail OAuth sync reconciles direct Gmail read/reply/archive and auto-completes tasks', async () => {
    const now = new Date().toISOString();
    const accountId = 'acc-gmail-2way';
    db.prepare(`
      INSERT INTO accounts (
        id, name, email, provider, auth_type, encrypted_secret,
        sync_days, sync_limit, two_way_sync, sync_status, is_active, created_at
      ) VALUES (?, 'Frederik', 'frederik@gmail.com', 'gmail', 'oauth2', ?, 30, 50, 1, 'idle', 1, ?)
    `).run(
      accountId,
      encryptSecret({ accessToken: 'fake-access-token', refreshToken: 'fake-refresh', expiresAt: Date.now() + 3600_000 }),
      now
    );

    const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

    // Stage 1: Initial unread email in INBOX
    let historyId = '1001';
    let gmailMessages: Array<{
      id: string;
      labelIds: string[];
      snippet: string;
      internalDate: string;
      payload: Record<string, unknown>;
    }> = [
      {
        id: 'm1',
        labelIds: ['INBOX', 'UNREAD'],
        snippet: 'Can you confirm the Q1 budget by Friday?',
        internalDate: String(Date.now() - 60_000),
        payload: {
          mimeType: 'text/plain',
          headers: [
            { name: 'Subject', value: 'Q1 Budget Confirmation' },
            { name: 'From', value: 'Alex <alex@partner.com>' },
            { name: 'To', value: 'Frederik <frederik@gmail.com>' },
            { name: 'Message-ID', value: '<m1@partner.com>' },
          ],
          body: { data: b64('Hi Frederik, can you confirm the Q1 budget by Friday?') },
        },
      },
    ];

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/users/me/threads?')) {
        return new Response(
          JSON.stringify({
            threads: [{ id: 'gthr1', historyId, snippet: gmailMessages[gmailMessages.length - 1].snippet }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/users/me/threads/gthr1?format=minimal')) {
        return new Response(
          JSON.stringify({
            id: 'gthr1',
            historyId,
            messages: gmailMessages.map((m) => ({ id: m.id, labelIds: m.labelIds })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/users/me/threads/gthr1?format=full')) {
        return new Response(
          JSON.stringify({
            id: 'gthr1',
            historyId,
            messages: gmailMessages,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch URL in test: ${url}`);
    }) as typeof fetch;

    try {
      await syncMailAccount(accountId);
      const tid = `gmail-${accountId}-gthr1`;
      let thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(tid) as Record<string, unknown>;
      assert.equal(thread.is_archived, 0);
      assert.equal(thread.is_unread, 1);

      // Simulate AI triage having created action items + commitments on this thread
      db.prepare(`
        UPDATE threads
        SET ai_triaged = 1, ai_category = 'priority', ai_needs_reply = 1,
            ai_action_items_json = ?
        WHERE id = ?
      `).run(JSON.stringify([{ id: 'act-1', text: 'Confirm Q1 budget', done: false }]), tid);

      db.prepare(`
        INSERT INTO commitments (
          id, account_id, thread_id, direction, counterparty_name, counterparty_email,
          summary, quote, promised_at, status, created_at, updated_at
        ) VALUES
          ('cmt-me', ?, ?, 'made_by_me', 'Alex', 'alex@partner.com', 'Confirm Q1 budget by Friday', 'confirm the Q1 budget', ?, 'open', ?, ?),
          ('cmt-them', ?, ?, 'waiting_on_them', 'Alex', 'alex@partner.com', 'Alex to send updated invoice', 'send updated invoice', ?, 'open', ?, ?)
      `).run(accountId, tid, now, now, now, accountId, tid, now, now, now);

      // Stage 2: User marks as READ & STARRED directly in Gmail (no new message, snippet unchanged!)
      historyId = '1002';
      gmailMessages[0].labelIds = ['INBOX', 'STARRED'];
      await syncMailAccount(accountId);
      thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(tid) as Record<string, unknown>;
      assert.equal(thread.is_unread, 0, 'Direct Gmail read should sync back');
      assert.equal(thread.is_starred, 1, 'Direct Gmail star should sync back');
      assert.equal(thread.is_archived, 0, 'Thread must remain in Inbox');

      // Stage 3: User replies on mobile Gmail while keeping thread in INBOX
      historyId = '1003';
      gmailMessages.push({
        id: 'm2',
        labelIds: ['SENT'],
        snippet: 'Confirmed — Q1 budget looks good!',
        internalDate: String(Date.now()),
        payload: {
          mimeType: 'text/plain',
          headers: [
            { name: 'Subject', value: 'Re: Q1 Budget Confirmation' },
            { name: 'From', value: 'Frederik <frederik@gmail.com>' },
            { name: 'To', value: 'Alex <alex@partner.com>' },
            { name: 'Message-ID', value: '<m2@gmail.com>' },
          ],
          body: { data: b64('Confirmed — Q1 budget looks good!') },
        },
      });
      await syncMailAccount(accountId);
      thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(tid) as Record<string, unknown>;
      assert.equal(thread.is_archived, 0, 'Replying in Gmail must keep thread in Inbox when INBOX label is present');
      assert.equal(thread.ai_needs_reply, 0, 'External mobile reply must clear ai_needs_reply');
      assert.equal(thread.ai_category, 'fyi', 'External mobile reply must clear priority status');

      const actions = JSON.parse(String(thread.ai_action_items_json)) as Array<{ done: boolean }>;
      assert.equal(actions[0].done, true, 'External mobile reply must auto-complete thread action items');

      const cmtMe = db.prepare("SELECT status FROM commitments WHERE id = 'cmt-me'").get() as { status: string };
      const cmtThem = db.prepare("SELECT status FROM commitments WHERE id = 'cmt-them'").get() as { status: string };
      assert.equal(cmtMe.status, 'done', 'made_by_me commitment must auto-complete on mobile reply');
      assert.equal(cmtThem.status, 'open', 'waiting_on_them commitment should remain open until resolved');

      // Stage 4: User archives directly in Gmail (removes INBOX label, no new message)
      historyId = '1004';
      gmailMessages[0].labelIds = ['STARRED'];
      await syncMailAccount(accountId);
      thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(tid) as Record<string, unknown>;
      assert.equal(thread.is_archived, 1, 'Direct Gmail archive must sync back to Daily Mail');

      // Stage 5: User moves back to INBOX in Gmail
      historyId = '1005';
      gmailMessages[0].labelIds = ['INBOX', 'STARRED'];
      await syncMailAccount(accountId);
      thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(tid) as Record<string, unknown>;
      assert.equal(thread.is_archived, 0, 'Moving back to Inbox in Gmail must restore thread to Inbox');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('reconcileExternallyHandledThread closes all commitments on trash', () => {
    const now = new Date().toISOString();
    const tid = 'thr-trash-test';
    db.prepare(`
      INSERT INTO threads (id, account_id, subject, participants_json, snippet, last_message_at, message_count, ai_triaged, ai_category, ai_needs_reply, ai_action_items_json)
      VALUES (?, 'acc-gmail-2way', 'Test', '[]', 'Test', ?, 1, 1, 'priority', 1, ?)
    `).run(tid, now, JSON.stringify([{ id: 'a1', text: 'Do something', done: false }]));
    db.prepare(`
      INSERT INTO commitments (id, account_id, thread_id, direction, counterparty_name, counterparty_email, summary, quote, promised_at, status, created_at, updated_at)
      VALUES ('cmt-trash-1', 'acc-gmail-2way', ?, 'waiting_on_them', 'Bob', 'bob@example.com', 'Send file', 'send file', ?, 'open', ?, ?)
    `).run(tid, now, now, now);

    const changed = reconcileExternallyHandledThread(tid, 'trashed');
    assert.equal(changed, true);
    const cmt = db.prepare("SELECT status FROM commitments WHERE id = 'cmt-trash-1'").get() as { status: string };
    assert.equal(cmt.status, 'done');
  });
});
