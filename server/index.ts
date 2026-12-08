import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import { config } from './config.ts';
import { encryptSecret } from './crypto.ts';
import {
  db,
  ensureDefaults,
  safeJsonParse,
  serializeAccount,
  serializeMessage,
  serializeProfile,
  serializeRule,
  serializeThread,
  type AccountRow,
  type MessageRow,
  type ProfileRow,
  type RuleRow,
  type ThreadRow,
} from './db.ts';
import { detectProviderByEmail, getProviderPresets } from './providers.ts';
import {
  sendEmailMessage,
  syncMailAccount,
  syncThreadFlagToServerIfEnabled,
  testImapSmtpConnection,
} from './mailService.ts';
import {
  askInbox,
  composeNewEmailWithAi,
  generateDraftForThread,
  getOrGenerateBriefing,
  getOrganizeJobState,
  getPublicAiConfig,
  organizeAccountThreads,
  refreshRuleMatchCounts,
  resetRuntimeAiConfig,
  saveRuntimeAiConfig,
  testAiEndpoint,
  triageThread,
} from './aiEngine.ts';
import {
  buildOAuthAuthorizeUrl,
  clearOAuthCredentials,
  consumeOAuthState,
  exchangeOAuthCode,
  getOAuthCapabilities,
  saveOAuthCredentials,
} from './oauthService.ts';

ensureDefaults();

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, app: 'Tiiny Mail' });
});

// AI Provider configuration API (supports custom OpenAI-compatible URL / BYOK at runtime)
app.get('/api/ai/config', (_req, res) => {
  res.json({ config: getPublicAiConfig() });
});

app.post('/api/ai/config/test', async (req, res) => {
  const { baseUrl, apiKey, model } = req.body || {};
  const result = await testAiEndpoint({ baseUrl, apiKey, model });
  res.json(result);
});

const handleSaveAiConfig = (req: express.Request, res: express.Response) => {
  const { baseUrl, apiKey, model } = req.body || {};
  if (!baseUrl || typeof baseUrl !== 'string' || !/^https?:\/\//i.test(baseUrl.trim())) {
    res.status(400).json({ error: 'A valid http:// or https:// baseUrl is required.' });
    return;
  }
  const updated = saveRuntimeAiConfig({
    baseUrl,
    apiKey: apiKey !== undefined ? String(apiKey) : undefined,
    model: model !== undefined ? String(model) : undefined,
  });
  res.json({ ok: true, config: updated });
};

app.post('/api/ai/config', handleSaveAiConfig);
app.patch('/api/ai/config', handleSaveAiConfig);

app.delete('/api/ai/config', (_req, res) => {
  res.json({ ok: true, config: resetRuntimeAiConfig() });
});

// Provider presets & auto-discovery
app.get('/api/providers', (req, res) => {
  const origin = `${req.protocol}://${req.get('host')}`;
  res.json({
    providers: getProviderPresets(origin),
    oauth: getOAuthCapabilities(origin),
  });
});

app.get('/api/providers/detect', (req, res) => {
  const email = String(req.query.email || '');
  res.json({ provider: detectProviderByEmail(email) });
});

// Live OAuth App configuration (enables 1-click Gmail & Outlook without editing .env or restarting)
app.get('/api/oauth/config', (req, res) => {
  const origin = `${req.protocol}://${req.get('host')}`;
  res.json(getOAuthCapabilities(origin));
});

app.post('/api/oauth/config', (req, res) => {
  const { provider, clientId, clientSecret } = req.body || {};
  if ((provider !== 'gmail' && provider !== 'outlook') || !clientId?.trim() || !clientSecret?.trim()) {
    res.status(400).json({ error: 'Provider, Client ID, and Client Secret are required.' });
    return;
  }
  saveOAuthCredentials(provider, clientId.trim(), clientSecret.trim());
  const origin = `${req.protocol}://${req.get('host')}`;
  res.json({ ok: true, oauth: getOAuthCapabilities(origin) });
});

app.delete('/api/oauth/config/:provider', (req, res) => {
  const provider = req.params.provider;
  if (provider !== 'gmail' && provider !== 'outlook') {
    res.status(400).json({ error: 'Invalid provider' });
    return;
  }
  clearOAuthCredentials(provider);
  const origin = `${req.protocol}://${req.get('host')}`;
  res.json({ ok: true, oauth: getOAuthCapabilities(origin) });
});

