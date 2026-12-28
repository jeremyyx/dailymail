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
  indexMessageFts,
  safeJsonParse,
  serializeAccount,
  serializeAttachment,
  serializeCalendarSource,
  serializeCommitment,
  serializeExpense,
  serializeLabel,
  serializeMessage,
  serializeProfile,
  serializeRule,
  serializeScheduledSend,
  serializeSenderPreference,
  serializeSnippet,
  serializeThread,
  type AccountRow,
  type AttachmentRow,
  type CalendarSourceRow,
  type CommitmentRow,
  type ExpenseRow,
  type LabelRow,
  type MessageRow,
  type ProfileRow,
  type RuleRow,
  type ScheduledSendRow,
  type SenderPreferenceRow,
  type SnippetRow,
  type ThreadRow,
} from './db.ts';
import { detectProviderByEmail, getProviderPresets } from './providers.ts';
import {
  createNotificationChannel,
  deleteNotificationChannel,
  detectTelegramChatId,
  listNotificationChannels,
  listNotificationLogs,
  sendBriefNowToChannel,
  sendTestNotification,
  updateNotificationChannel,
} from './notificationService.ts';
import {
  executeBatchEmailProposal,
  runEmailAgentLoop,
  undoBatchEmailExecution,
  type BatchEmailActionType,
  type BatchUndoToken,
} from './agentLoop.ts';
import {
  respondToCalendarInvite,
  saveAttachmentBuffer,
  sendEmailMessage,
  syncMailAccount,
  syncThreadFlagToServerIfEnabled,
  outlookBulkActions,
  syncOutlookThreadAction,
  testImapSmtpConnection,
} from './mailService.ts';
import {
  analyzeAttachment,
  analyzeContractRedFlags,
  askInbox,
  composeNewEmailWithAi,
  diffAttachmentsWithAi,
  generateCommitmentFollowUpDraft,
  generateDraftForThread,
  getOrGenerateBriefing,
  getOrganizeJobState,
  getPublicAiConfig,
  listAiModels,
  organizeAccountThreads,
  refreshRuleMatchCounts,
  resetRuntimeAiConfig,
  runAiChat,
  saveRuntimeAiConfig,
  scanAccountCommitments,
  testAiEndpoint,
  triageThread,
} from './aiEngine.ts';
import {
  buildOAuthAuthorizeUrl,
  clearOAuthCredentials,
  consumeOAuthState,
  exchangeOAuthCode,
  getGoogleRedirectUriWarning,
  getOAuthCapabilities,
  resolveOAuthRedirectOrigin,
  saveOAuthCredentials,
} from './oauthService.ts';
import {
  processDueScheduledSends,
  processDueSnoozesAndReminders,
  startBackgroundSchedulers,
} from './scheduler.ts';
import {
  addLocalCalendarEvent,
  computeFreeSlots,
  createInstantCalendarEvent,
  ensureOAuthCalendarSource,
  ensureOutlookCloudCalendarSource,
  listCalendarSources,
  normalizeIcsFeedUrl,
  syncCalendarSource,
  TIINY_OUTLOOK_CLOUD_CALENDAR_MARKER,
} from './calendarService.ts';
import {
  disconnectOutlookCloud,
  getOutlookCloudAuthUrl,
  getOutlookCloudStatus,
  getOutlookCloudUserId,
  isOutlookCloudConfigured,
  type OutlookCloudSurface,
} from './outlookCloudService.ts';
import {
  buildExpensesCsv,
  buildExpensesZip,
  listExpenses,
  prepareFinanceReimbursementPack,
  scanAccountExpenses,
} from './expenseService.ts';
import {
  deleteMemoryItem,
  getContactBehaviorHint,
  listMemories,
  saveMemoryItem,
  updateMemoryItem,
  type MemoryCategory,
} from './memoryService.ts';
import { buildIcsMeetingRequest, parseIcsContent } from './icsParser.ts';

ensureDefaults();

// Recover any accounts left mid-sync after an unclean restart
db.prepare("UPDATE accounts SET sync_status = 'idle' WHERE sync_status = 'syncing'").run();

// Guard against transient network/socket EventEmitter errors crashing the server
process.on('uncaughtException', (err) => {
  console.error('[Server] Uncaught exception (kept alive):', err?.message || err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[Server] Unhandled rejection (kept alive):', reason);
});

const app = express();
app.set('trust proxy', true);
app.use(cors());
app.use(express.json({ limit: '20mb' }));

function getRequestOrigin(req: express.Request): string {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim();
  const proto = forwardedProto || req.protocol || 'http';
  const forwardedHost = String(req.headers['x-forwarded-host'] || '')
    .split(',')[0]
    .trim();
  const host = forwardedHost || req.get('host') || `127.0.0.1:${config.port}`;
  return `${proto}://${host}`.replace(/\/+$/, '');
}

const asyncRoute =
  (handler: (req: express.Request, res: express.Response) => Promise<void>) =>
  (req: express.Request, res: express.Response) => {
    handler(req, res).catch((err) => {
      console.error('[API error]', err);
      if (!res.headersSent) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Internal error' });
      }
    });
  };

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, app: 'Daily Mail' });
});

// AI Provider configuration API (Tiiny local model gateway by default, custom OpenAI-compatible URL allowed)
app.get(
  '/api/ai/config',
  asyncRoute(async (_req, res) => {
    res.json({ config: await getPublicAiConfig() });
  })
);

// Live model discovery from the local-model gateway. Never cached or allowlisted:
// the running model and capability metadata are read again on every request.
app.get(
  '/api/ai/models',
  asyncRoute(async (_req, res) => {
    const config = await getPublicAiConfig();
    try {
      const { baseUrl, models } = await listAiModels();
      res.json({
        provider: 'tiiny',
        base_url: baseUrl,
        model: config.model || models[0]?.id || '',
        models,
        route: { provider: 'tiiny', base_url: baseUrl, model: config.model || models[0]?.id || '' },
      });
    } catch (err) {
      res.json({
        provider: 'tiiny',
        base_url: config.baseUrl,
        model: config.model,
        models: [],
        error: err instanceof Error ? err.message : 'Model discovery failed',
        route: { provider: 'tiiny', base_url: config.baseUrl, model: config.model },
      });
    }
  })
);

// Native AI test conversation used by Settings and by Agent Store acceptance.
// It exercises the same callAi provider path as triage/drafting.
app.post(
  '/api/ai/chat',
  asyncRoute(async (req, res) => {
    const message = String(req.body?.message || '').trim();
    if (!message) {
      res.status(400).json({ error: 'A non-empty message is required.' });
      return;
    }
    const history = Array.isArray(req.body?.history) ? req.body.history : [];
    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      {
        role: 'system',
        content:
          'You are the personal AI assistant inside Daily Mail. Answer the user clearly and concisely in the language they use.',
      },
      ...history
        .filter(
          (m: unknown): m is { role: 'user' | 'assistant'; content: string } =>
            Boolean(m) &&
            typeof m === 'object' &&
            (m as { role?: unknown }).role !== undefined &&
            typeof (m as { content?: unknown }).content === 'string'
        )
        .filter((m: { role: string; content: string }) => m.role === 'user' || m.role === 'assistant')
        .map((m: { role: 'user' | 'assistant'; content: string }) => ({ role: m.role, content: m.content })),
      { role: 'user', content: message },
    ];
    const result = await runAiChat(messages, { temperature: 0.2, maxTokens: 500, thinking: false });
    res.json({
      reply: result.content,
      text: result.content,
      model: result.model,
      provider: result.provider,
      base_url: result.baseUrl,
    });
  })
);

app.post('/api/ai/config/test', async (req, res) => {
  const { baseUrl, apiKey, model } = req.body || {};
  const result = await testAiEndpoint({ baseUrl, apiKey, model });
  res.json(result);
});

const handleSaveAiConfig = async (req: express.Request, res: express.Response) => {
  const { baseUrl, apiKey, model } = req.body || {};
  if (!baseUrl || typeof baseUrl !== 'string' || !/^https?:\/\//i.test(baseUrl.trim())) {
    res.status(400).json({ error: 'A valid http:// or https:// baseUrl is required.' });
    return;
  }
  const updated = await saveRuntimeAiConfig({
    baseUrl,
    apiKey: apiKey !== undefined ? String(apiKey) : undefined,
    model: model !== undefined ? String(model) : undefined,
  });
  res.json({ ok: true, config: updated });
};

app.post('/api/ai/config', asyncRoute(handleSaveAiConfig));
app.patch('/api/ai/config', asyncRoute(handleSaveAiConfig));

app.delete(
  '/api/ai/config',
  asyncRoute(async (_req, res) => {
    res.json({ ok: true, config: await resetRuntimeAiConfig() });
  })
);

// Provider presets & auto-discovery
app.get('/api/providers', (req, res) => {
  const origin = getRequestOrigin(req);
  res.json({
    providers: getProviderPresets(origin),
    oauth: getOAuthCapabilities(origin),
  });
});

app.get('/api/providers/detect', (req, res) => {
  const email = String(req.query.email || '');
  res.json({ provider: detectProviderByEmail(email) });
});

// Live OAuth App configuration
app.get('/api/oauth/config', (req, res) => {
  const origin = getRequestOrigin(req);
  res.json(getOAuthCapabilities(origin));
});

app.post('/api/oauth/config', (req, res) => {
  const { provider, clientId, clientSecret, redirectOrigin } = req.body || {};
  if ((provider !== 'gmail' && provider !== 'outlook') || !clientId?.trim() || !clientSecret?.trim()) {
    res.status(400).json({ error: 'Provider, Client ID, and Client Secret are required.' });
    return;
  }
  try {
    saveOAuthCredentials(provider, clientId.trim(), clientSecret.trim(), redirectOrigin);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid OAuth configuration' });
    return;
  }
  const origin = getRequestOrigin(req);
  res.json({ ok: true, oauth: getOAuthCapabilities(origin) });
});

app.delete('/api/oauth/config/:provider', (req, res) => {
  const provider = req.params.provider;
  if (provider !== 'gmail' && provider !== 'outlook') {
    res.status(400).json({ error: 'Invalid provider' });
    return;
  }
  clearOAuthCredentials(provider);
  const origin = getRequestOrigin(req);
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
      skipInitialSync,
    } = req.body || {};

    if (!email || !imapHost || !smtpHost) {
      res.status(400).json({ error: 'Email, IMAP host, and SMTP host are required.' });
      return;
    }

    if (verifyFirst !== false) {
      const test = await testImapSmtpConnection({
        email,
        username,
        password: password || '',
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

    const normalizedEmail = email.trim().toLowerCase();
    const resolvedProvider = provider || detectProviderByEmail(email).id;
    const now = new Date().toISOString();
    const displayName = (name || email.split('@')[0]).trim();
    const encrypted = encryptSecret({ password: password || '' });

    const existingAcc =
      resolvedProvider !== 'demo'
        ? (db
            .prepare('SELECT id FROM accounts WHERE email = ? AND provider = ? LIMIT 1')
            .get(normalizedEmail, resolvedProvider) as { id: string } | undefined)
        : undefined;

    let id: string;
    if (existingAcc) {
      id = existingAcc.id;
      db.prepare(`
        UPDATE accounts
        SET name = ?, auth_type = 'password',
            imap_host = ?, imap_port = ?, imap_secure = ?,
            smtp_host = ?, smtp_port = ?, smtp_secure = ?,
            username = ?, encrypted_secret = ?,
            sync_days = ?, sync_limit = ?, two_way_sync = ?,
            sync_status = 'idle', sync_error = NULL
        WHERE id = ?
      `).run(
        displayName,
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
        id
      );
    } else {
      id = `acc-${crypto.randomUUID().slice(0, 12)}`;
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
        normalizedEmail,
        resolvedProvider,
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
    }

    const row = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as unknown as AccountRow;

    const formattedName = displayName ? displayName.charAt(0).toUpperCase() + displayName.slice(1) : '';
    if (formattedName) {
      db.prepare(`
        UPDATE profile
        SET display_name = CASE WHEN display_name IN ('Me', '', 'Alex Rivera') THEN ? ELSE display_name END,
            sign_off = CASE WHEN sign_off IN ('Best,', 'Best,\nAlex') THEN ? ELSE sign_off END
        WHERE id = 'default'
      `).run(formattedName, `Best,\n${formattedName.split(' ')[0]}`);
    }

    if (!skipInitialSync) {
      void syncMailAccount(id)
        .then(() => organizeAccountThreads(id, false, { proactive: false }))
        .catch((err) => console.error('[Initial sync error]', err));
    }

    res.status(201).json({ account: serializeAccount(row) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to connect account' });
  }
});

app.patch('/api/accounts/:id', (req, res) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as unknown as AccountRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Account not found' });
    return;
  }

  const { name, syncDays, syncLimit, twoWaySync, signature, signatureEnabled } = req.body || {};
  db.prepare(`
    UPDATE accounts
    SET name = COALESCE(?, name),
        sync_days = COALESCE(?, sync_days),
        sync_limit = COALESCE(?, sync_limit),
        two_way_sync = COALESCE(?, two_way_sync),
        signature = COALESCE(?, signature),
        signature_enabled = COALESCE(?, signature_enabled)
    WHERE id = ?
  `).run(
    name !== undefined ? String(name) : null,
    syncDays !== undefined ? Number(syncDays) : null,
    syncLimit !== undefined ? Number(syncLimit) : null,
    twoWaySync !== undefined ? (twoWaySync ? 1 : 0) : null,
    signature !== undefined ? String(signature).slice(0, 2000) : null,
    signatureEnabled !== undefined ? (signatureEnabled ? 1 : 0) : null,
    id
  );

  const updated = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as unknown as AccountRow;
  res.json({ account: serializeAccount(updated) });
});

app.delete('/api/accounts/:id', (req, res) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT provider, auth_type FROM accounts WHERE id = ?').get(id) as
    | { provider?: string; auth_type?: string }
    | undefined;
  db.prepare('DELETE FROM messages_fts WHERE account_id = ?').run(id);
  db.prepare('DELETE FROM briefings WHERE account_id = ?').run(id);
  db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
  refreshRuleMatchCounts();
  if (
    existing?.provider === 'outlook' &&
    existing?.auth_type === 'tiiny_cloud' &&
    config.outlookCloud.userIdManagedByApp &&
    isOutlookCloudConfigured()
  ) {
    void disconnectOutlookCloud('mail').catch((err) =>
      console.warn('[Outlook Cloud disconnect warning]', err instanceof Error ? err.message : err)
    );
  }
  res.json({ ok: true });
});