// Accounts
app.get('/api/accounts', (_req, res) => {
  const rows = db.prepare('SELECT * FROM accounts ORDER BY created_at ASC').all() as unknown as AccountRow[];
  res.json({ accounts: rows.map(serializeAccount) });
});

app.post('/api/accounts/test', async (req, res) => {
  try {
    const { email, username, password, imapHost, imapPort, imapSecure, smtpHost, smtpPort, smtpSecure } = req.body || {};
    if (!email || !password || !imapHost || !smtpHost) {
      res.status(400).json({ ok: false, message: 'Email, password, IMAP host, and SMTP host are required.' });
      return;
    }
    const result = await testImapSmtpConnection({
      email,
      username,
      password,
      imapHost,
      imapPort: Number(imapPort || 993),
      imapSecure: imapSecure !== false,
      smtpHost,
      smtpPort: Number(smtpPort || 465),
      smtpSecure: smtpSecure !== false,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, message: err instanceof Error ? err.message : 'Connection test failed' });
  }
});

app.post('/api/accounts', async (req, res) => {
  try {
    const {
      name,
      email,
      provider,
      username,
      password,
      imapHost,
      imapPort,
      imapSecure,
      smtpHost,
      smtpPort,
      smtpSecure,
      syncDays,
      syncLimit,
      twoWaySync,
      verifyFirst,
    } = req.body || {};

    if (!email || !password || !imapHost || !smtpHost) {
      res.status(400).json({ error: 'Email, password, IMAP host, and SMTP host are required.' });
      return;
    }

    if (verifyFirst !== false) {
      const test = await testImapSmtpConnection({
        email,
        username,
        password,
        imapHost,
        imapPort: Number(imapPort || 993),
        imapSecure: imapSecure !== false,
        smtpHost,
        smtpPort: Number(smtpPort || 465),
        smtpSecure: smtpSecure !== false,
      });
      if (!test.ok) {
        res.status(400).json({ error: test.message });
        return;
      }
    }

    const id = `acc-${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const displayName = (name || email.split('@')[0]).trim();
    const encrypted = encryptSecret({ password });

    db.prepare(`
      INSERT INTO accounts (
        id, name, email, provider, auth_type,
        imap_host, imap_port, imap_secure,
        smtp_host, smtp_port, smtp_secure,
        username, encrypted_secret,
        sync_days, sync_limit, two_way_sync,
        sync_status, is_active, created_at
      ) VALUES (?, ?, ?, ?, 'password', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', 1, ?)
    `).run(
      id,
      displayName,
      email.trim().toLowerCase(),
      provider || detectProviderByEmail(email).id,
      imapHost.trim(),
      Number(imapPort || 993),
      imapSecure !== false ? 1 : 0,
      smtpHost.trim(),
      Number(smtpPort || 465),
      smtpSecure !== false ? 1 : 0,
      (username || email).trim(),
      encrypted,
      Number(syncDays || 30),
      Number(syncLimit || 50),
      twoWaySync ? 1 : 0,
      now
    );

    const row = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as unknown as AccountRow;

    // Sync Personal AI profile name from newly connected account if profile is still default
    const formattedName = displayName ? displayName.charAt(0).toUpperCase() + displayName.slice(1) : '';
    if (formattedName) {
      db.prepare(`
        UPDATE profile
        SET display_name = CASE WHEN display_name IN ('Me', '', 'Alex Rivera') THEN ? ELSE display_name END,
            sign_off = CASE WHEN sign_off IN ('Best,', 'Best,\nAlex') THEN ? ELSE sign_off END
        WHERE id = 'default'
      `).run(formattedName, `Best,\n${formattedName.split(' ')[0]}`);
    }

    // Kick off initial mail sync + AI organize in background
    void syncMailAccount(id)
      .then(() => organizeAccountThreads(id, false))
      .catch((err) => console.error('[Initial sync error]', err));

    res.status(201).json({ account: serializeAccount(row) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to connect account' });
  }
});

app.patch('/api/accounts/:id', (req, res) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as AccountRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Account not found' });
    return;
  }

  const { name, syncDays, syncLimit, twoWaySync } = req.body || {};
  db.prepare(`
    UPDATE accounts
    SET name = COALESCE(?, name),
        sync_days = COALESCE(?, sync_days),
        sync_limit = COALESCE(?, sync_limit),
        two_way_sync = COALESCE(?, two_way_sync)
    WHERE id = ?
  `).run(
    name !== undefined ? String(name) : null,
    syncDays !== undefined ? Number(syncDays) : null,
    syncLimit !== undefined ? Number(syncLimit) : null,
    twoWaySync !== undefined ? (twoWaySync ? 1 : 0) : null,
    id
  );

  const updated = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as unknown as AccountRow;
  res.json({ account: serializeAccount(updated) });
});

app.delete('/api/accounts/:id', (req, res) => {
  const { id } = req.params;
  db.prepare('DELETE FROM messages_fts WHERE account_id = ?').run(id);
  db.prepare('DELETE FROM briefings WHERE account_id = ?').run(id);
  db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
  refreshRuleMatchCounts();
  res.json({ ok: true });
});

app.post('/api/accounts/:id/sync', async (req, res) => {
  const { id } = req.params;
  try {
    const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as unknown as AccountRow | undefined;
    if (!account) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }
    const result = await syncMailAccount(id);
    if (result.newThreads.length > 0) {
      void organizeAccountThreads(id, false);
    }
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Sync failed' });
  }
});

// OAuth2 (XOAUTH2) routes for 1-click Gmail / Outlook when configured
app.get('/api/oauth/:provider/start', (req, res) => {
  const provider = req.params.provider;
  if (provider !== 'gmail' && provider !== 'outlook') {
    res.status(400).json({ error: 'Unsupported OAuth provider' });
    return;
  }
  try {
    const callbackUrl = `${req.protocol}://${req.get('host')}/api/oauth/${provider}/callback`;
    const authUrl = buildOAuthAuthorizeUrl(provider, callbackUrl);
    res.json({ url: authUrl });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'OAuth start failed' });
  }
});

app.get('/api/oauth/:provider/callback', async (req, res) => {
  const provider = req.params.provider;
  const code = String(req.query.code || '');
  const state = String(req.query.state || '');
  const errorParam = String(req.query.error || '');

  const returnOrigin = config.isProd ? `${req.protocol}://${req.get('host')}` : config.appUrl;

  if (errorParam) {
    res.redirect(`${returnOrigin}/?oauth_error=${encodeURIComponent(errorParam)}`);
    return;
  }

  const consumed = consumeOAuthState(state);
  if ((provider !== 'gmail' && provider !== 'outlook') || !code || !consumed || consumed.provider !== provider) {
    res.redirect(`${returnOrigin}/?oauth_error=invalid_state`);
    return;
  }

  try {
    const result = await exchangeOAuthCode(provider, code, consumed.callbackUrl);
    const preset = getProviderPresets().find((p) => p.id === provider)!;

    // Update existing OAuth account for same email if reconnecting, else insert new
    const existing = db
      .prepare('SELECT id FROM accounts WHERE email = ? AND provider = ?')
      .get(result.email.toLowerCase(), provider) as { id: string } | undefined;

    let id: string;
    const encrypted = encryptSecret({
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      expiresAt: result.expiresAt,
    });

    if (existing) {
      id = existing.id;
      db.prepare(`
        UPDATE accounts
        SET name = ?, auth_type = 'oauth2', encrypted_secret = ?, sync_status = 'idle', sync_error = NULL
        WHERE id = ?
      `).run(result.name, encrypted, id);
    } else {
      id = `acc-${crypto.randomUUID().slice(0, 12)}`;
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO accounts (
          id, name, email, provider, auth_type,
          imap_host, imap_port, imap_secure,
          smtp_host, smtp_port, smtp_secure,
          username, encrypted_secret,
          sync_days, sync_limit, two_way_sync,
          sync_status, is_active, created_at
        ) VALUES (?, ?, ?, ?, 'oauth2', ?, ?, ?, ?, ?, ?, ?, ?, 30, 50, 0, 'idle', 1, ?)
      `).run(
        id,
        result.name,
        result.email.toLowerCase(),
        provider,
        preset.imapHost,
        preset.imapPort,
        preset.imapSecure ? 1 : 0,
        preset.smtpHost,
        preset.smtpPort,
        preset.smtpSecure ? 1 : 0,
        result.email.toLowerCase(),
        encrypted,
        now
      );
    }

    // Update Personal AI profile display name on first real mailbox if still default
    db.prepare(`
      UPDATE profile
      SET display_name = CASE WHEN display_name = 'Me' OR display_name = '' THEN ? ELSE display_name END,
          sign_off = CASE WHEN sign_off = 'Best,' THEN ? ELSE sign_off END
      WHERE id = 'default'
    `).run(result.name, `Best,\n${result.name.split(' ')[0]}`);

    void syncMailAccount(id)
      .then(() => organizeAccountThreads(id, false))
      .catch((err) => console.error('[OAuth initial sync error]', err));

    res.redirect(`${returnOrigin}/?connected=${encodeURIComponent(id)}`);
  } catch (err) {
    const msg = encodeURIComponent(err instanceof Error ? err.message : 'OAuth failed');
    res.redirect(`${returnOrigin}/?oauth_error=${msg}`);
  }
});

// Organize inbox (background batch AI triage + proactive drafts)
app.post('/api/accounts/:id/organize', (req, res) => {
  const { id } = req.params;
  const forceAll = Boolean(req.body?.forceAll);
  void organizeAccountThreads(id, forceAll);
  res.json({ status: getOrganizeJobState(id) });
});

app.get('/api/accounts/:id/organize/status', (req, res) => {
  res.json({ status: getOrganizeJobState(req.params.id) });
});

// Threads
app.get('/api/threads', (req, res) => {
  const accountId = String(req.query.accountId || '');
  const view = String(req.query.view || 'inbox'); // inbox | priority | waiting | fyi | digest | drafts | starred | archived | sent | all
  const q = String(req.query.q || '').trim();

  if (!accountId) {
    res.json({ threads: [], counts: {} });
    return;
  }

  let rows: ThreadRow[] = [];

  if (q) {
    const ftsQuery = q
      .replace(/[^a-zA-Z0-9\s@._-]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => `"${w}"*`)
      .join(' ');

    let ftsIds: string[] = [];
    if (ftsQuery) {
      try {
        ftsIds = (
          db
            .prepare('SELECT DISTINCT thread_id FROM messages_fts WHERE account_id = ? AND messages_fts MATCH ? LIMIT 40')
            .all(accountId, ftsQuery) as Array<{ thread_id: string }>
        ).map((r) => r.thread_id);
      } catch {
        ftsIds = [];
      }
    }

    const like = `%${q}%`;
    const directRows = db
      .prepare(
        `SELECT * FROM threads
         WHERE account_id = ? AND (subject LIKE ? OR snippet LIKE ? OR ai_summary LIKE ? OR participants_json LIKE ?)
         ORDER BY last_message_at DESC LIMIT 50`
      )
      .all(accountId, like, like, like, like) as unknown as ThreadRow[];

    const byId = new Map<string, ThreadRow>();
    for (const r of directRows) byId.set(r.id, r);
    for (const tid of ftsIds) {
      if (!byId.has(tid)) {
        const found = db.prepare('SELECT * FROM threads WHERE id = ?').get(tid) as ThreadRow | undefined;
        if (found) byId.set(found.id, found);
      }
    }
    rows = Array.from(byId.values()).sort((a, b) => b.last_message_at.localeCompare(a.last_message_at));
  } else {
    const baseSql = 'SELECT * FROM threads WHERE account_id = ?';
    if (view === 'archived') {
      rows = db.prepare(`${baseSql} AND is_archived = 1 ORDER BY last_message_at DESC`).all(accountId) as unknown as ThreadRow[];
    } else if (view === 'starred') {
      rows = db
        .prepare(`${baseSql} AND is_starred = 1 AND is_archived = 0 ORDER BY last_message_at DESC`)
        .all(accountId) as unknown as ThreadRow[];
    } else if (view === 'drafts') {
      rows = db
        .prepare(`${baseSql} AND is_archived = 0 AND ai_draft IS NOT NULL AND ai_draft != '' ORDER BY last_message_at DESC`)
        .all(accountId) as unknown as ThreadRow[];
    } else if (view === 'sent') {
      rows = db
        .prepare(
          `SELECT DISTINCT t.* FROM threads t
           JOIN messages m ON m.thread_id = t.id
           WHERE t.account_id = ? AND m.is_from_me = 1
           ORDER BY t.last_message_at DESC`
        )
        .all(accountId) as unknown as ThreadRow[];
    } else if (['priority', 'waiting', 'fyi', 'digest'].includes(view)) {
      rows = db
        .prepare(`${baseSql} AND is_archived = 0 AND ai_triaged = 1 AND ai_category = ? ORDER BY last_message_at DESC`)
        .all(accountId, view) as unknown as ThreadRow[];
    } else {
      rows = db.prepare(`${baseSql} AND is_archived = 0 ORDER BY last_message_at DESC`).all(accountId) as unknown as ThreadRow[];
    }
  }

  // Compute badge counts for sidebar and smart splits (only triaged emails count into smart splits)
  const activeThreads = db
    .prepare('SELECT ai_category, is_unread, is_starred, ai_draft, ai_triaged FROM threads WHERE account_id = ? AND is_archived = 0')
    .all(accountId) as Array<{
    ai_category: string;
    is_unread: number;
    is_starred: number;
    ai_draft: string | null;
    ai_triaged: number;
  }>;

  const counts = {
    all: activeThreads.length,
    unread: activeThreads.filter((t) => t.is_unread).length,
    priority: activeThreads.filter((t) => t.ai_triaged && t.ai_category === 'priority').length,
    waiting: activeThreads.filter((t) => t.ai_triaged && t.ai_category === 'waiting').length,
    fyi: activeThreads.filter((t) => t.ai_triaged && t.ai_category === 'fyi').length,
    digest: activeThreads.filter((t) => t.ai_triaged && t.ai_category === 'digest').length,
    drafts: activeThreads.filter((t) => Boolean(t.ai_draft)).length,
    starred: activeThreads.filter((t) => t.is_starred).length,
    untriaged: activeThreads.filter((t) => !t.ai_triaged).length,
  };

  res.json({
    threads: rows.map(serializeThread),
    counts,
  });
});

app.get('/api/threads/:id', (req, res) => {
  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(req.params.id) as ThreadRow | undefined;
  if (!thread) {
    res.status(404).json({ error: 'Thread not found' });
    return;
  }
  const messages = db
    .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY sent_at ASC')
    .all(thread.id) as unknown as MessageRow[];
  res.json({
    thread: serializeThread(thread),
    messages: messages.map(serializeMessage),
  });
});

app.patch('/api/threads/:id', async (req, res) => {
  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(req.params.id) as ThreadRow | undefined;
  if (!thread) {
    res.status(404).json({ error: 'Thread not found' });
    return;
  }

  const { isUnread, isStarred, isArchived, aiCategory, aiDraft, aiActionItems, snoozedUntil } = req.body || {};

  db.prepare(`
    UPDATE threads
    SET is_unread = COALESCE(?, is_unread),
        is_starred = COALESCE(?, is_starred),
        is_archived = COALESCE(?, is_archived),
        ai_category = COALESCE(?, ai_category),
        ai_draft = CASE WHEN ? = 1 THEN ? ELSE ai_draft END,
        ai_action_items_json = COALESCE(?, ai_action_items_json),
        snoozed_until = CASE WHEN ? = 1 THEN ? ELSE snoozed_until END
    WHERE id = ?
  `).run(
    isUnread !== undefined ? (isUnread ? 1 : 0) : null,
    isStarred !== undefined ? (isStarred ? 1 : 0) : null,
    isArchived !== undefined ? (isArchived ? 1 : 0) : null,
    aiCategory !== undefined ? String(aiCategory) : null,
    aiDraft !== undefined ? 1 : 0,
    aiDraft !== undefined ? aiDraft : null,
    aiActionItems !== undefined ? JSON.stringify(aiActionItems) : null,
    snoozedUntil !== undefined ? 1 : 0,
    snoozedUntil !== undefined ? snoozedUntil : null,
    thread.id
  );

  if (isArchived !== undefined || aiCategory !== undefined) {
    db.prepare('DELETE FROM briefings WHERE account_id = ?').run(thread.account_id);
  }

  if (isUnread !== undefined || isStarred !== undefined || isArchived !== undefined) {
    void syncThreadFlagToServerIfEnabled(thread.account_id, thread.id, {
      read: isUnread !== undefined ? !isUnread : undefined,
      starred: isStarred,
      archived: isArchived,
    });
  }

  const updated = db.prepare('SELECT * FROM threads WHERE id = ?').get(thread.id) as unknown as ThreadRow;
  res.json({ thread: serializeThread(updated) });
});

app.post('/api/threads/bulk-archive', (req, res) => {
  const { accountId, threadIds } = req.body || {};
  if (!Array.isArray(threadIds) || threadIds.length === 0) {
    res.json({ archived: 0 });
    return;
  }
  const stmt = db.prepare('UPDATE threads SET is_archived = 1, is_unread = 0 WHERE id = ?');
  for (const tid of threadIds) {
    stmt.run(String(tid));
  }
  if (accountId) {
    db.prepare('DELETE FROM briefings WHERE account_id = ?').run(String(accountId));
  }
  res.json({ archived: threadIds.length });
});

// Send email or reply (strict Human-in-the-loop)
app.post('/api/messages/send', async (req, res) => {
  try {
    const { accountId, to, cc, subject, bodyText, threadId, inReplyTo } = req.body || {};
    if (!accountId || !Array.isArray(to) || to.length === 0 || !subject || !bodyText?.trim()) {
      res.status(400).json({ error: 'Recipient, subject, and message body are required.' });
      return;
    }
    const result = await sendEmailMessage({
      accountId,
      to,
      cc,
      subject,
      bodyText: bodyText.trim(),
      threadId,
      inReplyTo,
    });
    const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(result.threadId) as unknown as ThreadRow;
    const messages = db
      .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY sent_at ASC')
      .all(result.threadId) as unknown as MessageRow[];
    res.json({
      ok: true,
      thread: serializeThread(thread),
      messages: messages.map(serializeMessage),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to send email' });
  }
});

// AI actions on individual threads
app.post('/api/threads/:id/triage', async (req, res) => {
  try {
    const updated = await triageThread(req.params.id, true);
    refreshRuleMatchCounts();
    db.prepare('DELETE FROM briefings WHERE account_id = ?').run(updated.account_id);
    res.json({ thread: serializeThread(updated) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Triage failed' });
  }
});

app.post('/api/threads/:id/draft', async (req, res) => {
  try {
    const { intent, shorthand, tone, existingDraft } = req.body || {};
    const draft = await generateDraftForThread(req.params.id, {
      intent,
      shorthand,
      tone,
      existingDraft,
    });
    const updated = db.prepare('SELECT * FROM threads WHERE id = ?').get(req.params.id) as unknown as ThreadRow;
    res.json({ draft, thread: serializeThread(updated) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Draft generation failed' });
  }
});

app.post('/api/ai/compose', async (req, res) => {
  try {
    const { accountId, to, subject, instruction } = req.body || {};
    if (!instruction?.trim()) {
      res.status(400).json({ error: 'Please enter what you would like to say.' });
      return;
    }
    const result = await composeNewEmailWithAi({
      accountId: accountId || '',
      to: to || '',
      subject: subject || '',
      instruction: instruction.trim(),
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Compose assist failed' });
  }
});

// Today briefing
app.get('/api/briefing', async (req, res) => {
  try {
    const accountId = String(req.query.accountId || '');
    const refresh = req.query.refresh === '1';
    if (!accountId) {
      res.status(400).json({ error: 'accountId is required' });
      return;
    }
    const briefing = await getOrGenerateBriefing(accountId, refresh);
    res.json({ briefing });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build briefing' });
  }
});

// Ask Inbox
app.post('/api/ai/ask', async (req, res) => {
  try {
    const { accountId, question } = req.body || {};
    if (!accountId || !question?.trim()) {
      res.status(400).json({ error: 'Question is required.' });
      return;
    }
    const result = await askInbox(accountId, question.trim());
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Ask Inbox failed' });
  }
});

// Natural-language AI Rules
app.get('/api/rules', (_req, res) => {
  const rows = db.prepare('SELECT * FROM rules ORDER BY is_preset DESC, created_at ASC').all() as unknown as RuleRow[];
  res.json({ rules: rows.map(serializeRule) });
});

app.post('/api/rules', (req, res) => {
  const { name, instruction, actionType, targetCategory } = req.body || {};
  if (!name?.trim() || !instruction?.trim()) {
    res.status(400).json({ error: 'Rule name and instruction are required.' });
    return;
  }
  const id = `rule-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO rules (id, name, instruction, action_type, target_category, enabled, is_preset, matched_count, created_at)
    VALUES (?, ?, ?, ?, ?, 1, 0, 0, ?)
  `).run(
    id,
    name.trim(),
    instruction.trim(),
    actionType || 'categorize',
    targetCategory || null,
    now
  );
  const row = db.prepare('SELECT * FROM rules WHERE id = ?').get(id) as unknown as RuleRow;
  res.status(201).json({ rule: serializeRule(row) });
});

app.patch('/api/rules/:id', (req, res) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM rules WHERE id = ?').get(id) as RuleRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Rule not found' });
    return;
  }
  const { name, instruction, actionType, targetCategory, enabled } = req.body || {};
  db.prepare(`
    UPDATE rules
    SET name = COALESCE(?, name),
        instruction = COALESCE(?, instruction),
        action_type = COALESCE(?, action_type),
        target_category = COALESCE(?, target_category),
        enabled = COALESCE(?, enabled)
    WHERE id = ?
  `).run(
    name !== undefined ? String(name).trim() : null,
    instruction !== undefined ? String(instruction).trim() : null,
    actionType !== undefined ? String(actionType) : null,
    targetCategory !== undefined ? targetCategory : null,
    enabled !== undefined ? (enabled ? 1 : 0) : null,
    id
  );
  const updated = db.prepare('SELECT * FROM rules WHERE id = ?').get(id) as unknown as RuleRow;
  res.json({ rule: serializeRule(updated) });
});

app.delete('/api/rules/:id', (req, res) => {
  db.prepare('DELETE FROM rules WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// Personal AI Profile & Settings
app.get('/api/profile', (_req, res) => {
  const row = db.prepare('SELECT * FROM profile WHERE id = ?').get('default') as unknown as ProfileRow;
  res.json({ profile: serializeProfile(row) });
});

app.patch('/api/profile', (req, res) => {
  const {
    displayName,
    roleBio,
    writingStyle,
    signOff,
    customFacts,
    learnFromSent,
    autoDraftEnabled,
    autoTriageEnabled,
    theme,
  } = req.body || {};

  db.prepare(`
    UPDATE profile
    SET display_name = COALESCE(?, display_name),
        role_bio = COALESCE(?, role_bio),
        writing_style = COALESCE(?, writing_style),
        sign_off = COALESCE(?, sign_off),
        custom_facts = COALESCE(?, custom_facts),
        learn_from_sent = COALESCE(?, learn_from_sent),
        auto_draft_enabled = COALESCE(?, auto_draft_enabled),
        auto_triage_enabled = COALESCE(?, auto_triage_enabled),
        theme = COALESCE(?, theme)
    WHERE id = 'default'
  `).run(
    displayName !== undefined ? String(displayName) : null,
    roleBio !== undefined ? String(roleBio) : null,
    writingStyle !== undefined ? String(writingStyle) : null,
    signOff !== undefined ? String(signOff) : null,
    customFacts !== undefined ? String(customFacts) : null,
    learnFromSent !== undefined ? (learnFromSent ? 1 : 0) : null,
    autoDraftEnabled !== undefined ? (autoDraftEnabled ? 1 : 0) : null,
    autoTriageEnabled !== undefined ? (autoTriageEnabled ? 1 : 0) : null,
    theme !== undefined ? String(theme) : null
  );

  if (displayName !== undefined) {
    db.prepare('DELETE FROM briefings').run();
  }

  const row = db.prepare('SELECT * FROM profile WHERE id = ?').get('default') as unknown as ProfileRow;
  res.json({ profile: serializeProfile(row) });
});

// Serve built frontend in production
const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const host = process.env.HOST || '0.0.0.0';
app.listen(config.port, host, () => {
  console.log(`Tiiny Mail server running on http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${config.port}`);

  // Auto-resume AI organization for any accounts that still have untriaged emails (e.g. after server restart)
  const prof = db.prepare('SELECT auto_triage_enabled FROM profile WHERE id = ?').get('default') as
    | { auto_triage_enabled: number }
    | undefined;
  if (prof?.auto_triage_enabled) {
    const pendingAccounts = db
      .prepare('SELECT DISTINCT account_id FROM threads WHERE is_archived = 0 AND ai_triaged = 0')
      .all() as Array<{ account_id: string }>;
    for (const row of pendingAccounts) {
      void organizeAccountThreads(row.account_id, false);
    }
  }
});