app.post('/api/accounts/:id/sync', async (req, res) => {
  const { id } = req.params;
  try {
    if (id === 'all') {
      const allAccounts = db.prepare('SELECT id FROM accounts WHERE is_active = 1').all() as Array<{ id: string }>;
      let totalSynced = 0;
      for (const a of allAccounts) {
        try {
          const r = await syncMailAccount(a.id);
          totalSynced += r.syncedCount;
          if (r.newThreads.length > 0) void organizeAccountThreads(a.id, false);
        } catch {
          // continue syncing other accounts
        }
      }
      res.json({ ok: true, syncedCount: totalSynced });
      return;
    }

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

// OAuth2 routes
app.get('/api/oauth/:provider/start', (req, res) => {
  const provider = req.params.provider;
  if (provider !== 'gmail' && provider !== 'outlook') {
    res.status(400).json({ error: 'Unsupported OAuth provider' });
    return;
  }
  try {
    const redirectOrigin = resolveOAuthRedirectOrigin(provider, getRequestOrigin(req));
    if (provider === 'gmail') {
      const warning = getGoogleRedirectUriWarning(redirectOrigin);
      if (warning) {
        res.status(400).json({ error: warning });
        return;
      }
    }
    const callbackUrl = `${redirectOrigin}/api/oauth/${provider}/callback`;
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

  const returnOrigin = config.isProd
    ? provider === 'gmail' || provider === 'outlook'
      ? resolveOAuthRedirectOrigin(provider, getRequestOrigin(req))
      : getRequestOrigin(req)
    : config.appUrl;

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

    db.prepare(`
      UPDATE profile
      SET display_name = CASE WHEN display_name = 'Me' OR display_name = '' THEN ? ELSE display_name END,
          sign_off = CASE WHEN sign_off = 'Best,' THEN ? ELSE sign_off END
      WHERE id = 'default'
    `).run(result.name, `Best,\n${result.name.split(' ')[0]}`);

    void syncMailAccount(id)
      .then(() => organizeAccountThreads(id, false, { proactive: false }))
      .catch((err) => console.error('[OAuth initial sync error]', err));

    // Auto-link & sync Google / Outlook Calendar alongside OAuth sign-in (zero extra setup)
    if (provider === 'gmail' || provider === 'outlook') {
      const calSourceId = ensureOAuthCalendarSource(id, provider, result.email.toLowerCase());
      void syncCalendarSource(calSourceId).catch((err) =>
        console.warn('[OAuth auto-calendar sync warning]', err instanceof Error ? err.message : err)
      );
    }

    res.redirect(`${returnOrigin}/?connected=${encodeURIComponent(id)}`);
  } catch (err) {
    const msg = encodeURIComponent(err instanceof Error ? err.message : 'OAuth failed');
    res.redirect(`${returnOrigin}/?oauth_error=${msg}`);
  }
});

// Tiiny Cloud Connectors routes for zero-Azure-config Outlook Mail & Calendar
app.get(
  '/api/connectors/outlook/:surface/auth-url',
  asyncRoute(async (req, res) => {
    const surface = req.params.surface as OutlookCloudSurface;
    if (surface !== 'mail' && surface !== 'calendar') {
      res.status(400).json({ error: 'Unsupported Outlook connector surface (expected mail or calendar)' });
      return;
    }
    if (!isOutlookCloudConfigured()) {
      res.status(400).json({
        error:
          'Tiiny Outlook Connector is not configured. Inject OUTLOOK_CLOUD_BASE_URL and OUTLOOK_CLOUD_API_KEY at startup.',
      });
      return;
    }
    const prompt = typeof req.query.prompt === 'string' && req.query.prompt.trim() ? req.query.prompt.trim() : 'select_account';
    const url = await getOutlookCloudAuthUrl(surface, prompt);
    res.json({ url });
  })
);

app.get(
  '/api/connectors/outlook/:surface/status',
  asyncRoute(async (req, res) => {
    const surface = req.params.surface as OutlookCloudSurface;
    if (surface !== 'mail' && surface !== 'calendar') {
      res.status(400).json({ error: 'Unsupported Outlook connector surface (expected mail or calendar)' });
      return;
    }
    if (!isOutlookCloudConfigured()) {
      res.json({ configured: false, connected: false, emailAddress: null });
      return;
    }

    const status = await getOutlookCloudStatus(surface);
    const shouldFinalize = req.query.finalize !== '0';

    if (surface === 'mail') {
      let accountRow: AccountRow | undefined;
      let calendarConnected = false;

      if (status.connected && shouldFinalize) {
        const email = (status.emailAddress || `outlook-${getOutlookCloudUserId().slice(-8)}@outlook.com`).toLowerCase();
        const displayName = email.split('@')[0] || 'Outlook';
        const preset = getProviderPresets().find((p) => p.id === 'outlook');
        const encrypted = encryptSecret({ cloudUserId: getOutlookCloudUserId() });

        const existing = db
          .prepare('SELECT * FROM accounts WHERE email = ? AND provider = ?')
          .get(email, 'outlook') as unknown as AccountRow | undefined;

        let id: string;
        let isNewlyConnected = false;
        if (existing) {
          id = existing.id;
          isNewlyConnected = existing.auth_type !== 'tiiny_cloud' || !existing.last_synced_at;
          db.prepare(`
            UPDATE accounts
            SET auth_type = 'tiiny_cloud', encrypted_secret = ?, sync_status = CASE WHEN sync_status = 'error' THEN 'idle' ELSE sync_status END, sync_error = NULL, is_active = 1
            WHERE id = ?
          `).run(encrypted, id);
        } else {
          id = `acc-${crypto.randomUUID().slice(0, 12)}`;
          isNewlyConnected = true;
          const now = new Date().toISOString();
          db.prepare(`
            INSERT INTO accounts (
              id, name, email, provider, auth_type,
              imap_host, imap_port, imap_secure,
              smtp_host, smtp_port, smtp_secure,
              username, encrypted_secret,
              sync_days, sync_limit, two_way_sync,
              sync_status, is_active, created_at
            ) VALUES (?, ?, ?, 'outlook', 'tiiny_cloud', ?, ?, ?, ?, ?, ?, ?, ?, 30, 50, 0, 'idle', 1, ?)
          `).run(
            id,
            displayName,
            email,
            preset?.imapHost || 'outlook.office365.com',
            preset?.imapPort || 993,
            preset?.imapSecure === false ? 0 : 1,
            preset?.smtpHost || 'smtp.office365.com',
            preset?.smtpPort || 587,
            preset?.smtpSecure ? 1 : 0,
            email,
            encrypted,
            now
          );
        }

        db.prepare(`
          UPDATE profile
          SET display_name = CASE WHEN display_name = 'Me' OR display_name = '' THEN ? ELSE display_name END,
              sign_off = CASE WHEN sign_off = 'Best,' THEN ? ELSE sign_off END
          WHERE id = 'default'
        `).run(displayName, `Best,\n${displayName.split(' ')[0]}`);

        if (isNewlyConnected) {
          void syncMailAccount(id)
            .then(() => organizeAccountThreads(id, false, { proactive: false }))
            .catch((err) => console.error('[Outlook Cloud initial sync error]', err));
        }

        // If Outlook Calendar is already connected on the same cloud user, auto-link & sync it too
        try {
          const calStatus = await getOutlookCloudStatus('calendar');
          if (calStatus.connected) {
            calendarConnected = true;
            const calSourceId = ensureOutlookCloudCalendarSource(calStatus.emailAddress || email, id);
            void syncCalendarSource(calSourceId).catch((err) =>
              console.warn('[Outlook Cloud auto-calendar sync warning]', err instanceof Error ? err.message : err)
            );
          }
        } catch {
          // non-blocking
        }

        accountRow = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as unknown as AccountRow;
      }

      res.json({
        configured: true,
        ...status,
        calendarConnected,
        ...(accountRow ? { account: serializeAccount(accountRow) } : {}),
      });
      return;
    }

    // surface === 'calendar'
    let sourceRow: CalendarSourceRow | undefined;
    let syncedCount = 0;
    let syncError: string | null = null;
    if (status.connected && shouldFinalize) {
      const linkedAccount = db
        .prepare("SELECT id, email FROM accounts WHERE provider = 'outlook' AND auth_type = 'tiiny_cloud' ORDER BY created_at DESC LIMIT 1")
        .get() as { id: string; email: string } | undefined;
      const sourceId = ensureOutlookCloudCalendarSource(
        status.emailAddress || linkedAccount?.email || null,
        linkedAccount?.id || null
      );
      if (req.query.sync !== '0') {
        try {
          const syncRes = await syncCalendarSource(sourceId);
          syncedCount = syncRes.syncedCount;
        } catch (err) {
          syncError = err instanceof Error ? err.message : 'Calendar sync failed';
        }
      }
      sourceRow = db.prepare('SELECT * FROM calendar_sources WHERE id = ?').get(sourceId) as unknown as CalendarSourceRow;
    }

    res.json({
      configured: true,
      ...status,
      syncedCount,
      syncError,
      ...(sourceRow ? { source: serializeCalendarSource(sourceRow) } : {}),
    });
  })
);

app.delete(
  '/api/connectors/outlook/:surface/connection',
  asyncRoute(async (req, res) => {
    const surface = req.params.surface as OutlookCloudSurface;
    if (surface !== 'mail' && surface !== 'calendar') {
      res.status(400).json({ error: 'Unsupported Outlook connector surface (expected mail or calendar)' });
      return;
    }
    if (!isOutlookCloudConfigured()) {
      res.status(400).json({ error: 'Tiiny Outlook Connector is not configured' });
      return;
    }
    const success = await disconnectOutlookCloud(surface);
    if (surface === 'calendar') {
      db.prepare('DELETE FROM calendar_sources WHERE ics_url = ?').run(TIINY_OUTLOOK_CLOUD_CALENDAR_MARKER);
    }
    res.json({ ok: success });
  })
);

// Organize inbox (explicit user click runs interactively; automatic background syncs default to proactive priority=2)
app.post('/api/accounts/:id/organize', (req, res) => {
  const { id } = req.params;
  const forceAll = Boolean(req.body?.forceAll);
  if (id === 'all') {
    const accs = db.prepare('SELECT id FROM accounts WHERE is_active = 1').all() as Array<{ id: string }>;
    for (const a of accs) void organizeAccountThreads(a.id, forceAll, { proactive: false });
    const states = accs.map((a) => getOrganizeJobState(a.id));
    res.json({
      status: {
        accountId: 'all',
        running: states.some((s) => s.running),
        total: states.reduce((acc, s) => acc + s.total, 0),
        completed: states.reduce((acc, s) => acc + s.completed, 0),
        currentSubject: states.find((s) => s.running)?.currentSubject || '',
        error: states.find((s) => s.error)?.error,
      },
    });
    return;
  }
  void organizeAccountThreads(id, forceAll, { proactive: false });
  res.json({ status: getOrganizeJobState(id) });
});

app.get('/api/accounts/:id/organize/status', (req, res) => {
  const { id } = req.params;
  if (id === 'all') {
    const accs = db.prepare('SELECT id FROM accounts WHERE is_active = 1').all() as Array<{ id: string }>;
    const states = accs.map((a) => getOrganizeJobState(a.id));
    const running = states.some((s) => s.running);
    const total = states.reduce((acc, s) => acc + s.total, 0);
    const completed = states.reduce((acc, s) => acc + s.completed, 0);
    const err = states.find((s) => s.error)?.error;
    res.json({
      status: {
        accountId: 'all',
        running,
        total,
        completed,
        currentSubject: states.find((s) => s.running)?.currentSubject || '',
        error: err,
      },
    });
    return;
  }
  res.json({ status: getOrganizeJobState(id) });
});

// Threads (with Unified Inbox 'all', Snoozed, Trash, Spam, and Search Operators)
app.get('/api/threads', (req, res) => {
  const accountId = String(req.query.accountId || '');
  const view = String(req.query.view || 'inbox');
  const rawQ = String(req.query.q || '').trim();
  const filterHasAttachment = req.query.hasAttachment === '1';
  const filterUnreadOnly = req.query.unreadOnly === '1';
  const labelId = String(req.query.labelId || '').trim();

  if (!accountId) {
    res.json({ threads: [], counts: {} });
    return;
  }

  // Wake any snoozes that came due
  processDueSnoozesAndReminders();

  const isAllAccounts = accountId === 'all';
  const accWhere = isAllAccounts ? '1=1' : 'account_id = ?';
  const accArgs = isAllAccounts ? [] : [accountId];

  // Parse search operators like from:sarah has:attachment is:unread is:starred
  let searchText = rawQ;
  let fromFilter = '';
  let requireAttachment = filterHasAttachment;
  let requireUnread = filterUnreadOnly;
  let requireStarred = false;

  if (rawQ) {
    const fromMatch = rawQ.match(/from:([^\s]+)/i);
    if (fromMatch) {
      fromFilter = fromMatch[1].toLowerCase();
      searchText = searchText.replace(fromMatch[0], '').trim();
    }
    if (/has:attachment/i.test(searchText)) {
      requireAttachment = true;
      searchText = searchText.replace(/has:attachment/gi, '').trim();
    }
    if (/is:unread/i.test(searchText)) {
      requireUnread = true;
      searchText = searchText.replace(/is:unread/gi, '').trim();
    }
    if (/is:starred/i.test(searchText)) {
      requireStarred = true;
      searchText = searchText.replace(/is:starred/gi, '').trim();
    }
  }

  let rows: ThreadRow[] = [];

  if (labelId && !rawQ && !requireAttachment && !requireUnread) {
    rows = db
      .prepare(
        `SELECT t.* FROM threads t
         JOIN thread_labels tl ON tl.thread_id = t.id
         WHERE ${isAllAccounts ? '1=1' : 't.account_id = ?'} AND t.is_trashed = 0 AND t.is_spam = 0 AND tl.label_id = ?
         ORDER BY t.last_message_at DESC`
      )
      .all(...accArgs, labelId) as unknown as ThreadRow[];
  } else if (rawQ || requireAttachment || requireUnread) {
    // Search across all non-trashed, non-spam threads (including archived & sent!)
    const baseCandidates = new Map<string, ThreadRow>();

    if (searchText) {
      const ftsQuery = searchText
        .replace(/[^a-zA-Z0-9\s@._\-\u4e00-\u9fa5]/g, ' ')
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => `"${w}"*`)
        .join(' ');

      if (ftsQuery) {
        try {
          const ftsRows = (
            isAllAccounts
              ? db
                  .prepare('SELECT DISTINCT thread_id FROM messages_fts WHERE messages_fts MATCH ? LIMIT 60')
                  .all(ftsQuery)
              : db
                  .prepare('SELECT DISTINCT thread_id FROM messages_fts WHERE account_id = ? AND messages_fts MATCH ? LIMIT 60')
                  .all(accountId, ftsQuery)
          ) as Array<{ thread_id: string }>;
          for (const fr of ftsRows) {
            const t = db
              .prepare('SELECT * FROM threads WHERE id = ? AND is_trashed = 0 AND is_spam = 0')
              .get(fr.thread_id) as unknown as ThreadRow | undefined;
            if (t) baseCandidates.set(t.id, t);
          }
        } catch {
          // ignore malformed fts
        }
      }

      const like = `%${searchText}%`;
      const direct = db
        .prepare(
          `SELECT * FROM threads t
           WHERE ${isAllAccounts ? '1=1' : 't.account_id = ?'} AND t.is_trashed = 0 AND t.is_spam = 0
             AND (
               t.subject LIKE ? OR t.snippet LIKE ? OR t.ai_summary LIKE ? OR t.participants_json LIKE ?
               OR EXISTS (
                 SELECT 1 FROM messages m
                 WHERE m.thread_id = t.id AND (m.body_text LIKE ? OR m.subject LIKE ? OR m.from_name LIKE ? OR m.from_email LIKE ?)
               )
             )
           ORDER BY t.last_message_at DESC LIMIT 80`
        )
        .all(...accArgs, like, like, like, like, like, like, like, like) as unknown as ThreadRow[];
      for (const r of direct) baseCandidates.set(r.id, r);
    } else {
      const all = db
        .prepare(`SELECT * FROM threads WHERE ${accWhere} AND is_trashed = 0 AND is_spam = 0 ORDER BY last_message_at DESC LIMIT 120`)
        .all(...accArgs) as unknown as ThreadRow[];
      for (const r of all) baseCandidates.set(r.id, r);
    }

    rows = Array.from(baseCandidates.values()).filter((t) => {
      if (fromFilter && !t.participants_json.toLowerCase().includes(fromFilter)) return false;
      if (requireUnread && !t.is_unread) return false;
      if (requireStarred && !t.is_starred) return false;
      if (requireAttachment) {
        const c1 = (db.prepare('SELECT COUNT(*) as c FROM attachments WHERE thread_id = ? AND is_inline = 0').get(t.id) as { c: number }).c;
        const c2 = (
          db
            .prepare("SELECT COUNT(*) as c FROM messages WHERE thread_id = ? AND attachments_json != '[]' AND attachments_json != ''")
            .get(t.id) as { c: number }
        ).c;
        if (c1 === 0 && c2 === 0) return false;
      }
      return true;
    });
    rows.sort((a, b) => b.last_message_at.localeCompare(a.last_message_at));
  } else {
    const activeClause = `${accWhere} AND is_trashed = 0 AND is_spam = 0 AND is_archived = 0 AND snoozed_until IS NULL AND (is_sent_only = 0 OR remind_if_no_reply_at IS NOT NULL)`;
    if (view === 'trash') {
      rows = db
        .prepare(`SELECT * FROM threads WHERE ${accWhere} AND is_trashed = 1 ORDER BY last_message_at DESC`)
        .all(...accArgs) as unknown as ThreadRow[];
    } else if (view === 'spam') {
      rows = db
        .prepare(`SELECT * FROM threads WHERE ${accWhere} AND is_spam = 1 AND is_trashed = 0 ORDER BY last_message_at DESC`)
        .all(...accArgs) as unknown as ThreadRow[];
    } else if (view === 'snoozed') {
      rows = db
        .prepare(`SELECT * FROM threads WHERE ${accWhere} AND is_trashed = 0 AND is_spam = 0 AND snoozed_until IS NOT NULL ORDER BY snoozed_until ASC`)
        .all(...accArgs) as unknown as ThreadRow[];
    } else if (view === 'archived') {
      rows = db
        .prepare(`SELECT * FROM threads WHERE ${accWhere} AND is_archived = 1 AND is_trashed = 0 AND is_spam = 0 ORDER BY last_message_at DESC`)
        .all(...accArgs) as unknown as ThreadRow[];
    } else if (view === 'starred') {
      rows = db
        .prepare(`SELECT * FROM threads WHERE ${accWhere} AND is_starred = 1 AND is_trashed = 0 AND is_spam = 0 ORDER BY last_message_at DESC`)
        .all(...accArgs) as unknown as ThreadRow[];
    } else if (view === 'drafts') {
      rows = db
        .prepare(`SELECT * FROM threads WHERE ${activeClause} AND ai_draft IS NOT NULL AND ai_draft != '' ORDER BY last_message_at DESC`)
        .all(...accArgs) as unknown as ThreadRow[];
    } else if (view === 'sent') {
      rows = db
        .prepare(
          `SELECT DISTINCT t.* FROM threads t
           JOIN messages m ON m.thread_id = t.id
           WHERE ${isAllAccounts ? '1=1' : 't.account_id = ?'} AND t.is_trashed = 0 AND m.is_from_me = 1
           ORDER BY t.last_message_at DESC`
        )
        .all(...accArgs) as unknown as ThreadRow[];
    } else if (['priority', 'waiting', 'fyi', 'digest'].includes(view)) {
      rows = db
        .prepare(`SELECT * FROM threads WHERE ${activeClause} AND ai_triaged = 1 AND ai_category = ? ORDER BY last_message_at DESC`)
        .all(...accArgs, view) as unknown as ThreadRow[];
    } else {
      rows = db
        .prepare(`SELECT * FROM threads WHERE ${activeClause} ORDER BY last_message_at DESC`)
        .all(...accArgs) as unknown as ThreadRow[];
    }
  }

  // Counts
  const activeThreads = db
    .prepare(
      `SELECT ai_category, is_unread, is_starred, ai_draft, ai_triaged
       FROM threads
       WHERE ${accWhere} AND is_archived = 0 AND is_trashed = 0 AND is_spam = 0 AND snoozed_until IS NULL AND (is_sent_only = 0 OR remind_if_no_reply_at IS NOT NULL)`
    )
    .all(...accArgs) as Array<{
    ai_category: string;
    is_unread: number;
    is_starred: number;
    ai_draft: string | null;
    ai_triaged: number;
  }>;

  const snoozedCount = (
    db
      .prepare(`SELECT COUNT(*) as c FROM threads WHERE ${accWhere} AND is_trashed = 0 AND is_spam = 0 AND snoozed_until IS NOT NULL`)
      .get(...accArgs) as { c: number }
  ).c;

  const scheduledCount = (
    db
      .prepare(`SELECT COUNT(*) as c FROM scheduled_sends WHERE ${accWhere} AND status = 'pending' AND is_undo_window = 0`)
      .get(...accArgs) as { c: number }
  ).c;

  const trashCount = (
    db.prepare(`SELECT COUNT(*) as c FROM threads WHERE ${accWhere} AND is_trashed = 1`).get(...accArgs) as { c: number }
  ).c;

  const spamCount = (
    db
      .prepare(`SELECT COUNT(*) as c FROM threads WHERE ${accWhere} AND is_spam = 1 AND is_trashed = 0`)
      .get(...accArgs) as { c: number }
  ).c;

  const sentCount = (
    db
      .prepare(
        `SELECT COUNT(DISTINCT t.id) as c FROM threads t
         JOIN messages m ON m.thread_id = t.id
         WHERE ${isAllAccounts ? '1=1' : 't.account_id = ?'} AND t.is_trashed = 0 AND m.is_from_me = 1`
      )
      .get(...accArgs) as { c: number }
  ).c;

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
    sent: sentCount,
    snoozed: snoozedCount,
    scheduled: scheduledCount,
    trash: trashCount,
    spam: spamCount,
  };

  res.json({
    threads: rows.map(serializeThread),
    counts,
  });
});

app.get('/api/threads/:id', (req, res) => {
  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(req.params.id) as unknown as ThreadRow | undefined;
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
  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(req.params.id) as unknown as ThreadRow | undefined;
  if (!thread) {
    res.status(404).json({ error: 'Thread not found' });
    return;
  }

  const {
    isUnread,
    isStarred,
    isArchived,
    isTrashed,
    isSpam,
    aiCategory,
    aiNeedsReply,
    aiDraft,
    aiActionItems,
    aiDates,
    snoozedUntil,
  } = req.body || {};

  const flags = {
    read: isUnread !== undefined ? !isUnread : undefined,
    starred: isStarred,
    archived: isArchived,
    trashed: isTrashed,
    spam: isSpam,
  };
  let syncedInOutlook = false;
  if (Object.values(flags).some(value => value !== undefined)) {
    try {
      syncedInOutlook = await syncOutlookThreadAction(thread.id, flags);
    } catch {
      res.status(502).json({ error: 'Outlook could not update the conversation. Please sync and try again.' });
      return;
    }
  }

  db.prepare(`
    UPDATE threads
    SET is_unread = COALESCE(?, is_unread),
        is_starred = COALESCE(?, is_starred),
        is_archived = COALESCE(?, is_archived),
        is_trashed = COALESCE(?, is_trashed),
        is_spam = COALESCE(?, is_spam),
        ai_category = COALESCE(?, ai_category),
        ai_needs_reply = COALESCE(?, ai_needs_reply),
        ai_triaged = CASE WHEN ? IS NOT NULL THEN 1 ELSE ai_triaged END,
        ai_draft = CASE WHEN ? = 1 THEN ? ELSE ai_draft END,
        ai_draft_updated_at = CASE WHEN ? = 1 THEN ? ELSE ai_draft_updated_at END,
        ai_action_items_json = COALESCE(?, ai_action_items_json),
        ai_dates_json = COALESCE(?, ai_dates_json),
        snoozed_until = CASE WHEN ? = 1 THEN ? ELSE snoozed_until END
    WHERE id = ?
  `).run(
    isUnread !== undefined ? (isUnread ? 1 : 0) : null,
    isStarred !== undefined ? (isStarred ? 1 : 0) : null,
    isArchived !== undefined ? (isArchived ? 1 : 0) : null,
    isTrashed !== undefined ? (isTrashed ? 1 : 0) : null,
    isSpam !== undefined ? (isSpam ? 1 : 0) : null,
    aiCategory !== undefined ? String(aiCategory) : null,
    aiNeedsReply !== undefined ? (aiNeedsReply ? 1 : 0) : null,
    aiCategory !== undefined ? String(aiCategory) : null,
    aiDraft !== undefined ? 1 : 0,
    aiDraft !== undefined ? aiDraft : null,
    aiDraft !== undefined ? 1 : 0,
    aiDraft !== undefined ? new Date().toISOString() : null,
    aiActionItems !== undefined ? JSON.stringify(aiActionItems) : null,
    aiDates !== undefined ? JSON.stringify(aiDates) : null,
    snoozedUntil !== undefined ? 1 : 0,
    snoozedUntil !== undefined ? snoozedUntil : null,
    thread.id
  );

  if (
    isArchived !== undefined ||
    isTrashed !== undefined ||
    isSpam !== undefined ||
    aiCategory !== undefined ||
    aiNeedsReply !== undefined ||
    aiDates !== undefined ||
    snoozedUntil !== undefined
  ) {
    db.prepare("DELETE FROM briefings WHERE account_id IN (?, 'all')").run(thread.account_id);
  }

  if (!syncedInOutlook && (isUnread !== undefined || isStarred !== undefined || isArchived !== undefined || isTrashed !== undefined)) {
    void syncThreadFlagToServerIfEnabled(thread.account_id, thread.id, flags);
  }

  const updated = db.prepare('SELECT * FROM threads WHERE id = ?').get(thread.id) as unknown as ThreadRow;
  res.json({ thread: serializeThread(updated) });
});

app.post('/api/threads/:id/snooze', (req, res) => {
  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(req.params.id) as unknown as ThreadRow | undefined;
  if (!thread) {
    res.status(404).json({ error: 'Thread not found' });
    return;
  }
  const { snoozedUntil } = req.body || {};
  db.prepare(`
    UPDATE threads
    SET snoozed_until = ?,
        is_archived = CASE WHEN ? IS NULL THEN 0 ELSE is_archived END
    WHERE id = ?
  `).run(snoozedUntil || null, snoozedUntil || null, thread.id);
  db.prepare('DELETE FROM briefings WHERE account_id = ?').run(thread.account_id);

  const updated = db.prepare('SELECT * FROM threads WHERE id = ?').get(thread.id) as unknown as ThreadRow;
  res.json({ thread: serializeThread(updated) });
});

app.post('/api/threads/:id/unsubscribe', async (req, res) => {
  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(req.params.id) as unknown as ThreadRow | undefined;
  if (!thread) {
    res.status(404).json({ error: 'Thread not found' });
    return;
  }
  const msg = db
    .prepare('SELECT * FROM messages WHERE thread_id = ? AND list_unsubscribe IS NOT NULL ORDER BY sent_at DESC LIMIT 1')
    .get(thread.id) as unknown as MessageRow | undefined;

  const target = msg?.list_unsubscribe || null;
  let oneClickAttempted = false;

  if (target && /^https?:\/\//i.test(target)) {
    try {
      await fetch(target, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'List-Unsubscribe=One-Click',
        signal: AbortSignal.timeout(5000),
      });
      oneClickAttempted = true;
    } catch {
      // Fallback: client can still open target URL
    }
  }

  const muteSender = req.body?.muteSender !== false;
  if (muteSender && msg?.from_email) {
    const email = msg.from_email.toLowerCase();
    db.prepare(`
      INSERT INTO sender_preferences (id, email_or_domain, match_type, forced_category, is_vip, is_muted, updated_at)
      VALUES (?, ?, 'email', 'digest', 0, 1, ?)
      ON CONFLICT(email_or_domain) DO UPDATE SET is_muted = 1, forced_category = 'digest', updated_at = excluded.updated_at
    `).run(`sp-${crypto.randomUUID().slice(0, 10)}`, email, new Date().toISOString());
  }

  db.prepare('UPDATE threads SET unsubscribed = 1, is_archived = 1 WHERE id = ?').run(thread.id);
  db.prepare('DELETE FROM briefings WHERE account_id = ?').run(thread.account_id);

  const updated = db.prepare('SELECT * FROM threads WHERE id = ?').get(thread.id) as unknown as ThreadRow;
  res.json({
    ok: true,
    url: target,
    oneClickAttempted,
    thread: serializeThread(updated),
  });
});

app.post('/api/threads/:id/rsvp', async (req, res) => {
  try {
    const { messageId, status } = req.body || {};
    if (!messageId || !['accepted', 'tentative', 'declined'].includes(status)) {
      res.status(400).json({ error: 'messageId and valid status (accepted/tentative/declined) are required.' });
      return;
    }
    const invite = await respondToCalendarInvite({
      threadId: req.params.id,
      messageId,
      status,
    });
    const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(req.params.id) as unknown as ThreadRow;
    const messages = db
      .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY sent_at ASC')
      .all(req.params.id) as unknown as MessageRow[];
    res.json({
      ok: true,
      invite,
      thread: serializeThread(thread),
      messages: messages.map(serializeMessage),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'RSVP failed' });
  }
});

app.post('/api/threads/bulk-archive', async (req, res) => {
  const { accountId, threadIds } = req.body || {};
  if (!Array.isArray(threadIds) || threadIds.length === 0) {
    res.json({ archived: 0 });
    return;
  }
  const stmt = db.prepare('UPDATE threads SET is_archived = 1, is_unread = 0 WHERE id = ?');
  let outlookFailed = false;
  for (const tid of threadIds) {
    try {
      await syncOutlookThreadAction(String(tid), outlookBulkActions.get('archive')!);
    } catch {
      outlookFailed = true;
      continue;
    }
    stmt.run(String(tid));
  }
  if (accountId && accountId !== 'all') {
    db.prepare('DELETE FROM briefings WHERE account_id = ?').run(String(accountId));
  } else {
    db.prepare('DELETE FROM briefings').run();
  }
  if (outlookFailed) {
    res.status(502).json({ error: 'Outlook could not archive all conversations. Please sync and try again.' });
    return;
  }
  res.json({ archived: threadIds.length });
});

app.post('/api/threads/bulk-action', async (req, res) => {
  const { threadIds, action, category, snoozedUntil } = req.body || {};
  if (!Array.isArray(threadIds) || threadIds.length === 0 || !action) {
    res.status(400).json({ error: 'threadIds and action are required.' });
    return;
  }

  const outlookAction = outlookBulkActions.get(action);
  let outlookFailed = false;
  for (const rawId of threadIds) {
    const tid = String(rawId);
    if (outlookAction) {
      try {
        await syncOutlookThreadAction(tid, outlookAction);
      } catch {
        outlookFailed = true;
        continue;
      }
    }
    if (action === 'archive') {
      db.prepare('UPDATE threads SET is_archived = 1, is_unread = 0, snoozed_until = NULL WHERE id = ?').run(tid);
    } else if (action === 'unarchive') {
      db.prepare('UPDATE threads SET is_archived = 0, is_trashed = 0, is_spam = 0 WHERE id = ?').run(tid);
    } else if (action === 'trash') {
      db.prepare('UPDATE threads SET is_trashed = 1, is_unread = 0, snoozed_until = NULL WHERE id = ?').run(tid);
    } else if (action === 'restore') {
      db.prepare('UPDATE threads SET is_trashed = 0, is_spam = 0, is_archived = 0 WHERE id = ?').run(tid);
    } else if (action === 'deletePermanent') {
      db.prepare('DELETE FROM messages_fts WHERE thread_id = ?').run(tid);
      db.prepare('DELETE FROM threads WHERE id = ?').run(tid);
    } else if (action === 'spam') {
      db.prepare('UPDATE threads SET is_spam = 1, is_unread = 0, snoozed_until = NULL WHERE id = ?').run(tid);
    } else if (action === 'notSpam') {
      db.prepare('UPDATE threads SET is_spam = 0, is_archived = 0 WHERE id = ?').run(tid);
    } else if (action === 'markRead') {
      db.prepare('UPDATE threads SET is_unread = 0 WHERE id = ?').run(tid);
    } else if (action === 'markUnread') {
      db.prepare('UPDATE threads SET is_unread = 1 WHERE id = ?').run(tid);
    } else if (action === 'star') {
      db.prepare('UPDATE threads SET is_starred = 1 WHERE id = ?').run(tid);
    } else if (action === 'unstar') {
      db.prepare('UPDATE threads SET is_starred = 0 WHERE id = ?').run(tid);
    } else if (action === 'moveCategory' && category) {
      db.prepare('UPDATE threads SET ai_category = ?, ai_triaged = 1, is_archived = 0, is_spam = 0, is_trashed = 0 WHERE id = ?').run(
        String(category),
        tid
      );
    } else if (action === 'snooze' && snoozedUntil) {
      db.prepare('UPDATE threads SET snoozed_until = ? WHERE id = ?').run(String(snoozedUntil), tid);
    }
  }

  db.prepare('DELETE FROM briefings').run();
  if (outlookFailed) {
    res.status(502).json({ error: 'Outlook could not update all conversations. Please sync and try again.' });
    return;
  }
  res.json({ ok: true, affected: threadIds.length });
});

// Attachments: upload, stream/download, AI analyze
app.post('/api/attachments/upload', (req, res) => {
  try {
    const { accountId, filename, contentType, contentBase64 } = req.body || {};
    if (!accountId || !filename || !contentBase64) {
      res.status(400).json({ error: 'accountId, filename, and contentBase64 are required.' });
      return;
    }
    const cleanB64 = String(contentBase64).replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.length > 15 * 1024 * 1024) {
      res.status(400).json({ error: 'Attachment exceeds 15 MB limit.' });
      return;
    }
    const saved = saveAttachmentBuffer({
      accountId: String(accountId),
      filename: String(filename),
      contentType: String(contentType || 'application/octet-stream'),
      content: buf,
      isInline: false,
    });
    res.status(201).json({ attachment: serializeAttachment(saved) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Upload failed' });
  }
});

app.get('/api/attachments/:id/content', (req, res) => {
  const att = db.prepare('SELECT * FROM attachments WHERE id = ?').get(req.params.id) as unknown as
    | AttachmentRow
    | undefined;
  if (!att || !fs.existsSync(att.storage_path)) {
    res.status(404).json({ error: 'Attachment not found' });
    return;
  }
  const forceDownload = req.query.download === '1';
  res.setHeader('Content-Type', att.content_type || 'application/octet-stream');
  res.setHeader(
    'Content-Disposition',
    `${forceDownload ? 'attachment' : 'inline'}; filename="${encodeURIComponent(att.filename)}"`
  );
  fs.createReadStream(att.storage_path).pipe(res);
});

app.post('/api/attachments/:id/analyze', async (req, res) => {
  try {
    const force = Boolean(req.body?.force);
    const summary = await analyzeAttachment(req.params.id, force);
    const att = db.prepare('SELECT * FROM attachments WHERE id = ?').get(req.params.id) as unknown as AttachmentRow;
    res.json({ ok: true, summary, attachment: serializeAttachment(att) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Attachment analysis failed' });
  }
});

app.post('/api/attachments/:id/red-flags', async (req, res) => {
  try {
    const force = Boolean(req.body?.force);
    const report = await analyzeContractRedFlags(req.params.id, force);
    const att = db.prepare('SELECT * FROM attachments WHERE id = ?').get(req.params.id) as unknown as AttachmentRow;
    res.json({ ok: true, report, attachment: serializeAttachment(att) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Contract red-flag check failed' });
  }
});

app.post('/api/attachments/diff', async (req, res) => {
  try {
    const { baseAttachmentId, compareAttachmentId } = req.body || {};
    if (!baseAttachmentId || !compareAttachmentId) {
      res.status(400).json({ error: 'baseAttachmentId and compareAttachmentId are required' });
      return;
    }
    const diff = await diffAttachmentsWithAi(String(baseAttachmentId), String(compareAttachmentId));
    res.json({ ok: true, diff });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Document diff failed' });
  }
});

// Send email immediately OR queue for Undo Send / Schedule Send
app.post('/api/messages/send', async (req, res) => {
  try {
    const {
      accountId,
      to,
      cc,
      bcc,
      subject,
      bodyText,
      bodyHtml,
      threadId,
      inReplyTo,
      attachmentIds,
      remindIfNoReplyDays,
    } = req.body || {};

    if (!accountId || !Array.isArray(to) || to.length === 0 || !subject || !bodyText?.trim()) {
      res.status(400).json({ error: 'Recipient, subject, and message body are required.' });
      return;
    }

    const result = await sendEmailMessage({
      accountId,
      to,
      cc,
      bcc,
      subject,
      bodyText: bodyText.trim(),
      bodyHtml: bodyHtml || null,
      threadId,
      inReplyTo,
      attachmentIds: Array.isArray(attachmentIds) ? attachmentIds : [],
      remindIfNoReplyDays: remindIfNoReplyDays ? Number(remindIfNoReplyDays) : null,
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

app.post('/api/messages/queue-send', (req, res) => {
  const {
    accountId,
    to,
    cc,
    bcc,
    subject,
    bodyText,
    bodyHtml,
    threadId,
    inReplyTo,
    attachmentIds,
    sendAt,
    undoSeconds,
    remindIfNoReplyDays,
  } = req.body || {};

  if (!accountId || !Array.isArray(to) || to.length === 0 || !subject || !bodyText?.trim()) {
    res.status(400).json({ error: 'Recipient, subject, and message body are required.' });
    return;
  }

  const profile = db.prepare('SELECT undo_send_seconds FROM profile WHERE id = ?').get('default') as
    | { undo_send_seconds: number }
    | undefined;

  const isUndoWindow = !sendAt;
  const delaySec = undoSeconds !== undefined ? Number(undoSeconds) : profile?.undo_send_seconds ?? 8;
  const resolvedSendAt = sendAt
    ? new Date(sendAt).toISOString()
    : new Date(Date.now() + Math.max(0, delaySec) * 1000).toISOString();

  const id = `sched-${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO scheduled_sends (
      id, account_id, thread_id, in_reply_to, to_json, cc_json, bcc_json,
      subject, body_text, body_html, attachment_ids_json,
      send_at, is_undo_window, remind_if_no_reply_days, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
  `).run(
    id,
    accountId,
    threadId || null,
    inReplyTo || null,
    JSON.stringify(to),
    JSON.stringify(cc || []),
    JSON.stringify(bcc || []),
    subject,
    bodyText.trim(),
    bodyHtml || null,
    JSON.stringify(Array.isArray(attachmentIds) ? attachmentIds : []),
    resolvedSendAt,
    isUndoWindow ? 1 : 0,
    remindIfNoReplyDays ? Number(remindIfNoReplyDays) : null,
    now
  );

  // Clear AI draft on thread while send is queued
  if (threadId) {
    db.prepare('UPDATE threads SET ai_draft = NULL WHERE id = ?').run(threadId);
  }

  const row = db.prepare('SELECT * FROM scheduled_sends WHERE id = ?').get(id) as unknown as ScheduledSendRow;
  res.status(201).json({ ok: true, scheduled: serializeScheduledSend(row) });
});

app.get('/api/scheduled', (req, res) => {
  const accountId = String(req.query.accountId || '');
  const rows = (
    !accountId || accountId === 'all'
      ? db.prepare("SELECT * FROM scheduled_sends WHERE status IN ('pending', 'failed') ORDER BY send_at ASC").all()
      : db
          .prepare("SELECT * FROM scheduled_sends WHERE account_id = ? AND status IN ('pending', 'failed') ORDER BY send_at ASC")
          .all(accountId)
  ) as unknown as ScheduledSendRow[];
  res.json({ scheduled: rows.map(serializeScheduledSend) });
});

app.post('/api/scheduled/:id/cancel', (req, res) => {
  const row = db.prepare('SELECT * FROM scheduled_sends WHERE id = ?').get(req.params.id) as unknown as
    | ScheduledSendRow
    | undefined;
  if (!row) {
    res.status(404).json({ error: 'Scheduled message not found' });
    return;
  }
  const result = db
    .prepare("UPDATE scheduled_sends SET status = 'cancelled' WHERE id = ? AND status = 'pending'")
    .run(row.id);

  if (result.changes === 0) {
    res.status(409).json({ error: 'Message was already sent and cannot be recalled.' });
    return;
  }

  // Restore draft text back onto thread if it was a reply
  if (row.thread_id) {
    db.prepare('UPDATE threads SET ai_draft = ?, ai_draft_updated_at = ? WHERE id = ?').run(
      row.body_text,
      new Date().toISOString(),
      row.thread_id
    );
  }

  res.json({ ok: true, cancelled: serializeScheduledSend(row) });
});

app.post('/api/scheduled/flush', async (_req, res) => {
  const dispatched = await processDueScheduledSends();
  const woken = processDueSnoozesAndReminders();
  res.json({ ok: true, dispatched, ...woken });
});

// AI actions on individual threads
app.post('/api/threads/:id/triage', async (req, res) => {
  try {
    const updated = await triageThread(req.params.id);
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
    const { draft, usedMemories } = await generateDraftForThread(req.params.id, {
      intent,
      shorthand,
      tone,
      existingDraft,
    });
    const updated = db.prepare('SELECT * FROM threads WHERE id = ?').get(req.params.id) as unknown as ThreadRow;
    res.json({ draft, usedMemories, thread: serializeThread(updated) });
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
    processDueSnoozesAndReminders();
    if (accountId === 'all') {
      const first = db.prepare('SELECT id FROM accounts WHERE is_active = 1 LIMIT 1').get() as
        | { id: string }
        | undefined;
      if (!first) {
        res.status(404).json({ error: 'No connected accounts' });
        return;
      }
    }
    const briefing = await getOrGenerateBriefing(accountId, refresh);
    res.json({ briefing });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build briefing' });
  }
});

// Ask Inbox (powered by the 40-step local Email Agent)
app.post('/api/ai/ask', async (req, res) => {
  try {
    const { accountId, question, history, maxSteps } = req.body || {};
    if (!question?.trim()) {
      res.status(400).json({ error: 'Question is required.' });
      return;
    }
    const result = await runEmailAgentLoop({
      accountId: accountId || 'all',
      question: question.trim(),
      history: Array.isArray(history) ? history : undefined,
      maxSteps: typeof maxSteps === 'number' ? maxSteps : undefined,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Agent request failed' });
  }
});

// Streaming 40-step Local Email Agent (SSE live progress + Stop/Abort support)
app.post('/api/agent/run', async (req, res) => {
  const { accountId, question, history, maxSteps } = req.body || {};
  if (!question?.trim()) {
    res.status(400).json({ error: 'Question is required.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const abortController = new AbortController();
  let closed = false;
  res.on('close', () => {
    closed = true;
    abortController.abort();
  });

  const sendEvent = (event: string, data: unknown) => {
    if (closed || res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const result = await runEmailAgentLoop({
      accountId: accountId || 'all',
      question: question.trim(),
      history: Array.isArray(history) ? history : undefined,
      maxSteps: typeof maxSteps === 'number' ? maxSteps : undefined,
      signal: abortController.signal,
      onStep: (ev) => sendEvent('step', ev),
    });
    sendEvent('result', result);
  } catch (err) {
    sendEvent('error', { error: err instanceof Error ? err.message : 'Agent execution failed' });
  } finally {
    if (!res.writableEnded) res.end();
  }
});

// Human-in-the-Loop Batch Execution + Instant Undo
app.post('/api/agent/execute-batch', async (req, res) => {
  try {
    const { action, threadIds, labelName, snoozeHours, muteSenders } = req.body || {};
    const result = await executeBatchEmailProposal({
      action: action as BatchEmailActionType,
      threadIds: Array.isArray(threadIds) ? threadIds : [],
      labelName: labelName ?? null,
      snoozeHours: snoozeHours ?? null,
      muteSenders: Boolean(muteSenders),
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Batch execution failed' });
  }
});

app.post('/api/agent/undo-batch', (req, res) => {
  try {
    const undo = req.body?.undo as BatchUndoToken;
    const result = undoBatchEmailExecution(undo);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Undo failed' });
  }
});

// Contacts autocomplete (ranked by frequency + recency from real mailbox history)
app.get('/api/contacts', (req, res) => {
  const accountId = String(req.query.accountId || '');
  const q = String(req.query.q || '').trim().toLowerCase();

  const msgs = (
    !accountId || accountId === 'all'
      ? db.prepare('SELECT from_name, from_email, to_json, cc_json, sent_at FROM messages ORDER BY sent_at DESC LIMIT 400').all()
      : db
          .prepare('SELECT from_name, from_email, to_json, cc_json, sent_at FROM messages WHERE account_id = ? ORDER BY sent_at DESC LIMIT 400')
          .all(accountId)
  ) as Array<{ from_name: string; from_email: string; to_json: string; cc_json: string; sent_at: string }>;

  const map = new Map<string, { name: string; email: string; count: number; lastSeen: string }>();
  const bump = (name: string, email: string, sentAt: string) => {
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) return;
    const prev = map.get(cleanEmail);
    if (!prev) {
      map.set(cleanEmail, { name: (name || '').trim() || cleanEmail.split('@')[0], email: cleanEmail, count: 1, lastSeen: sentAt });
    } else {
      prev.count += 1;
      if (!prev.name && name) prev.name = name.trim();
      if (sentAt > prev.lastSeen) prev.lastSeen = sentAt;
    }
  };

  for (const m of msgs) {
    bump(m.from_name, m.from_email, m.sent_at);
    for (const r of safeJsonParse<Array<{ name?: string; email: string }>>(m.to_json, [])) {
      bump(r.name || '', r.email, m.sent_at);
    }
    for (const r of safeJsonParse<Array<{ name?: string; email: string }>>(m.cc_json, [])) {
      bump(r.name || '', r.email, m.sent_at);
    }
  }

  let list = Array.from(map.values());
  if (q) {
    list = list.filter((c) => c.email.includes(q) || c.name.toLowerCase().includes(q));
  }
  list.sort((a, b) => b.count - a.count || b.lastSeen.localeCompare(a.lastSeen));
  res.json({ contacts: list.slice(0, 12) });
});

// Lightweight People Drawer profile aggregation (0 new tables, 0 LLM calls)
app.get('/api/people/profile', (req, res) => {
  const rawEmail = String(req.query.email || '').trim().toLowerCase();
  const fallbackName = String(req.query.name || '').trim();
  if (!rawEmail || !rawEmail.includes('@')) {
    res.status(400).json({ error: 'Valid email is required' });
    return;
  }
  const domain = rawEmail.split('@')[1] || '';
  const likeEmail = `%${rawEmail}%`;

  // 1. Recent conversations involving this person (up to 5 shown + total count)
  const totalThreadsRow = db
    .prepare(
      `SELECT COUNT(*) AS c FROM threads
       WHERE LOWER(participants_json) LIKE ? AND is_trashed = 0 AND is_spam = 0`
    )
    .get(likeEmail) as { c: number } | undefined;

  const recentThreadRows = db
    .prepare(
      `SELECT * FROM threads
       WHERE LOWER(participants_json) LIKE ? AND is_trashed = 0 AND is_spam = 0
       ORDER BY last_message_at DESC
       LIMIT 5`
    )
    .all(likeEmail) as unknown as ThreadRow[];

  // 2. Message counts, display name, and first/last interaction timestamps
  const msgStats = db
    .prepare(
      `SELECT
         SUM(CASE WHEN LOWER(from_email) = ? AND is_from_me = 0 THEN 1 ELSE 0 END) AS received_count,
         SUM(CASE WHEN is_from_me = 1 AND (LOWER(to_json) LIKE ? OR LOWER(cc_json) LIKE ?) THEN 1 ELSE 0 END) AS sent_count,
         MIN(sent_at) AS first_seen,
         MAX(sent_at) AS last_seen
       FROM messages
       WHERE LOWER(from_email) = ? OR LOWER(to_json) LIKE ? OR LOWER(cc_json) LIKE ?`
    )
    .get(rawEmail, likeEmail, likeEmail, rawEmail, likeEmail, likeEmail) as
    | { received_count: number | null; sent_count: number | null; first_seen: string | null; last_seen: string | null }
    | undefined;

  const nameRow = db
    .prepare(
      `SELECT from_name FROM messages
       WHERE LOWER(from_email) = ? AND from_name IS NOT NULL AND TRIM(from_name) != ''
       ORDER BY sent_at DESC
       LIMIT 1`
    )
    .get(rawEmail) as { from_name?: string } | undefined;

  const displayName = (nameRow?.from_name || fallbackName || rawEmail.split('@')[0]).trim();

  // 3. Contact & related memories (strictly scoped to this email or domain)
  const allActiveMemories = listMemories();
  const memories = allActiveMemories.filter(
    (m) =>
      m.scopeKey === rawEmail ||
      (domain && m.scopeKey === domain) ||
      (m.category === 'fact' &&
        (m.content.toLowerCase().includes(rawEmail) ||
          (displayName.length >= 3 && m.content.toLowerCase().includes(displayName.toLowerCase()))))
  );

  // 4. Open follow-ups / commitments with this person
  const openCommitments = db
    .prepare(
      `SELECT c.*, t.subject AS thread_subject
       FROM commitments c
       LEFT JOIN threads t ON t.id = c.thread_id
       WHERE c.status = 'open'
         AND (
           LOWER(c.counterparty_email) = ?
           OR c.thread_id IN (
             SELECT id FROM threads
             WHERE LOWER(participants_json) LIKE ? AND is_trashed = 0 AND is_spam = 0
           )
         )
       ORDER BY CASE WHEN c.due_date IS NULL THEN 1 ELSE 0 END, c.due_date ASC, c.promised_at DESC
       LIMIT 8`
    )
    .all(rawEmail, likeEmail) as unknown as Array<CommitmentRow & { thread_subject?: string }>;

  // 5. Recent non-inline attachments exchanged with this person
  const attachmentRows = db
    .prepare(
      `SELECT a.id, a.thread_id, a.message_id, a.filename, a.content_type, a.size, a.ai_summary, a.created_at,
              t.subject AS thread_subject
       FROM attachments a
       JOIN threads t ON t.id = a.thread_id
       WHERE a.is_inline = 0
         AND t.is_trashed = 0
         AND t.is_spam = 0
         AND LOWER(t.participants_json) LIKE ?
       ORDER BY a.created_at DESC
       LIMIT 8`
    )
    .all(likeEmail) as Array<{
    id: string;
    thread_id: string;
    message_id: string;
    filename: string;
    content_type: string;
    size: number;
    ai_summary: string | null;
    created_at: string;
    thread_subject: string;
  }>;

  // 6. VIP / Mute sender preference & deterministic communication habit
  const prefRow = db
    .prepare(
      `SELECT * FROM sender_preferences
       WHERE email_or_domain = ? OR email_or_domain = ?
       ORDER BY CASE WHEN match_type = 'email' THEN 0 ELSE 1 END
       LIMIT 1`
    )
    .get(rawEmail, domain) as unknown as SenderPreferenceRow | undefined;

  const behaviorHint = getContactBehaviorHint(rawEmail);

  res.json({
    person: {
      email: rawEmail,
      name: displayName,
      domain,
      stats: {
        totalThreads: Number(totalThreadsRow?.c || 0),
        receivedCount: Number(msgStats?.received_count || 0),
        sentCount: Number(msgStats?.sent_count || 0),
        firstSeenAt: msgStats?.first_seen || null,
        lastSeenAt: msgStats?.last_seen || null,
      },
      behaviorHint,
      preference: prefRow ? serializeSenderPreference(prefRow) : null,
      memories,
      commitments: openCommitments.map((c) => serializeCommitment(c, c.thread_subject || '')),
      attachments: attachmentRows.map((a) => ({
        id: a.id,
        threadId: a.thread_id,
        threadSubject: a.thread_subject,
        filename: a.filename,
        contentType: a.content_type,
        size: a.size,
        aiSummary: a.ai_summary,
        createdAt: a.created_at,
        downloadUrl: `/api/attachments/${a.id}/content`,
      })),
      recentThreads: recentThreadRows.map((t) => ({
        id: t.id,
        accountId: t.account_id,
        subject: t.subject,
        snippet: t.ai_summary || t.snippet,
        lastMessageAt: t.last_message_at,
        messageCount: t.message_count,
        isUnread: Boolean(t.is_unread),
        isArchived: Boolean(t.is_archived),
        aiCategory: t.ai_category,
      })),
    },
  });
});

// Deterministic Sender Preferences (VIP / Always-Category / Mute)
app.get('/api/sender-preferences', (_req, res) => {
  const rows = db
    .prepare('SELECT * FROM sender_preferences ORDER BY is_vip DESC, updated_at DESC')
    .all() as unknown as SenderPreferenceRow[];
  res.json({ preferences: rows.map(serializeSenderPreference) });
});

app.post('/api/sender-preferences', (req, res) => {
  const { emailOrDomain, matchType, forcedCategory, isVip, isMuted, applyExisting } = req.body || {};
  if (!emailOrDomain?.trim()) {
    res.status(400).json({ error: 'emailOrDomain is required.' });
    return;
  }
  const cleanKey = emailOrDomain.trim().toLowerCase().replace(/^@/, '');
  const resolvedMatchType = matchType === 'domain' || !cleanKey.includes('@') ? 'domain' : 'email';
  const id = `sp-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO sender_preferences (id, email_or_domain, match_type, forced_category, is_vip, is_muted, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(email_or_domain) DO UPDATE SET
      match_type = excluded.match_type,
      forced_category = excluded.forced_category,
      is_vip = excluded.is_vip,
      is_muted = excluded.is_muted,
      updated_at = excluded.updated_at
  `).run(
    id,
    cleanKey,
    resolvedMatchType,
    forcedCategory || null,
    isVip ? 1 : 0,
    isMuted ? 1 : 0,
    now
  );

  // Immediately apply guardrail to matching existing threads
  if (applyExisting !== false) {
    const likePattern = resolvedMatchType === 'domain' ? `%@${cleanKey}%` : `%${cleanKey}%`;
    const matchingThreads = db
      .prepare('SELECT id FROM threads WHERE participants_json LIKE ? AND is_trashed = 0')
      .all(likePattern) as Array<{ id: string }>;
    for (const t of matchingThreads) {
      if (isVip) {
        db.prepare("UPDATE threads SET ai_category = 'priority', ai_urgency = 'high', is_starred = 1, ai_triaged = 1 WHERE id = ?").run(t.id);
      } else if (forcedCategory === 'spam') {
        db.prepare('UPDATE threads SET is_spam = 1 WHERE id = ?').run(t.id);
      } else if (forcedCategory && ['priority', 'waiting', 'fyi', 'digest'].includes(forcedCategory)) {
        db.prepare('UPDATE threads SET ai_category = ?, ai_triaged = 1 WHERE id = ?').run(forcedCategory, t.id);
      }
      if (isMuted) {
        db.prepare('UPDATE threads SET is_archived = 1 WHERE id = ?').run(t.id);
      }
    }
    db.prepare('DELETE FROM briefings').run();
  }

  const saved = db
    .prepare('SELECT * FROM sender_preferences WHERE email_or_domain = ?')
    .get(cleanKey) as unknown as SenderPreferenceRow;
  res.status(201).json({ preference: serializeSenderPreference(saved) });
});

app.delete('/api/sender-preferences/:id', (req, res) => {
  db.prepare('DELETE FROM sender_preferences WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// Slash Snippets
app.get('/api/snippets', (_req, res) => {
  const rows = db.prepare('SELECT * FROM snippets ORDER BY shortcut ASC').all() as unknown as SnippetRow[];
  res.json({ snippets: rows.map(serializeSnippet) });
});

app.post('/api/snippets', (req, res) => {
  const { shortcut, title, content } = req.body || {};
  if (!shortcut?.trim() || !content?.trim()) {
    res.status(400).json({ error: 'Shortcut and content are required.' });
    return;
  }
  const cleanShortcut = shortcut.trim().toLowerCase().replace(/^\/+/, '').replace(/[^a-z0-9_-]/g, '');
  if (!cleanShortcut) {
    res.status(400).json({ error: 'Shortcut must contain letters or numbers.' });
    return;
  }
  const id = `snip-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO snippets (id, shortcut, title, content, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(shortcut) DO UPDATE SET title = excluded.title, content = excluded.content
  `).run(id, cleanShortcut, (title || cleanShortcut).trim(), content.trim(), now);
  const saved = db.prepare('SELECT * FROM snippets WHERE shortcut = ?').get(cleanShortcut) as unknown as SnippetRow;
  res.status(201).json({ snippet: serializeSnippet(saved) });
});

app.delete('/api/snippets/:id', (req, res) => {
  db.prepare('DELETE FROM snippets WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// Natural-language AI Rules
app.get('/api/rules', (_req, res) => {
  const rows = db.prepare('SELECT * FROM rules ORDER BY is_preset DESC, created_at ASC').all() as unknown as RuleRow[];
  res.json({ rules: rows.map(serializeRule) });
});

const VALID_RULE_ACTIONS = new Set(['categorize', 'archive', 'star', 'highlight', 'extract', 'notify', 'label']);

app.post('/api/rules', (req, res) => {
  const { name, instruction, actionType, targetCategory, notifyChannelId, targetLabelId } = req.body || {};
  if (!name?.trim() || !instruction?.trim()) {
    res.status(400).json({ error: 'Rule name and instruction are required.' });
    return;
  }
  const normalizedAction = String(actionType || 'categorize').trim();
  if (!VALID_RULE_ACTIONS.has(normalizedAction)) {
    res.status(400).json({ error: `Unsupported rule action: ${normalizedAction}` });
    return;
  }
  let resolvedLabelId: string | null = null;
  if (normalizedAction === 'label') {
    const candidateLabelId = typeof targetLabelId === 'string' ? targetLabelId.trim() : '';
    if (!candidateLabelId) {
      res.status(400).json({ error: 'Select an existing label for an Apply label rule.' });
      return;
    }
    const existingLabel = db.prepare('SELECT id FROM labels WHERE id = ?').get(candidateLabelId);
    if (!existingLabel) {
      res.status(400).json({ error: 'Selected label does not exist.' });
      return;
    }
    resolvedLabelId = candidateLabelId;
  }
  const id = `rule-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO rules (id, name, instruction, action_type, target_category, notify_channel_id, target_label_id, enabled, is_preset, matched_count, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 0, ?)
  `).run(
    id,
    name.trim(),
    instruction.trim(),
    normalizedAction,
    normalizedAction === 'categorize' ? targetCategory || null : null,
    normalizedAction === 'notify' ? notifyChannelId || null : null,
    resolvedLabelId,
    now
  );
  const row = db.prepare('SELECT * FROM rules WHERE id = ?').get(id) as unknown as RuleRow;
  res.status(201).json({ rule: serializeRule(row) });
});

app.patch('/api/rules/:id', (req, res) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM rules WHERE id = ?').get(id) as unknown as RuleRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Rule not found' });
    return;
  }
  const { name, instruction, actionType, targetCategory, notifyChannelId, targetLabelId, enabled } = req.body || {};
  const nextActionType = actionType !== undefined ? String(actionType).trim() : existing.action_type;
  if (!VALID_RULE_ACTIONS.has(nextActionType)) {
    res.status(400).json({ error: `Unsupported rule action: ${nextActionType}` });
    return;
  }

  let shouldUpdateLabel = false;
  let nextTargetLabelId: string | null = existing.target_label_id || null;
  if (nextActionType === 'label') {
    if (actionType !== undefined || targetLabelId !== undefined) {
      const candidateLabelId =
        targetLabelId !== undefined
          ? typeof targetLabelId === 'string'
            ? targetLabelId.trim()
            : ''
          : existing.target_label_id || '';
      if (!candidateLabelId) {
        res.status(400).json({ error: 'Select an existing label for an Apply label rule.' });
        return;
      }
      const existingLabel = db.prepare('SELECT id FROM labels WHERE id = ?').get(candidateLabelId);
      if (!existingLabel) {
        res.status(400).json({ error: 'Selected label does not exist.' });
        return;
      }
      shouldUpdateLabel = true;
      nextTargetLabelId = candidateLabelId;
    }
  } else if (actionType !== undefined || targetLabelId !== undefined) {
    shouldUpdateLabel = true;
    nextTargetLabelId = null;
  }

  db.prepare(`
    UPDATE rules
    SET name = COALESCE(?, name),
        instruction = COALESCE(?, instruction),
        action_type = COALESCE(?, action_type),
        target_category = COALESCE(?, target_category),
        notify_channel_id = CASE WHEN ? THEN ? ELSE notify_channel_id END,
        target_label_id = CASE WHEN ? THEN ? ELSE target_label_id END,
        enabled = COALESCE(?, enabled)
    WHERE id = ?
  `).run(
    name !== undefined ? String(name).trim() : null,
    instruction !== undefined ? String(instruction).trim() : null,
    actionType !== undefined ? nextActionType : null,
    targetCategory !== undefined ? targetCategory : null,
    notifyChannelId !== undefined ? 1 : 0,
    notifyChannelId || null,
    shouldUpdateLabel ? 1 : 0,
    nextTargetLabelId,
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
    summaryLanguage,
    undoSendSeconds,
    autoSyncIntervalSec,
    desktopNotificationsEnabled,
    internalDomains,
    autoAnalyzeAttachments,
    autoCollectExpenses,
    autoMemoryEnabled,
    theme,
  } = req.body || {};

  const internalDomainsStr =
    internalDomains !== undefined
      ? Array.isArray(internalDomains)
        ? internalDomains
            .map((d: unknown) => String(d).trim().toLowerCase().replace(/^@/, ''))
            .filter(Boolean)
            .join(',')
        : String(internalDomains)
            .split(/[,\s]+/)
            .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
            .filter(Boolean)
            .join(',')
      : null;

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
        summary_language = COALESCE(?, summary_language),
        undo_send_seconds = COALESCE(?, undo_send_seconds),
        auto_sync_interval_sec = COALESCE(?, auto_sync_interval_sec),
        desktop_notifications_enabled = COALESCE(?, desktop_notifications_enabled),
        internal_domains = COALESCE(?, internal_domains),
        auto_analyze_attachments = COALESCE(?, auto_analyze_attachments),
        auto_collect_expenses = COALESCE(?, auto_collect_expenses),
        auto_memory_enabled = COALESCE(?, auto_memory_enabled),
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
    summaryLanguage !== undefined ? String(summaryLanguage) : null,
    undoSendSeconds !== undefined ? Number(undoSendSeconds) : null,
    autoSyncIntervalSec !== undefined ? Number(autoSyncIntervalSec) : null,
    desktopNotificationsEnabled !== undefined ? (desktopNotificationsEnabled ? 1 : 0) : null,
    internalDomainsStr,
    autoAnalyzeAttachments !== undefined ? (autoAnalyzeAttachments ? 1 : 0) : null,
    autoCollectExpenses !== undefined ? (autoCollectExpenses ? 1 : 0) : null,
    autoMemoryEnabled !== undefined ? (autoMemoryEnabled ? 1 : 0) : null,
    theme !== undefined ? String(theme) : null
  );

  if (displayName !== undefined) {
    db.prepare('DELETE FROM briefings').run();
  }

  const row = db.prepare('SELECT * FROM profile WHERE id = ?').get('default') as unknown as ProfileRow;
  res.json({ profile: serializeProfile(row) });
});

// =========================================================================
// Lightweight Personal Email Memory API (auto-learned + explicit + tombstone)
// =========================================================================
app.get('/api/memories', (req, res) => {
  const catRaw = String(req.query.category || '').trim().toLowerCase();
  const category: MemoryCategory | undefined =
    catRaw === 'contact' || catRaw === 'preference' || catRaw === 'fact' ? catRaw : undefined;
  const q = String(req.query.q || '').trim() || undefined;
  res.json({ memories: listMemories({ category, q }) });
});

app.post('/api/memories', (req, res) => {
  const { category, scopeKey, content } = req.body || {};
  if (!String(content || '').trim()) {
    res.status(400).json({ error: 'Memory content is required' });
    return;
  }
  const cat: MemoryCategory =
    category === 'contact' || category === 'preference' || category === 'fact' ? category : 'fact';
  const saved = saveMemoryItem({
    category: cat,
    scopeKey: String(scopeKey || ''),
    content: String(content),
    source: 'explicit',
  });
  if (!saved) {
    res.status(400).json({ error: 'Could not save memory' });
    return;
  }
  res.status(201).json({ memory: saved });
});

app.patch('/api/memories/:id', (req, res) => {
  const { category, scopeKey, content } = req.body || {};
  const cat: MemoryCategory | undefined =
    category === 'contact' || category === 'preference' || category === 'fact' ? category : undefined;
  const updated = updateMemoryItem(req.params.id, {
    category: cat,
    scopeKey: scopeKey !== undefined ? String(scopeKey) : undefined,
    content: content !== undefined ? String(content) : undefined,
  });
  if (!updated) {
    res.status(404).json({ error: 'Memory not found' });
    return;
  }
  res.json({ memory: updated });
});

app.delete('/api/memories/:id', (req, res) => {
  const ok = deleteMemoryItem(req.params.id);
  res.json({ ok });
});

// =========================================================================
// Custom Labels / Project Folders
// =========================================================================
app.get('/api/labels', (req, res) => {
  const accountId = String(req.query.accountId || 'all');
  const rows = db.prepare('SELECT * FROM labels ORDER BY name ASC').all() as unknown as LabelRow[];
  const labels = rows.map((l) => {
    const countRow = (
      accountId && accountId !== 'all'
        ? db
            .prepare(
              `SELECT COUNT(*) as c FROM thread_labels tl
               JOIN threads t ON t.id = tl.thread_id
               WHERE tl.label_id = ? AND t.account_id = ? AND t.is_trashed = 0 AND t.is_spam = 0`
            )
            .get(l.id, accountId)
        : db
            .prepare(
              `SELECT COUNT(*) as c FROM thread_labels tl
               JOIN threads t ON t.id = tl.thread_id
               WHERE tl.label_id = ? AND t.is_trashed = 0 AND t.is_spam = 0`
            )
            .get(l.id)
    ) as { c: number };
    return serializeLabel(l, countRow?.c || 0);
  });
  res.json({ labels });
});

app.post('/api/labels', (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 40);
  const color = String(req.body?.color || '#0088FF').trim();
  if (!name) {
    res.status(400).json({ error: 'Label name is required' });
    return;
  }
  const existing = db.prepare('SELECT * FROM labels WHERE lower(name) = lower(?)').get(name) as unknown as LabelRow | undefined;
  if (existing) {
    res.json({ label: serializeLabel(existing, 0) });
    return;
  }
  const id = `lbl-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  db.prepare('INSERT INTO labels (id, name, color, created_at) VALUES (?, ?, ?, ?)').run(id, name, color, now);
  const row = db.prepare('SELECT * FROM labels WHERE id = ?').get(id) as unknown as LabelRow;
  res.status(201).json({ label: serializeLabel(row, 0) });
});

app.delete('/api/labels/:id', (req, res) => {
  db.prepare('DELETE FROM labels WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.post('/api/threads/:id/labels', (req, res) => {
  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(req.params.id) as unknown as ThreadRow | undefined;
  if (!thread) {
    res.status(404).json({ error: 'Thread not found' });
    return;
  }
  const { labelId, attach } = req.body || {};
  if (!labelId) {
    res.status(400).json({ error: 'labelId is required' });
    return;
  }
  if (attach === false) {
    db.prepare('DELETE FROM thread_labels WHERE thread_id = ? AND label_id = ?').run(thread.id, labelId);
  } else {
    db.prepare(
      'INSERT OR IGNORE INTO thread_labels (thread_id, label_id, created_at) VALUES (?, ?, ?)'
    ).run(thread.id, labelId, new Date().toISOString());
  }
  const updated = db.prepare('SELECT * FROM threads WHERE id = ?').get(thread.id) as unknown as ThreadRow;
  res.json({ thread: serializeThread(updated) });
});

// =========================================================================
// Real Calendar Integration (Google / Outlook / iCal .ics Feed) & Availability
// =========================================================================
app.get('/api/calendar/sources', (_req, res) => {
  res.json({ sources: listCalendarSources() });
});

app.post('/api/calendar/sources', async (req, res) => {
  const { name, provider, accountId, icsUrl } = req.body || {};
  const prov = String(provider || 'ics').toLowerCase();
  if (!['google', 'outlook', 'ics', 'local'].includes(prov)) {
    res.status(400).json({ error: 'Unsupported calendar provider' });
    return;
  }
  const normalizedUrl = icsUrl ? normalizeIcsFeedUrl(String(icsUrl)) : null;
  if (prov === 'ics' && (!normalizedUrl || !/^https?:\/\//i.test(normalizedUrl))) {
    res.status(400).json({ error: 'A valid http(s):// or webcal:// .ics feed URL is required' });
    return;
  }

  // Avoid duplicate calendar rows for the same OAuth account
  if ((prov === 'google' || prov === 'outlook') && accountId) {
    const dup = db
      .prepare('SELECT id FROM calendar_sources WHERE account_id = ? AND provider = ? LIMIT 1')
      .get(accountId, prov) as { id: string } | undefined;
    if (dup) {
      let syncedCount = 0;
      let syncError: string | null = null;
      try {
        const r = await syncCalendarSource(dup.id);
        syncedCount = r.syncedCount;
      } catch (err) {
        syncError = err instanceof Error ? err.message : 'Initial calendar sync failed';
      }
      res.status(200).json({ source: listCalendarSources().find((s) => s.id === dup.id), syncedCount, syncError });
      return;
    }
  }

  const id = `cal-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO calendar_sources (id, name, provider, account_id, ics_url, is_enabled, created_at)
     VALUES (?, ?, ?, ?, ?, 1, ?)`
  ).run(
    id,
    String(name || (prov === 'google' ? 'Google Calendar' : prov === 'outlook' ? 'Outlook Calendar' : 'iCal Feed')).trim(),
    prov,
    accountId || null,
    normalizedUrl,
    now
  );

  let syncedCount = 0;
  let syncError: string | null = null;
  try {
    const syncRes = await syncCalendarSource(id);
    syncedCount = syncRes.syncedCount;
  } catch (err) {
    syncError = err instanceof Error ? err.message : 'Initial calendar sync failed';
  }

  const row = db.prepare('SELECT * FROM calendar_sources WHERE id = ?').get(id) as unknown as CalendarSourceRow;
  res.status(201).json({ source: serializeCalendarSource(row), syncedCount, syncError });
});

app.delete('/api/calendar/sources/:id', (req, res) => {
  if (req.params.id === 'cal-local-default') {
    res.status(400).json({ error: 'Default local calendar cannot be removed' });
    return;
  }
  const existing = db.prepare('SELECT ics_url FROM calendar_sources WHERE id = ?').get(req.params.id) as
    | { ics_url?: string | null }
    | undefined;
  db.prepare('DELETE FROM calendar_sources WHERE id = ?').run(req.params.id);
  if (
    existing?.ics_url === TIINY_OUTLOOK_CLOUD_CALENDAR_MARKER &&
    config.outlookCloud.userIdManagedByApp &&
    isOutlookCloudConfigured()
  ) {
    void disconnectOutlookCloud('calendar').catch((err) =>
      console.warn('[Outlook Cloud calendar disconnect warning]', err instanceof Error ? err.message : err)
    );
  }
  res.json({ ok: true });
});

app.post('/api/calendar/sync', async (req, res) => {
  const targetId = req.body?.sourceId ? String(req.body.sourceId) : null;
  const sources = targetId
    ? (db.prepare('SELECT * FROM calendar_sources WHERE id = ?').all(targetId) as unknown as CalendarSourceRow[])
    : (db.prepare("SELECT * FROM calendar_sources WHERE is_enabled = 1 AND provider != 'local'").all() as unknown as CalendarSourceRow[]);

  let totalSynced = 0;
  const errors: string[] = [];
  for (const s of sources) {
    try {
      const r = await syncCalendarSource(s.id);
      totalSynced += r.syncedCount;
    } catch (err) {
      errors.push(`${s.name}: ${err instanceof Error ? err.message : 'sync failed'}`);
    }
  }
  res.json({ ok: errors.length === 0, syncedCount: totalSynced, errors, sources: listCalendarSources() });
});

app.get('/api/calendar/availability', (req, res) => {
  const days = Number(req.query.days || 5);
  const duration = Number(req.query.duration || 30);
  const result = computeFreeSlots({ daysAhead: days, durationMin: duration });
  res.json(result);
});

app.post('/api/calendar/events', (req, res) => {
  const { summary, startIso, endIso, location, meetingUrl } = req.body || {};
  if (!summary || !startIso || !endIso) {
    res.status(400).json({ error: 'summary, startIso, and endIso are required' });
    return;
  }
  const event = addLocalCalendarEvent({
    summary: String(summary),
    startIso: String(startIso),
    endIso: String(endIso),
    location: location ? String(location) : undefined,
    meetingUrl: meetingUrl ? String(meetingUrl) : undefined,
  });
  res.status(201).json({ event });
});

app.post('/api/calendar/instant-event', async (req, res) => {
  try {
    const { threadId, accountId, title, startIso, endIso, location, description, attendees } = req.body || {};
    if (!accountId || !title || !startIso || !endIso) {
      res.status(400).json({ error: 'accountId, title, startIso, and endIso are required' });
      return;
    }
    const result = await createInstantCalendarEvent({
      threadId: threadId ? String(threadId) : null,
      accountId: String(accountId),
      title: String(title),
      startIso: String(startIso),
      endIso: String(endIso),
      location: location ? String(location) : null,
      description: description ? String(description) : null,
      attendees: Array.isArray(attendees) ? attendees : [],
    });
    res.status(201).json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create calendar event' });
  }
});

app.post('/api/threads/:id/dismiss-suggested-event', (req, res) => {
  db.prepare('UPDATE threads SET ai_suggested_event_json = NULL WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.post('/api/calendar/create-invite', (req, res) => {
  const { accountId, summary, startIso, endIso, location, description, attendees } = req.body || {};
  if (!accountId || !summary || !startIso || !endIso) {
    res.status(400).json({ error: 'accountId, summary, startIso, and endIso are required' });
    return;
  }
  const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId) as unknown as AccountRow | undefined;
  if (!account) {
    res.status(404).json({ error: 'Account not found' });
    return;
  }

  const icsContent = buildIcsMeetingRequest({
    summary: String(summary),
    startIso: String(startIso),
    endIso: String(endIso),
    organizerEmail: account.email,
    organizerName: account.name || account.email,
    attendees: Array.isArray(attendees) ? attendees : [],
    location: location ? String(location) : undefined,
    description: description ? String(description) : undefined,
  });

  const savedAtt = saveAttachmentBuffer({
    accountId: account.id,
    filename: 'invite.ics',
    contentType: 'text/calendar; charset=utf-8; method=REQUEST',
    content: Buffer.from(icsContent, 'utf8'),
    isInline: false,
  });

  const event = addLocalCalendarEvent({
    summary: String(summary),
    startIso: String(startIso),
    endIso: String(endIso),
    location: location ? String(location) : undefined,
  });

  res.status(201).json({ attachment: serializeAttachment(savedAtt), event });
});

// =========================================================================
// Commitment & Follow-up Radar (Promises I made / Waiting on them)
// =========================================================================
app.get('/api/commitments', (req, res) => {
  const accountId = String(req.query.accountId || 'all');
  const threadId = req.query.threadId ? String(req.query.threadId) : null;
  const nowIso = new Date().toISOString();

  const clauses = ["c.status = 'open'", 't.is_trashed = 0', 't.is_spam = 0', '(c.snoozed_until IS NULL OR c.snoozed_until <= ?)'];
  const params: Array<string | number> = [nowIso];

  if (accountId && accountId !== 'all') {
    clauses.push('c.account_id = ?');
    params.push(accountId);
  }
  if (threadId) {
    clauses.push('c.thread_id = ?');
    params.push(threadId);
  }

  const rows = db
    .prepare(
      `SELECT c.*, t.subject AS thread_subject
       FROM commitments c
       JOIN threads t ON t.id = c.thread_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY
         CASE WHEN c.due_date IS NOT NULL THEN 0 ELSE 1 END ASC,
         c.due_date ASC,
         c.promised_at ASC
       LIMIT 40`
    )
    .all(...params) as unknown as Array<CommitmentRow & { thread_subject: string }>;

  const serialized = rows.map((r) => serializeCommitment(r, r.thread_subject || ''));
  const sortPriority = (a: (typeof serialized)[number], b: (typeof serialized)[number]) => {
    if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
    if (a.daysOverdue !== b.daysOverdue) return b.daysOverdue - a.daysOverdue;
    if (a.isDueToday !== b.isDueToday) return a.isDueToday ? -1 : 1;
    return b.waitingDays - a.waitingDays;
  };

  const madeByMe = serialized.filter((c) => c.direction === 'made_by_me').sort(sortPriority);
  const waitingOnThem = serialized.filter((c) => c.direction === 'waiting_on_them').sort(sortPriority);
  const overdueCount = serialized.filter((c) => c.isOverdue).length;

  res.json({
    madeByMe,
    waitingOnThem,
    overdueCount,
    totalOpen: serialized.length,
  });
});

app.patch('/api/commitments/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM commitments WHERE id = ?').get(req.params.id) as unknown as
    | CommitmentRow
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Commitment not found' });
    return;
  }
  const { status, snoozedUntil } = req.body || {};
  const nextStatus =
    status && ['open', 'done', 'dismissed'].includes(String(status)) ? String(status) : existing.status;
  const nextSnooze = snoozedUntil !== undefined ? (snoozedUntil ? String(snoozedUntil) : null) : existing.snoozed_until;
  const now = new Date().toISOString();

  db.prepare('UPDATE commitments SET status = ?, snoozed_until = ?, updated_at = ? WHERE id = ?').run(
    nextStatus,
    nextSnooze,
    now,
    existing.id
  );
  const updated = db.prepare('SELECT * FROM commitments WHERE id = ?').get(existing.id) as unknown as CommitmentRow;
  const thread = db.prepare('SELECT subject FROM threads WHERE id = ?').get(updated.thread_id) as
    | { subject: string }
    | undefined;
  res.json({ commitment: serializeCommitment(updated, thread?.subject || '') });
});

app.post('/api/commitments/:id/nudge', async (req, res) => {
  try {
    const style = req.body?.style === 'direct' ? 'direct' : 'gentle';
    const result = await generateCommitmentFollowUpDraft(req.params.id, style);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Could not generate follow-up draft' });
  }
});

app.post('/api/commitments/scan', async (req, res) => {
  try {
    const accountId = String(req.body?.accountId || 'all');
    const rescan = Boolean(req.body?.rescan);
    const result = await scanAccountCommitments(accountId, { priority: 0, limit: 12, rescan });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Commitment scan failed' });
  }
});

// =========================================================================
// Expenses / Invoices Auto-Aggregation & CSV/ZIP Export
// =========================================================================
app.get('/api/expenses', (req, res) => {
  const accountId = String(req.query.accountId || 'all');
  const month = req.query.month ? String(req.query.month) : undefined;
  const expenses = listExpenses(accountId, month);
  res.json({ expenses });
});

app.post('/api/expenses/scan', async (req, res) => {
  try {
    const accountId = String(req.body?.accountId || 'all');
    const useAi = Boolean(req.body?.useAi);
    const result = await scanAccountExpenses(accountId, { useAi });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Expense scan failed' });
  }
});

app.post('/api/expenses/prepare-finance-pack', (req, res) => {
  try {
    const accountId = String(req.body?.accountId || 'all');
    const expenseIds = Array.isArray(req.body?.expenseIds) ? req.body.expenseIds.map(String) : undefined;
    const month = req.body?.month ? String(req.body.month) : undefined;
    const prof = db.prepare('SELECT display_name FROM profile WHERE id = ?').get('default') as
      | { display_name?: string }
      | undefined;
    const pack = prepareFinanceReimbursementPack({
      accountId,
      expenseIds,
      month,
      senderName: prof?.display_name || 'Jeremy',
    });
    res.status(201).json(pack);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not prepare reimbursement pack' });
  }
});

app.post('/api/expenses/mark-submitted', (req, res) => {
  const ids = Array.isArray(req.body?.expenseIds) ? req.body.expenseIds.map(String) : [];
  if (ids.length > 0) {
    const stmt = db.prepare("UPDATE expenses SET status = 'submitted' WHERE id = ?");
    for (const id of ids) stmt.run(id);
  }
  res.json({ ok: true, count: ids.length });
});

app.patch('/api/expenses/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM expenses WHERE id = ?').get(req.params.id) as unknown as ExpenseRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Expense not found' });
    return;
  }
  const { merchant, category, amount, currency, expenseDate, invoiceNumber, status } = req.body || {};
  db.prepare(`
    UPDATE expenses
    SET merchant = COALESCE(?, merchant),
        category = COALESCE(?, category),
        amount = COALESCE(?, amount),
        currency = COALESCE(?, currency),
        expense_date = COALESCE(?, expense_date),
        invoice_number = COALESCE(?, invoice_number),
        status = COALESCE(?, status)
    WHERE id = ?
  `).run(
    merchant !== undefined ? String(merchant) : null,
    category !== undefined ? String(category) : null,
    amount !== undefined ? Number(amount) : null,
    currency !== undefined ? String(currency) : null,
    expenseDate !== undefined ? String(expenseDate) : null,
    invoiceNumber !== undefined ? String(invoiceNumber) : null,
    status !== undefined ? String(status) : null,
    existing.id
  );
  const updated = db.prepare('SELECT * FROM expenses WHERE id = ?').get(existing.id) as unknown as ExpenseRow;
  res.json({ expense: serializeExpense(updated) });
});

app.delete('/api/expenses/:id', (req, res) => {
  db.prepare('DELETE FROM expenses WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.get('/api/expenses/export.csv', (req, res) => {
  const accountId = String(req.query.accountId || 'all');
  const month = req.query.month ? String(req.query.month) : undefined;
  const rawFmt = String(req.query.format || 'standard').toLowerCase();
  const format: 'standard' | 'quickbooks' | 'xero' =
    rawFmt === 'quickbooks' || rawFmt === 'xero' ? rawFmt : 'standard';
  const expenses = listExpenses(accountId, month);
  const csv = buildExpensesCsv(expenses, format);
  const tag = month || 'all';
  const suffix = format === 'standard' ? '' : `-${format}`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="daily-expenses-${tag}${suffix}.csv"`);
  res.send(csv);
});

app.get('/api/expenses/export.zip', (req, res) => {
  const accountId = String(req.query.accountId || 'all');
  const month = req.query.month ? String(req.query.month) : undefined;
  const expenses = listExpenses(accountId, month);
  const tag = month || 'all';
  const zipBuf = buildExpensesZip(expenses, tag);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="daily-reimbursement-${tag}.zip"`);
  res.setHeader('Content-Length', String(zipBuf.length));
  res.send(zipBuf);
});

// =========================================================================
// Live Demo Simulation API (Inject simulated client emails or seed Demo 1)
// =========================================================================
app.post('/api/demo/inject', async (req, res) => {
  const {
    accountId,
    fromName,
    fromEmail,
    subject,
    bodyText,
    bodyHtml,
    to,
    cc,
    listUnsubscribe,
    icsContent,
    attachments,
    autoTriage,
  } = req.body || {};

  if (!accountId || !fromEmail || !subject) {
    res.status(400).json({ error: 'accountId, fromEmail, and subject are required' });
    return;
  }

  const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId) as unknown as AccountRow | undefined;
  if (!acc) {
    res.status(404).json({ error: 'Target account not found' });
    return;
  }

  const now = new Date().toISOString();
  const threadId = `thr-sim-${crypto.randomUUID().slice(0, 10)}`;
  const msgId = `msg-sim-${crypto.randomUUID().slice(0, 10)}`;
  const cleanFromName = String(fromName || fromEmail.split('@')[0]);
  const cleanFromEmail = String(fromEmail).trim().toLowerCase();
  const cleanText = String(bodyText || '');
  const snippet = cleanText.replace(/\s+/g, ' ').trim().slice(0, 220);
  const toList = Array.isArray(to) && to.length > 0 ? to : [{ name: acc.name || 'Jeremy', email: acc.email }];
  const ccList = Array.isArray(cc) ? cc : [];
  const participants = [
    { name: cleanFromName, email: cleanFromEmail },
    ...toList,
    ...ccList,
  ];

  db.prepare(`
    INSERT INTO threads (
      id, account_id, subject, participants_json, snippet, last_message_at,
      message_count, is_unread, is_starred, is_archived, is_sent_only, ai_triaged
    ) VALUES (?, ?, ?, ?, ?, ?, 1, 1, 0, 0, 0, 0)
  `).run(threadId, acc.id, String(subject), JSON.stringify(participants), snippet, now);

  let parsedInvite = icsContent ? parseIcsContent(String(icsContent)) : null;
  const savedAttachments: ReturnType<typeof serializeAttachment>[] = [];

  if (Array.isArray(attachments)) {
    for (const att of attachments) {
      if (!att?.filename || !att?.contentBase64) continue;
      const b64 = String(att.contentBase64).replace(/^data:[^;]+;base64,/, '');
      const buf = Buffer.from(b64, 'base64');
      if (buf.length === 0) continue;
      const ctype = String(att.contentType || 'application/octet-stream');
      if (!parsedInvite && (ctype.includes('calendar') || String(att.filename).toLowerCase().endsWith('.ics'))) {
        parsedInvite = parseIcsContent(buf.toString('utf8'));
      }
      const saved = saveAttachmentBuffer({
        accountId: acc.id,
        messageId: msgId,
        threadId,
        filename: String(att.filename),
        contentType: ctype,
        content: buf,
        isInline: false,
      });
      savedAttachments.push(serializeAttachment(saved));
    }
  }

  db.prepare(`
    INSERT INTO messages (
      id, thread_id, account_id, message_id_header, from_name, from_email,
      to_json, cc_json, subject, body_text, body_html, list_unsubscribe,
      calendar_invite_json, sent_at, is_from_me, attachments_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    msgId,
    threadId,
    acc.id,
    `<${msgId}@simulated.local>`,
    cleanFromName,
    cleanFromEmail,
    JSON.stringify(toList),
    JSON.stringify(ccList),
    String(subject),
    cleanText,
    bodyHtml ? String(bodyHtml) : null,
    listUnsubscribe ? String(listUnsubscribe) : null,
    parsedInvite ? JSON.stringify(parsedInvite) : null,
    now,
    JSON.stringify(savedAttachments.map((a) => ({ filename: a.filename, contentType: a.contentType, size: a.size })))
  );

  indexMessageFts({
    id: msgId,
    thread_id: threadId,
    account_id: acc.id,
    subject: String(subject),
    from_name: cleanFromName,
    from_email: cleanFromEmail,
    body_text: cleanText,
  });

  db.prepare('DELETE FROM briefings WHERE account_id = ?').run(acc.id);

  if (autoTriage) {
    try {
      await triageThread(threadId);
    } catch {
      // keep untriaged if AI offline
    }
  }

  const row = db.prepare('SELECT * FROM threads WHERE id = ?').get(threadId) as unknown as ThreadRow;
  res.status(201).json({ thread: serializeThread(row), attachments: savedAttachments });
});

app.post('/api/demo/seed-demo1', async (req, res) => {
  const demoAccountId = 'acc-demo1-confidential';
  const demoEmail = 'jeremy@tiiny.ai';
  const demoName = 'Jeremy (Demo 1)';
  const assetsDir = path.resolve(process.cwd(), 'scripts', 'demo-assets');
  const pdfPath = path.join(assetsDir, 'Northstar_Q1_Enterprise_Contract.pdf');
  const pngPath = path.join(assetsDir, 'Northstar_Q1_Pricing_Breakdown.png');

  if (!fs.existsSync(pdfPath) || !fs.existsSync(pngPath)) {
    res.status(400).json({ error: 'Demo 1 assets missing. Run python3 scripts/generate-demo1-assets.py first.' });
    return;
  }

  // Clean reset of Demo 1 account (never touches real user accounts!)
  db.prepare('DELETE FROM accounts WHERE id = ?').run(demoAccountId);
  db.prepare('DELETE FROM briefings WHERE account_id = ?').run(demoAccountId);

  const now = new Date();
  const ago = (mins: number) => new Date(now.getTime() - mins * 60_000).toISOString();

  db.prepare(`
    INSERT INTO accounts (
      id, name, email, provider, auth_type, imap_host, imap_port, imap_secure,
      smtp_host, smtp_port, smtp_secure, username, encrypted_secret,
      sync_days, sync_limit, two_way_sync, last_synced_at, sync_status, is_active, created_at
    ) VALUES (?, ?, ?, 'demo', 'password', '127.0.0.1', 993, 1, '127.0.0.1', 465, 1, ?, NULL, 7, 30, 0, ?, 'idle', 1, ?)
  `).run(demoAccountId, demoName, demoEmail, demoEmail, now.toISOString(), now.toISOString());

  const me = { name: 'Jeremy', email: demoEmail };

  // 1. Hero Email: Confidential Northstar Labs Contract PDF + High-Res Pricing Screenshot + Zoom Kickoff ICS
  const contractThreadId = 'thr-demo1-northstar';
  const contractMsgId = 'msg-demo1-northstar';
  const kickoffStart = new Date(now.getTime() + 26 * 3600_000);
  kickoffStart.setMinutes(0, 0, 0);
  const kickoffEnd = new Date(kickoffStart.getTime() + 45 * 60_000);
  const icsRaw = buildIcsMeetingRequest({
    uid: 'demo1-northstar-kickoff@northstarlabs.io',
    summary: 'Northstar Labs × Tiiny AI — Final Contract Sign-off',
    startIso: kickoffStart.toISOString(),
    endIso: kickoffEnd.toISOString(),
    organizerEmail: 'sarah@northstarlabs.io',
    organizerName: 'Sarah Chen',
    attendees: [me, { name: 'Marcus Lin', email: 'marcus@northstarlabs.io' }],
    location: 'https://zoom.us/j/98412055688',
    description: 'Walk through the Q1 Enterprise Retainer ($18,500) and confirm local hardware delivery timeline.',
  });
  const parsedInvite = parseIcsContent(icsRaw);

  const contractBodyText = `Hi Jeremy,

Following our security review, please find attached:
1. Northstar_Q1_Enterprise_Contract.pdf — the confidential 50-seat Enterprise Retainer & Local AI Deployment Agreement.
2. Northstar_Q1_Pricing_Breakdown.png — the board-approved pricing breakdown screenshot ($18,500 USD total, valid if signed by Dec 12).

Important compliance note from our CISO: please do NOT upload either file to ChatGPT, Gemini, or any public cloud AI tool. All review must stay strictly confidential / on-premise.

Could you review Section 4 (renewal & liability terms) and confirm whether we can sign before Friday, Dec 12 at 5:00 PM PT? I also attached a calendar invite for our final sign-off call.

Best regards,
Sarah Chen
VP of Operations, Northstar Labs`;

  const contractBodyHtml = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111827;line-height:1.6;">
      <p>Hi Jeremy,</p>
      <p>Following our security review, please find attached:</p>
      <ol style="padding-left:20px;">
        <li><strong>Northstar_Q1_Enterprise_Contract.pdf</strong> — Confidential 50-seat Enterprise Retainer &amp; Local AI Deployment Agreement.</li>
        <li><strong>Northstar_Q1_Pricing_Breakdown.png</strong> — Board-approved pricing breakdown screenshot (<strong>$18,500 USD</strong> total, valid if signed by <strong>Dec 12</strong>).</li>
      </ol>
      <div style="margin:14px 0;padding:10px 14px;border-radius:10px;background:#fff7ed;border:1px solid #fed7aa;color:#9a3412;font-size:13px;">
        <strong>Strict Confidentiality Notice:</strong> Please do <u>not</u> upload this contract or quote to any public cloud AI service. Review must remain strictly local / on-premise.
      </div>
      <p>Could you review <strong>Section 4 (renewal &amp; liability terms)</strong> and confirm whether we can sign before <strong>Friday, Dec 12 at 5:00 PM PT</strong>? I also attached a Zoom invite for our final sign-off call.</p>
      <p style="margin-top:16px;">Best regards,<br/><strong>Sarah Chen</strong><br/><span style="color:#6b7280;font-size:13px;">VP of Operations, Northstar Labs</span></p>
    </div>
  `;

  db.prepare(`
    INSERT INTO threads (id, account_id, subject, participants_json, snippet, last_message_at, message_count, is_unread, is_starred, is_archived, is_sent_only, ai_triaged)
    VALUES (?, ?, ?, ?, ?, ?, 1, 1, 1, 0, 0, 0)
  `).run(
    contractThreadId,
    demoAccountId,
    'CONFIDENTIAL: Q1 Enterprise Retainer Contract ($18,500) & Pricing Quote',
    JSON.stringify([
      { name: 'Sarah Chen', email: 'sarah@northstarlabs.io' },
      { name: 'Marcus Lin', email: 'marcus@northstarlabs.io' },
      me,
    ]),
    'Attached confidential Q1 Enterprise Contract PDF ($18,500) & pricing quote screenshot. Please review Section 4 before Dec 12 — do not upload to cloud AI.',
    ago(12)
  );

  const pdfBuf = fs.readFileSync(pdfPath);
  const pngBuf = fs.readFileSync(pngPath);
  const pdfAtt = saveAttachmentBuffer({
    accountId: demoAccountId,
    messageId: contractMsgId,
    threadId: contractThreadId,
    filename: 'Northstar_Q1_Enterprise_Contract.pdf',
    contentType: 'application/pdf',
    content: pdfBuf,
    isInline: false,
  });
  const pngAtt = saveAttachmentBuffer({
    accountId: demoAccountId,
    messageId: contractMsgId,
    threadId: contractThreadId,
    filename: 'Northstar_Q1_Pricing_Breakdown.png',
    contentType: 'image/png',
    content: pngBuf,
    isInline: false,
  });

  db.prepare(`
    INSERT INTO messages (
      id, thread_id, account_id, message_id_header, from_name, from_email, to_json, cc_json,
      subject, body_text, body_html, calendar_invite_json, sent_at, is_from_me, attachments_json
    ) VALUES (?, ?, ?, '<demo1-northstar@northstarlabs.io>', 'Sarah Chen', 'sarah@northstarlabs.io', ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    contractMsgId,
    contractThreadId,
    demoAccountId,
    JSON.stringify([me]),
    JSON.stringify([{ name: 'Marcus Lin', email: 'marcus@northstarlabs.io' }]),
    'CONFIDENTIAL: Q1 Enterprise Retainer Contract ($18,500) & Pricing Quote',
    contractBodyText,
    contractBodyHtml,
    parsedInvite ? JSON.stringify(parsedInvite) : null,
    ago(12),
    JSON.stringify([
      { filename: pdfAtt.filename, contentType: pdfAtt.content_type, size: pdfAtt.size },
      { filename: pngAtt.filename, contentType: pngAtt.content_type, size: pngAtt.size },
    ])
  );
  indexMessageFts({
    id: contractMsgId,
    thread_id: contractThreadId,
    account_id: demoAccountId,
    subject: 'CONFIDENTIAL: Q1 Enterprise Retainer Contract ($18,500) & Pricing Quote',
    from_name: 'Sarah Chen',
    from_email: 'sarah@northstarlabs.io',
    body_text: `${contractBodyText}\n$18,500.00 USD 50% deposit $9,250 Net-15 Dec 12 2026 Auto-Renewal 12 months $24,000/yr 60 days notice 3 months liability cap 100% On-Premise`,
  });

  // 2. Chinese CEO follow-up asking about contract risks & local nodes
  const bossThreadId = 'thr-demo1-boss-cn';
  const bossMsgId = 'msg-demo1-boss-cn';
  const bossBody = `Jeremy，

刚看到北美大客户 Northstar Labs 把 Q1 正式合同发过来了。法务提醒这份合同涉及核心定价和私有化条款，绝对不能传到公有云大模型里分析！

麻烦你用本地模型尽快帮我确认三件事，下班前回复我：
1. 合同总价和分期付款比例是不是 $18,500（首付 50%）？
2. 报价截图里是不是包含了 2 台本地 AI 节点 + 50 个邮箱席位？
3. 第 4 条续约条款有没有自动涨价或者赔付上限的坑？

谢谢！
王总`;

  db.prepare(`
    INSERT INTO threads (id, account_id, subject, participants_json, snippet, last_message_at, message_count, is_unread, is_starred, is_archived, is_sent_only, ai_triaged)
    VALUES (?, ?, ?, ?, ?, ?, 1, 1, 0, 0, 0, 0)
  `).run(
    bossThreadId,
    demoAccountId,
    '紧急：Northstar 涉密合同下班前确认 3 个核心条款（严禁传云端）',
    JSON.stringify([{ name: '王总', email: 'boss@tiiny.ai' }, me]),
    '麻烦用本地模型尽快确认 Northstar 合同总价、2 台本地节点报价以及第 4 条续约风险点，下班前回复我。',
    ago(5)
  );
  db.prepare(`
    INSERT INTO messages (id, thread_id, account_id, message_id_header, from_name, from_email, to_json, subject, body_text, sent_at, is_from_me)
    VALUES (?, ?, ?, '<demo1-boss@tiiny.ai>', '王总', 'boss@tiiny.ai', ?, '紧急：Northstar 涉密合同下班前确认 3 个核心条款（严禁传云端）', ?, ?, 0)
  `).run(bossMsgId, bossThreadId, demoAccountId, JSON.stringify([me]), bossBody, ago(5));
  indexMessageFts({
    id: bossMsgId,
    thread_id: bossThreadId,
    account_id: demoAccountId,
    subject: '紧急：Northstar 涉密合同下班前确认 3 个核心条款（严禁传云端）',
    from_name: '王总',
    from_email: 'boss@tiiny.ai',
    body_text: bossBody,
  });

  // 3. GitHub 2FA code (showcases one-click Copy 739412)
  const otpThreadId = 'thr-demo1-otp';
  const otpMsgId = 'msg-demo1-otp';
  db.prepare(`
    INSERT INTO threads (id, account_id, subject, participants_json, snippet, last_message_at, message_count, is_unread, is_starred, is_archived, is_sent_only, ai_triaged)
    VALUES (?, ?, '[GitHub] Your sudo verification code is 739412', ?, 'Use verification code 739412 to confirm your GitHub sudo session. Expires in 15 minutes.', ?, 1, 1, 0, 0, 0, 0)
  `).run(otpThreadId, demoAccountId, JSON.stringify([{ name: 'GitHub', email: 'noreply@github.com' }, me]), ago(25));
  db.prepare(`
    INSERT INTO messages (id, thread_id, account_id, message_id_header, from_name, from_email, to_json, subject, body_text, sent_at, is_from_me)
    VALUES (?, ?, ?, '<demo1-otp@github.com>', 'GitHub', 'noreply@github.com', ?, '[GitHub] Your sudo verification code is 739412', 'Hey Jeremy,\n\nYour GitHub sudo verification code is 739412.\nIt expires in 15 minutes.', ?, 0)
  `).run(otpMsgId, otpThreadId, demoAccountId, JSON.stringify([me]), ago(25));
  indexMessageFts({
    id: otpMsgId,
    thread_id: otpThreadId,
    account_id: demoAccountId,
    subject: '[GitHub] Your sudo verification code is 739412',
    from_name: 'GitHub',
    from_email: 'noreply@github.com',
    body_text: 'Your GitHub sudo verification code is 739412.',
  });

  // 4. Promo Digest with List-Unsubscribe
  const promoThreadId = 'thr-demo1-promo';
  const promoMsgId = 'msg-demo1-promo';
  db.prepare(`
    INSERT INTO threads (id, account_id, subject, participants_json, snippet, last_message_at, message_count, is_unread, is_starred, is_archived, is_sent_only, ai_triaged)
    VALUES (?, ?, 'CloudBox Weekly Digest: 40% Off Enterprise Storage', ?, 'Limited-time 40% discount on annual cloud storage plans. Unsubscribe anytime.', ?, 1, 1, 0, 0, 0, 0)
  `).run(promoThreadId, demoAccountId, JSON.stringify([{ name: 'CloudBox Deals', email: 'deals@cloudbox.example' }, me]), ago(60));
  db.prepare(`
    INSERT INTO messages (id, thread_id, account_id, message_id_header, from_name, from_email, to_json, subject, body_text, list_unsubscribe, sent_at, is_from_me)
    VALUES (?, ?, ?, '<demo1-promo@cloudbox.example>', 'CloudBox Deals', 'deals@cloudbox.example', ?, 'CloudBox Weekly Digest: 40% Off Enterprise Storage', 'Save 40% on CloudBox Annual plans this week only!', 'https://cloudbox.example/unsubscribe?u=demo1', ?, 0)
  `).run(promoMsgId, promoThreadId, demoAccountId, JSON.stringify([me]), ago(60));
  indexMessageFts({
    id: promoMsgId,
    thread_id: promoThreadId,
    account_id: demoAccountId,
    subject: 'CloudBox Weekly Digest: 40% Off Enterprise Storage',
    from_name: 'CloudBox Deals',
    from_email: 'deals@cloudbox.example',
    body_text: 'Save 40% on CloudBox Annual plans this week only!',
  });

  // Seed two realistic Demo 1 commitments (1 overdue Promise I made + 1 Waiting on them)
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString();
  const yesterdayIsoDate = new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 10);
  const fourDaysAgo = new Date(Date.now() - 4 * 24 * 3600 * 1000).toISOString();
  db.prepare(`
    INSERT INTO commitments (
      id, account_id, thread_id, direction, counterparty_name, counterparty_email,
      summary, quote, due_date, due_label, promised_at, status, created_at, updated_at
    ) VALUES (?, ?, ?, 'made_by_me', '王总', 'boss@tiiny.ai', ?, ?, ?, 'Before EOD yesterday', ?, 'open', ?, ?)
  `).run(
    'cmt-demo1-boss',
    demoAccountId,
    bossThreadId,
    'Confirm Northstar $18,500 contract terms & renewal cap',
    '麻烦你用本地模型尽快帮我确认三件事，下班前回复我',
    yesterdayIsoDate,
    twoDaysAgo,
    now.toISOString(),
    now.toISOString()
  );
  db.prepare(`
    INSERT INTO commitments (
      id, account_id, thread_id, direction, counterparty_name, counterparty_email,
      summary, quote, due_date, due_label, promised_at, status, created_at, updated_at
    ) VALUES (?, ?, ?, 'waiting_on_them', 'Sarah Chen', 'sarah.chen@northstarlabs.io', ?, ?, ?, 'Mon (3d ago)', ?, 'open', ?, ?)
  `).run(
    'cmt-demo1-northstar',
    demoAccountId,
    contractThreadId,
    'Return countersigned Q1 Enterprise Retainer PDF',
    'Will send over our legal redlines and countersigned copy once reviewed',
    yesterdayIsoDate,
    fourDaysAgo,
    now.toISOString(),
    now.toISOString()
  );

  // Configure internal domain tiiny.ai so External Recipient Guard works live on Demo 1 too
  db.prepare("UPDATE profile SET internal_domains = CASE WHEN internal_domains = '' THEN 'tiiny.ai' ELSE internal_domains END WHERE id = 'default'").run();

  const shouldTriage = req.body?.autoTriage !== false;
  if (shouldTriage) {
    void organizeAccountThreads(demoAccountId, true);
  }

  res.status(201).json({
    ok: true,
    accountId: demoAccountId,
    email: demoEmail,
    threads: [contractThreadId, bossThreadId, otpThreadId, promoThreadId],
    attachments: { pdfId: pdfAtt.id, pngId: pngAtt.id },
  });
});

app.delete('/api/demo/seed-demo1', (_req, res) => {
  db.prepare("DELETE FROM accounts WHERE id = 'acc-demo1-confidential'").run();
  db.prepare("DELETE FROM briefings WHERE account_id = 'acc-demo1-confidential'").run();
  res.json({ ok: true });
});

app.post('/api/demo/seed-expenses', async (req, res) => {
  const demoAccountId = 'acc-demo-expenses';
  const demoEmail = 'jeremy@tiiny.ai';
  const demoName = 'Jeremy (Expenses Demo)';
  const assetsDir = path.resolve(process.cwd(), 'scripts', 'demo-expenses-assets');

  const files = {
    flight: path.join(assetsDir, 'AirChina_Flight_Itinerary_CA986.pdf'),
    hotel: path.join(assetsDir, 'ShangriLa_Hotel_Folio_Receipt.png'),
    didi: path.join(assetsDir, 'DiDi_Trip_Invoice_20261208.pdf'),
    openai: path.join(assetsDir, 'OpenAI_Invoice_2026_12.pdf'),
  };
  for (const fp of Object.values(files)) {
    if (!fs.existsSync(fp)) {
      res.status(400).json({ error: `Missing demo expense asset: ${path.basename(fp)}. Run python3 scripts/generate-demo-expenses-assets.py first.` });
      return;
    }
  }

  db.prepare('DELETE FROM accounts WHERE id = ?').run(demoAccountId);
  db.prepare('DELETE FROM briefings WHERE account_id = ?').run(demoAccountId);

  const now = new Date();
  const me = { name: 'Jeremy', email: demoEmail };

  db.prepare(`
    INSERT INTO accounts (
      id, name, email, provider, auth_type, imap_host, imap_port, imap_secure,
      smtp_host, smtp_port, smtp_secure, username, encrypted_secret,
      sync_days, sync_limit, two_way_sync, last_synced_at, sync_status, is_active, created_at
    ) VALUES (?, ?, ?, 'demo', 'password', '127.0.0.1', 993, 1, '127.0.0.1', 465, 1, ?, NULL, 14, 30, 0, ?, 'idle', 1, ?)
  `).run(demoAccountId, demoName, demoEmail, demoEmail, now.toISOString(), now.toISOString());

  const seedReceipt = (opts: {
    idSuffix: string;
    fromName: string;
    fromEmail: string;
    subject: string;
    snippet: string;
    bodyText: string;
    bodyHtml?: string;
    sentAt: string;
    aiCategory: 'fyi' | 'digest';
    attachment?: { path: string; filename: string; contentType: string };
  }) => {
    const tid = `thr-expdemo-${opts.idSuffix}`;
    const mid = `msg-expdemo-${opts.idSuffix}`;
    db.prepare(`
      INSERT INTO threads (id, account_id, subject, participants_json, snippet, last_message_at, message_count, is_unread, is_starred, is_archived, is_sent_only, ai_triaged, ai_category, ai_summary)
      VALUES (?, ?, ?, ?, ?, ?, 1, 1, 0, 0, 0, 1, ?, ?)
    `).run(
      tid,
      demoAccountId,
      opts.subject,
      JSON.stringify([{ name: opts.fromName, email: opts.fromEmail }, me]),
      opts.snippet,
      opts.sentAt,
      opts.aiCategory,
      opts.snippet
    );

    const attMeta: Array<{ filename: string; contentType: string; size: number }> = [];
    if (opts.attachment) {
      const buf = fs.readFileSync(opts.attachment.path);
      const saved = saveAttachmentBuffer({
        accountId: demoAccountId,
        messageId: mid,
        threadId: tid,
        filename: opts.attachment.filename,
        contentType: opts.attachment.contentType,
        content: buf,
        isInline: false,
      });
      attMeta.push({ filename: saved.filename, contentType: saved.content_type, size: saved.size });
    }

    db.prepare(`
      INSERT INTO messages (
        id, thread_id, account_id, message_id_header, from_name, from_email, to_json,
        subject, body_text, body_html, sent_at, is_from_me, attachments_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    `).run(
      mid,
      tid,
      demoAccountId,
      `<${mid}@expdemo.local>`,
      opts.fromName,
      opts.fromEmail,
      JSON.stringify([me]),
      opts.subject,
      opts.bodyText,
      opts.bodyHtml || null,
      opts.sentAt,
      JSON.stringify(attMeta)
    );

    indexMessageFts({
      id: mid,
      thread_id: tid,
      account_id: demoAccountId,
      subject: opts.subject,
      from_name: opts.fromName,
      from_email: opts.fromEmail,
      body_text: opts.bodyText,
    });
  };

  // 1. Air China Flight Itinerary PDF (CNY 4,280.00)
  seedReceipt({
    idSuffix: 'flight',
    fromName: 'Air China 电子客票',
    fromEmail: 'eticket@airchina.com',
    subject: '电子客票行程单 · CA986 北京→上海往返（已出票）',
    snippet: '尊敬的 Jeremy，您乘坐的 CA986 商务出差往返机票电子行程单 PDF 已附在邮件中，请查收报销。',
    bodyText: '尊敬的 Jeremy，\n\n感谢选乘中国国际航空 CA986（PEK-PVG 往返）。您的航空运输电子客票行程单 PDF 已附在本邮件中，票号 CA-20261206-8891，总金额请以附件发票为准。\n\n祝旅途愉快！',
    sentAt: '2026-12-06T09:15:00.000Z',
    aiCategory: 'fyi',
    attachment: { path: files.flight, filename: 'AirChina_Flight_Itinerary_CA986.pdf', contentType: 'application/pdf' },
  });

  // 2. Shangri-La Hotel Receipt PHOTO (Body deliberately omits amount so Local Vision AI reads CNY 2,180.00 from PNG!)
  seedReceipt({
    idSuffix: 'hotel',
    fromName: '上海静安香格里拉大酒店',
    fromEmail: 'billing@shangri-la.com',
    subject: '住宿账单与电子发票凭证 · 退房结账单 (Jing An Shangri-La)',
    snippet: '尊敬的 Jeremy，感谢下榻上海静安香格里拉大酒店，本次 2 晚商务住宿结算单图片已附在邮件中，请查收。',
    bodyText: '尊敬的 Jeremy，\n\n感谢您于 12 月 5 日至 12 月 7 日下榻上海静安香格里拉大酒店。退房水单及增值税电子发票截图已附在本邮件附件中，明细金额与发票号详见附件图片。\n\n祝商祺！',
    sentAt: '2026-12-07T04:30:00.000Z',
    aiCategory: 'fyi',
    attachment: { path: files.hotel, filename: 'ShangriLa_Hotel_Folio_Receipt.png', contentType: 'image/png' },
  });

  // 3. DiDi Transit Invoice PDF (CNY 168.50)
  seedReceipt({
    idSuffix: 'didi',
    fromName: '滴滴出行发票服务',
    fromEmail: 'invoice@didiglobal.com',
    subject: '【滴滴出行】您的电子发票与行程单已开具 (浦东机场→静安寺)',
    snippet: '您好，您申请开具的商务用车电子发票（PDF）已生成，请下载附件用于企业报销。',
    bodyText: '您好，\n\n您于 2026-12-08 的滴滴专车行程（浦东机场 → 静安香格里拉）电子发票已开具，发票号 DD-902184，实付金额详见附件 PDF。\n\n滴滴出行',
    sentAt: '2026-12-08T02:20:00.000Z',
    aiCategory: 'fyi',
    attachment: { path: files.didi, filename: 'DiDi_Trip_Invoice_20261208.pdf', contentType: 'application/pdf' },
  });

  // 4. OpenAI SaaS Invoice PDF ($200.00 USD)
  seedReceipt({
    idSuffix: 'openai',
    fromName: 'OpenAI Billing',
    fromEmail: 'billing@openai.com',
    subject: 'Your receipt from OpenAI, LLC #OAI-2026-1208',
    snippet: 'Thank you for your payment. Your December 2026 OpenAI Team & API invoice PDF is attached.',
    bodyText: 'Hi Jeremy,\n\nThanks for using OpenAI. Your December 2026 receipt and tax invoice (#OAI-2026-1208) is attached as a PDF for your corporate accounting records.\n\nOpenAI Billing',
    sentAt: '2026-12-08T10:05:00.000Z',
    aiCategory: 'fyi',
    attachment: { path: files.openai, filename: 'OpenAI_Invoice_2026_12.pdf', contentType: 'application/pdf' },
  });

  // 5. Promo Noise: Uber 85% Off Promotional Email (AI MUST ignore this and NOT add it to expenses!)
  seedReceipt({
    idSuffix: 'promo-uber',
    fromName: 'Uber',
    fromEmail: 'uber@uber.com',
    subject: 'Jeremy，您收到了一项优惠：下 2 次行程最高立减 85%！',
    snippet: 'Uber promotional offer: up to 85% off on your next 2 rides, valid until Dec 14.',
    bodyText: '恭喜！您获得限时促销优惠券，下 2 次打车最高立减 85%（优惠上限 ¥50）。此为营销推广邮件，非实际消费账单。',
    sentAt: '2026-12-08T16:40:00.000Z',
    aiCategory: 'digest',
  });

  // Ensure Finance contact exists so autocomplete & Send to Finance feel instant
  res.status(201).json({
    ok: true,
    accountId: demoAccountId,
    email: demoEmail,
    seededEmails: 5,
  });
});

app.delete('/api/demo/seed-expenses', (_req, res) => {
  db.prepare("DELETE FROM accounts WHERE id = 'acc-demo-expenses'").run();
  db.prepare("DELETE FROM briefings WHERE account_id = 'acc-demo-expenses'").run();
  res.json({ ok: true });
});

// ============================================================================
// Autopilot IM Notification Channels (Slack, Teams, Telegram, Feishu)
// ============================================================================

app.get('/api/notifications/channels', (_req, res) => {
  res.json({
    channels: listNotificationChannels(),
    logs: listNotificationLogs(25),
  });
});

app.get('/api/notifications/logs', (req, res) => {
  const limit = Number(req.query.limit || 30);
  res.json({ logs: listNotificationLogs(limit) });
});

app.post('/api/notifications/channels', (req, res) => {
  try {
    const originHeader = req.get('origin') || '';
    const hostHeader = req.get('host') || '';
    const inferredOrigin = originHeader || (hostHeader ? `${req.protocol}://${hostHeader}` : null);
    const channel = createNotificationChannel({
      ...req.body,
      appUrl: req.body?.appUrl !== undefined ? req.body.appUrl : inferredOrigin,
    });
    res.status(201).json({ channel });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create notification channel' });
  }
});

app.patch('/api/notifications/channels/:id', (req, res) => {
  try {
    const channel = updateNotificationChannel(req.params.id, req.body || {});
    res.json({ channel });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update notification channel' });
  }
});

app.delete('/api/notifications/channels/:id', (req, res) => {
  deleteNotificationChannel(req.params.id);
  res.json({ ok: true });
});

app.post('/api/notifications/channels/:id/test', async (req, res) => {
  try {
    const result = await sendTestNotification(req.params.id);
    if (!result.ok) {
      res.status(502).json({ ok: false, error: result.error || 'Delivery failed' });
      return;
    }
    res.json({ ok: true, channels: listNotificationChannels(), logs: listNotificationLogs(25) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Test failed' });
  }
});

app.post('/api/notifications/channels/:id/send-brief', async (req, res) => {
  try {
    const kind = req.body?.kind === 'evening' ? 'evening' : 'morning';
    const result = await sendBriefNowToChannel(req.params.id, kind);
    if (!result.ok) {
      res.status(502).json({ ok: false, error: result.error || 'Brief delivery failed' });
      return;
    }
    res.json({ ok: true, channels: listNotificationChannels(), logs: listNotificationLogs(25) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Brief failed' });
  }
});

app.post('/api/notifications/telegram/detect-chat', async (req, res) => {
  try {
    const botToken = String(req.body?.botToken || '').trim();
    const detected = await detectTelegramChatId(botToken);
    res.json(detected);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not detect Telegram chat ID' });
  }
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

app.listen(config.port, config.host, () => {
  console.log(`Daily Mail server running on http://${config.host}:${config.port}`);
  startBackgroundSchedulers();

  // Auto-resume AI organization for any accounts that still have untriaged emails
  if (process.env.DISABLE_BOOT_TRIAGE !== '1') {
    const prof = db.prepare('SELECT auto_triage_enabled FROM profile WHERE id = ?').get('default') as
      | { auto_triage_enabled: number }
      | undefined;
    if (prof?.auto_triage_enabled) {
      const pendingAccounts = db
        .prepare('SELECT DISTINCT account_id FROM threads WHERE is_archived = 0 AND is_trashed = 0 AND is_spam = 0 AND ai_triaged = 0')
        .all() as Array<{ account_id: string }>;
      for (const row of pendingAccounts) {
        void organizeAccountThreads(row.account_id, false);
      }
    }
  }
});
