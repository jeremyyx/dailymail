import crypto from 'node:crypto';
import {
  db,
  extractOtpCode,
  safeJsonParse,
  serializeCommitment,
  serializeNotificationLog,
  type AccountRow,
  type CommitmentRow,
  type NotificationChannelRow,
  type NotificationLogRow,
  type ProfileRow,
  type ThreadRow,
} from './db.ts';
import { decryptSecret, encryptSecret } from './crypto.ts';
import { computeFreeSlots, getUpcomingCalendarEvents } from './calendarService.ts';
import { listExpenses } from './expenseService.ts';

export type NotificationProvider = 'slack' | 'teams' | 'telegram' | 'feishu';

export interface NotificationChannelConfig {
  webhookUrl?: string;
  signingSecret?: string;
  botToken?: string;
  chatId?: string;
  allowCommands?: boolean;
}

export interface NotificationSection {
  heading: string;
  lines: string[];
}

export interface NotificationCard {
  eventType:
    | 'test'
    | 'morning_brief'
    | 'evening_brief'
    | 'monthly_expenses'
    | 'vip_alert'
    | 'otp_alert'
    | 'red_flag_alert'
    | 'rule_alert'
    | 'ask_message'
    | 'telegram_cmd';
  title: string;
  subtitle?: string;
  accent: 'blue' | 'indigo' | 'red' | 'amber' | 'green';
  sections: NotificationSection[];
  footer?: string;
  appUrl?: string | null;
  telegramButtons?: Array<Array<{ text: string; callback_data?: string; url?: string }>>;
}

export interface SerializedNotificationChannel {
  id: string;
  name: string;
  provider: NotificationProvider;
  enabled: boolean;
  configPreview: {
    webhookPreview?: string;
    hasSigningSecret?: boolean;
    botTokenPreview?: string;
    chatId?: string;
    allowCommands?: boolean;
  };
  scheduleMorningEnabled: boolean;
  scheduleMorningTime: string;
  scheduleEveningEnabled: boolean;
  scheduleEveningTime: string;
  scheduleWeekdaysOnly: boolean;
  scheduleMonthlyExpenseEnabled: boolean;
  alertVipUrgent: boolean;
  alert2faCodes: boolean;
  alertRedFlags: boolean;
  includeCommitments: boolean;
  includeCalendar: boolean;
  includeExpenses: boolean;
  appUrl: string | null;
  lastSentAt: string | null;
  lastStatus: 'ok' | 'error' | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

const VALID_PROVIDERS: NotificationProvider[] = ['slack', 'teams', 'telegram', 'feishu'];
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function maskSecret(val: string | undefined): string | undefined {
  const s = (val || '').trim();
  if (!s) return undefined;
  if (s.length <= 12) return `${s.slice(0, 3)}••••`;
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      const tail = s.slice(-4);
      const pathPrefix = u.pathname.slice(0, 14);
      return `${u.origin}${pathPrefix}•••${tail}`;
    } catch {
      // fall through
    }
  }
  return `${s.slice(0, 6)}••••${s.slice(-4)}`;
}

export function getChannelConfig(row: NotificationChannelRow): NotificationChannelConfig {
  return decryptSecret<NotificationChannelConfig>(row.encrypted_config) || {};
}

export function serializeNotificationChannel(row: NotificationChannelRow): SerializedNotificationChannel {
  const cfg = getChannelConfig(row);
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    enabled: Boolean(row.enabled),
    configPreview: {
      webhookPreview: maskSecret(cfg.webhookUrl),
      hasSigningSecret: Boolean(cfg.signingSecret),
      botTokenPreview: maskSecret(cfg.botToken),
      chatId: cfg.chatId || '',
      allowCommands: cfg.allowCommands !== false,
    },
    scheduleMorningEnabled: Boolean(row.schedule_morning_enabled),
    scheduleMorningTime: row.schedule_morning_time || '08:30',
    scheduleEveningEnabled: Boolean(row.schedule_evening_enabled),
    scheduleEveningTime: row.schedule_evening_time || '18:00',
    scheduleWeekdaysOnly: Boolean(row.schedule_weekdays_only),
    scheduleMonthlyExpenseEnabled: Boolean(row.schedule_monthly_expense_enabled),
    alertVipUrgent: Boolean(row.alert_vip_urgent),
    alert2faCodes: Boolean(row.alert_2fa_codes),
    alertRedFlags: Boolean(row.alert_red_flags),
    includeCommitments: Boolean(row.include_commitments),
    includeCalendar: Boolean(row.include_calendar),
    includeExpenses: Boolean(row.include_expenses),
    appUrl: row.app_url,
    lastSentAt: row.last_sent_at,
    lastStatus: (row.last_status as 'ok' | 'error' | null) || null,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listNotificationChannels(): SerializedNotificationChannel[] {
  const rows = db
    .prepare('SELECT * FROM notification_channels ORDER BY created_at ASC')
    .all() as unknown as NotificationChannelRow[];
  return rows.map(serializeNotificationChannel);
}

export function listNotificationLogs(limit = 30) {
  const rows = db
    .prepare(
      `SELECT l.*, c.name as channel_name, c.provider as channel_provider
       FROM notification_logs l
       LEFT JOIN notification_channels c ON c.id = l.channel_id
       ORDER BY l.created_at DESC
       LIMIT ?`
    )
    .all(Math.min(100, Math.max(1, limit))) as unknown as Array<
    NotificationLogRow & { channel_name?: string; channel_provider?: string }
  >;
  return rows.map((r) => serializeNotificationLog(r, r.channel_name, r.channel_provider));
}

function validateChannelInput(
  provider: NotificationProvider,
  cfg: NotificationChannelConfig
): string | null {
  if (!VALID_PROVIDERS.includes(provider)) {
    return `Unsupported provider: ${provider}`;
  }
  if (provider === 'telegram') {
    if (!cfg.botToken?.trim()) return 'Telegram Bot Token is required';
    if (!cfg.chatId?.trim()) return 'Telegram Chat ID is required';
  } else {
    const url = (cfg.webhookUrl || '').trim();
    if (!url || !/^https?:\/\//i.test(url)) {
      return 'A valid http(s) Webhook URL is required';
    }
  }
  return null;
}

export interface UpsertChannelInput {
  name?: string;
  provider: NotificationProvider;
  enabled?: boolean;
  webhookUrl?: string;
  signingSecret?: string;
  botToken?: string;
  chatId?: string;
  allowCommands?: boolean;
  scheduleMorningEnabled?: boolean;
  scheduleMorningTime?: string;
  scheduleEveningEnabled?: boolean;
  scheduleEveningTime?: string;
  scheduleWeekdaysOnly?: boolean;
  scheduleMonthlyExpenseEnabled?: boolean;
  alertVipUrgent?: boolean;
  alert2faCodes?: boolean;
  alertRedFlags?: boolean;
  includeCommitments?: boolean;
  includeCalendar?: boolean;
  includeExpenses?: boolean;
  appUrl?: string | null;
}

const DEFAULT_PROVIDER_NAMES: Record<NotificationProvider, string> = {
  slack: 'Slack',
  teams: 'Microsoft Teams',
  telegram: 'Telegram Bot',
  feishu: 'Feishu / 飞书',
};

export function createNotificationChannel(input: UpsertChannelInput): SerializedNotificationChannel {
  const provider = input.provider;
  const cfg: NotificationChannelConfig =
    provider === 'telegram'
      ? {
          botToken: input.botToken?.trim() || '',
          chatId: input.chatId?.trim() || '',
          allowCommands: input.allowCommands !== false,
        }
      : {
          webhookUrl: input.webhookUrl?.trim() || '',
          signingSecret: input.signingSecret?.trim() || undefined,
        };

  const err = validateChannelInput(provider, cfg);
  if (err) throw new Error(err);

  const morningTime = TIME_RE.test(input.scheduleMorningTime || '') ? input.scheduleMorningTime! : '08:30';
  const eveningTime = TIME_RE.test(input.scheduleEveningTime || '') ? input.scheduleEveningTime! : '18:00';
  const now = new Date().toISOString();
  const id = `ch-${crypto.randomUUID().slice(0, 10)}`;
  const name = (input.name || '').trim() || DEFAULT_PROVIDER_NAMES[provider];

  db.prepare(
    `INSERT INTO notification_channels (
      id, name, provider, encrypted_config, enabled,
      schedule_morning_enabled, schedule_morning_time,
      schedule_evening_enabled, schedule_evening_time,
      schedule_weekdays_only, schedule_monthly_expense_enabled,
      alert_vip_urgent, alert_2fa_codes, alert_red_flags,
      include_commitments, include_calendar, include_expenses,
      app_url, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    name,
    provider,
    encryptSecret(cfg as unknown as Record<string, unknown>),
    input.enabled === false ? 0 : 1,
    input.scheduleMorningEnabled === false ? 0 : 1,
    morningTime,
    input.scheduleEveningEnabled ? 1 : 0,
    eveningTime,
    input.scheduleWeekdaysOnly === false ? 0 : 1,
    input.scheduleMonthlyExpenseEnabled === false ? 0 : 1,
    input.alertVipUrgent === false ? 0 : 1,
    input.alert2faCodes === false ? 0 : 1,
    input.alertRedFlags === false ? 0 : 1,
    input.includeCommitments === false ? 0 : 1,
    input.includeCalendar === false ? 0 : 1,
    input.includeExpenses === false ? 0 : 1,
    input.appUrl?.trim() || null,
    now,
    now
  );

  const row = db
    .prepare('SELECT * FROM notification_channels WHERE id = ?')
    .get(id) as unknown as NotificationChannelRow;
  return serializeNotificationChannel(row);
}

export function updateNotificationChannel(
  id: string,
  patch: Partial<UpsertChannelInput>
): SerializedNotificationChannel {
  const existing = db
    .prepare('SELECT * FROM notification_channels WHERE id = ?')
    .get(id) as unknown as NotificationChannelRow | undefined;
  if (!existing) throw new Error('Notification channel not found');

  const provider = (patch.provider || existing.provider) as NotificationProvider;
  const oldCfg = getChannelConfig(existing);
  const nextCfg: NotificationChannelConfig =
    provider === 'telegram'
      ? {
          botToken: patch.botToken?.trim() ? patch.botToken.trim() : oldCfg.botToken || '',
          chatId: patch.chatId !== undefined ? patch.chatId.trim() : oldCfg.chatId || '',
          allowCommands:
            patch.allowCommands !== undefined ? Boolean(patch.allowCommands) : oldCfg.allowCommands !== false,
        }
      : {
          webhookUrl: patch.webhookUrl?.trim() ? patch.webhookUrl.trim() : oldCfg.webhookUrl || '',
          signingSecret:
            patch.signingSecret !== undefined
              ? patch.signingSecret.trim() || undefined
              : oldCfg.signingSecret,
        };

  const err = validateChannelInput(provider, nextCfg);
  if (err) throw new Error(err);

  const morningTime =
    patch.scheduleMorningTime && TIME_RE.test(patch.scheduleMorningTime)
      ? patch.scheduleMorningTime
      : existing.schedule_morning_time;
  const eveningTime =
    patch.scheduleEveningTime && TIME_RE.test(patch.scheduleEveningTime)
      ? patch.scheduleEveningTime
      : existing.schedule_evening_time;

  db.prepare(
    `UPDATE notification_channels
     SET name = ?,
         provider = ?,
         encrypted_config = ?,
         enabled = ?,
         schedule_morning_enabled = ?,
         schedule_morning_time = ?,
         schedule_evening_enabled = ?,
         schedule_evening_time = ?,
         schedule_weekdays_only = ?,
         schedule_monthly_expense_enabled = ?,
         alert_vip_urgent = ?,
         alert_2fa_codes = ?,
         alert_red_flags = ?,
         include_commitments = ?,
         include_calendar = ?,
         include_expenses = ?,
         app_url = ?,
         updated_at = ?
     WHERE id = ?`
  ).run(
    patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
    provider,
    encryptSecret(nextCfg as unknown as Record<string, unknown>),
    patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled,
    patch.scheduleMorningEnabled !== undefined
      ? patch.scheduleMorningEnabled
        ? 1
        : 0
      : existing.schedule_morning_enabled,
    morningTime,
    patch.scheduleEveningEnabled !== undefined
      ? patch.scheduleEveningEnabled
        ? 1
        : 0
      : existing.schedule_evening_enabled,
    eveningTime,
    patch.scheduleWeekdaysOnly !== undefined
      ? patch.scheduleWeekdaysOnly
        ? 1
        : 0
      : existing.schedule_weekdays_only,
    patch.scheduleMonthlyExpenseEnabled !== undefined
      ? patch.scheduleMonthlyExpenseEnabled
        ? 1
        : 0
      : existing.schedule_monthly_expense_enabled,
    patch.alertVipUrgent !== undefined ? (patch.alertVipUrgent ? 1 : 0) : existing.alert_vip_urgent,
    patch.alert2faCodes !== undefined ? (patch.alert2faCodes ? 1 : 0) : existing.alert_2fa_codes,
    patch.alertRedFlags !== undefined ? (patch.alertRedFlags ? 1 : 0) : existing.alert_red_flags,
    patch.includeCommitments !== undefined
      ? patch.includeCommitments
        ? 1
        : 0
      : existing.include_commitments,
    patch.includeCalendar !== undefined ? (patch.includeCalendar ? 1 : 0) : existing.include_calendar,
    patch.includeExpenses !== undefined ? (patch.includeExpenses ? 1 : 0) : existing.include_expenses,
    patch.appUrl !== undefined ? patch.appUrl?.trim() || null : existing.app_url,
    new Date().toISOString(),
    id
  );

  const updated = db
    .prepare('SELECT * FROM notification_channels WHERE id = ?')
    .get(id) as unknown as NotificationChannelRow;
  return serializeNotificationChannel(updated);
}

export function deleteNotificationChannel(id: string): void {
  db.prepare('DELETE FROM notification_channels WHERE id = ?').run(id);
}

// ============================================================================
// Platform-Native Formatters & HTTP Delivery
// ============================================================================

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeSlackMrkdwn(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildSlackPayload(card: NotificationCard): Record<string, unknown> {
  const blocks: Array<Record<string, unknown>> = [
    {
      type: 'header',
      text: { type: 'plain_text', text: card.title.slice(0, 148), emoji: true },
    },
  ];
  if (card.subtitle) {
    blocks.push({
      type: 'context',
      elements: [{ type: 'mrkdwn', text: escapeSlackMrkdwn(card.subtitle) }],
    });
  }
  for (const sec of card.sections) {
    if (!sec.lines.length) continue;
    blocks.push({ type: 'divider' });
    const body = sec.lines.map((l) => `• ${escapeSlackMrkdwn(l)}`).join('\n');
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*${escapeSlackMrkdwn(sec.heading)}*\n${body}`.slice(0, 2900),
      },
    });
  }
  if (card.appUrl) {
    blocks.push({
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Open Daily Mail', emoji: true },
          url: card.appUrl,
        },
      ],
    });
  }
  if (card.footer) {
    blocks.push({
      type: 'context',
      elements: [{ type: 'mrkdwn', text: escapeSlackMrkdwn(card.footer) }],
    });
  }

  const fallbackText = [
    card.title,
    card.subtitle || '',
    ...card.sections.flatMap((s) => [`[${s.heading}]`, ...s.lines.map((l) => `- ${l}`)]),
  ]
    .filter(Boolean)
    .join('\n');

  return { text: fallbackText, blocks };
}

function buildTeamsPayload(card: NotificationCard): Record<string, unknown> {
  const accentColor =
    card.accent === 'red'
      ? 'Attention'
      : card.accent === 'amber'
        ? 'Warning'
        : card.accent === 'green'
          ? 'Good'
          : 'Accent';

  const body: Array<Record<string, unknown>> = [
    {
      type: 'TextBlock',
      text: card.title,
      weight: 'Bolder',
      size: 'Medium',
      color: accentColor,
      wrap: true,
    },
  ];
  if (card.subtitle) {
    body.push({
      type: 'TextBlock',
      text: card.subtitle,
      isSubtle: true,
      spacing: 'None',
      size: 'Small',
      wrap: true,
    });
  }

  for (const sec of card.sections) {
    if (!sec.lines.length) continue;
    body.push({
      type: 'TextBlock',
      text: `**${sec.heading}**`,
      spacing: 'Medium',
      separator: true,
      wrap: true,
    });
    body.push({
      type: 'TextBlock',
      text: sec.lines.map((l) => `- ${l}`).join('\n'),
      spacing: 'Small',
      wrap: true,
    });
  }

  if (card.footer) {
    body.push({
      type: 'TextBlock',
      text: card.footer,
      isSubtle: true,
      size: 'Small',
      spacing: 'Medium',
      separator: true,
      wrap: true,
    });
  }

  const actions: Array<Record<string, unknown>> = [];
  if (card.appUrl) {
    actions.push({
      type: 'Action.OpenUrl',
      title: 'Open Daily Mail',
      url: card.appUrl,
    });
  }

  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body,
          ...(actions.length > 0 ? { actions } : {}),
        },
      },
    ],
  };
}

function buildFeishuPayload(card: NotificationCard, signingSecret?: string): Record<string, unknown> {
  const templateMap: Record<NotificationCard['accent'], string> = {
    blue: 'blue',
    indigo: 'indigo',
    red: 'red',
    amber: 'orange',
    green: 'green',
  };

  const elements: Array<Record<string, unknown>> = [];
  if (card.subtitle) {
    elements.push({
      tag: 'note',
      elements: [{ tag: 'plain_text', content: card.subtitle }],
    });
  }

  card.sections.forEach((sec, idx) => {
    if (!sec.lines.length) return;
    if (idx > 0 || card.subtitle) elements.push({ tag: 'hr' });
    elements.push({
      tag: 'markdown',
      content: `**${sec.heading}**\n${sec.lines.map((l) => `• ${l}`).join('\n')}`,
    });
  });

  if (card.appUrl) {
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: { tag: 'plain_text', content: 'Open Daily Mail' },
          type: 'primary',
          url: card.appUrl,
        },
      ],
    });
  }

  if (card.footer) {
    elements.push({
      tag: 'note',
      elements: [{ tag: 'plain_text', content: card.footer }],
    });
  }

  const payload: Record<string, unknown> = {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true, enable_forward: true },
      header: {
        template: templateMap[card.accent] || 'blue',
        title: { tag: 'plain_text', content: card.title },
      },
      elements,
    },
  };

  if (signingSecret?.trim()) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const stringToSign = `${timestamp}\n${signingSecret.trim()}`;
    const sign = crypto.createHmac('sha256', stringToSign).digest('base64');
    payload.timestamp = timestamp;
    payload.sign = sign;
  }

  return payload;
}

function buildTelegramHtml(card: NotificationCard): string {
  const parts: string[] = [`<b>${escapeHtml(card.title)}</b>`];
  if (card.subtitle) {
    parts.push(`<i>${escapeHtml(card.subtitle)}</i>`);
  }
  for (const sec of card.sections) {
    if (!sec.lines.length) continue;
    parts.push(`\n<b>${escapeHtml(sec.heading)}</b>`);
    for (const line of sec.lines) {
      parts.push(`• ${escapeHtml(line)}`);
    }
  }
  if (card.footer) {
    parts.push(`\n<code>${escapeHtml(card.footer)}</code>`);
  }
  return parts.join('\n').slice(0, 3950);
}

async function deliverCardToProvider(
  provider: NotificationProvider,
  cfg: NotificationChannelConfig,
  card: NotificationCard
): Promise<void> {
  if (provider === 'slack') {
    const res = await fetch(cfg.webhookUrl!, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildSlackPayload(card)),
      signal: AbortSignal.timeout(12000),
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      throw new Error(`Slack webhook HTTP ${res.status}: ${text.slice(0, 180)}`);
    }
    return;
  }

  if (provider === 'teams') {
    const res = await fetch(cfg.webhookUrl!, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildTeamsPayload(card)),
      signal: AbortSignal.timeout(12000),
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      throw new Error(`Teams webhook HTTP ${res.status}: ${text.slice(0, 180)}`);
    }
    return;
  }

  if (provider === 'feishu') {
    const res = await fetch(cfg.webhookUrl!, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildFeishuPayload(card, cfg.signingSecret)),
      signal: AbortSignal.timeout(12000),
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      throw new Error(`Feishu webhook HTTP ${res.status}: ${text.slice(0, 180)}`);
    }
    try {
      const data = JSON.parse(text) as { code?: number; StatusCode?: number; msg?: string; StatusMessage?: string };
      const code = data.code ?? data.StatusCode ?? 0;
      if (code !== 0) {
        throw new Error(`Feishu error ${code}: ${data.msg || data.StatusMessage || 'delivery rejected'}`);
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Feishu error')) throw err;
    }
    return;
  }

  if (provider === 'telegram') {
    const base = `https://api.telegram.org/bot${cfg.botToken!.trim()}/sendMessage`;
    const inlineRows: Array<Array<{ text: string; callback_data?: string; url?: string }>> = [];
    if (card.telegramButtons && card.telegramButtons.length > 0) {
      inlineRows.push(...card.telegramButtons);
    }
    if (card.appUrl && /^https?:\/\//i.test(card.appUrl) && !/127\.0\.0\.1|localhost/i.test(card.appUrl)) {
      inlineRows.push([{ text: 'Open Daily Mail', url: card.appUrl }]);
    }

    const body: Record<string, unknown> = {
      chat_id: cfg.chatId!.trim(),
      text: buildTelegramHtml(card),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...(inlineRows.length > 0 ? { reply_markup: { inline_keyboard: inlineRows } } : {}),
    };

    const res = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
    const data = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
    if (!res.ok || !data?.ok) {
      throw new Error(`Telegram API error: ${data?.description || `HTTP ${res.status}`}`);
    }
    return;
  }

  throw new Error(`Unsupported provider: ${provider}`);
}

function hasRecentDedupe(channelId: string, dedupeKey?: string): boolean {
  if (!dedupeKey) return false;
  const hit = db
    .prepare("SELECT id FROM notification_logs WHERE channel_id = ? AND dedupe_key = ? AND status = 'sent' LIMIT 1")
    .get(channelId, dedupeKey);
  return Boolean(hit);
}

export async function sendCardToChannel(
  row: NotificationChannelRow,
  card: NotificationCard,
  dedupeKey?: string
): Promise<{ ok: boolean; error?: string; skipped?: boolean }> {
  if (dedupeKey && hasRecentDedupe(row.id, dedupeKey)) {
    return { ok: true, skipped: true };
  }

  const cfg = getChannelConfig(row);
  const now = new Date().toISOString();
  const cardWithUrl: NotificationCard = {
    ...card,
    appUrl: card.appUrl ?? row.app_url ?? null,
    footer: card.footer || 'Daily Mail · Local AI Autopilot (zero cloud inbox upload)',
  };

  try {
    await deliverCardToProvider(row.provider, cfg, cardWithUrl);
    db.prepare(
      `UPDATE notification_channels
       SET last_sent_at = ?, last_status = 'ok', last_error = NULL, updated_at = ?
       WHERE id = ?`
    ).run(now, now, row.id);
    db.prepare(
      `INSERT INTO notification_logs (id, channel_id, event_type, dedupe_key, title, status, error, created_at)
       VALUES (?, ?, ?, ?, ?, 'sent', NULL, ?)`
    ).run(`nlog-${crypto.randomUUID().slice(0, 10)}`, row.id, card.eventType, dedupeKey || null, card.title, now);
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    db.prepare(
      `UPDATE notification_channels
       SET last_status = 'error', last_error = ?, updated_at = ?
       WHERE id = ?`
    ).run(msg.slice(0, 300), now, row.id);
    db.prepare(
      `INSERT INTO notification_logs (id, channel_id, event_type, dedupe_key, title, status, error, created_at)
       VALUES (?, ?, ?, ?, ?, 'failed', ?, ?)`
    ).run(
      `nlog-${crypto.randomUUID().slice(0, 10)}`,
      row.id,
      card.eventType,
      dedupeKey || null,
      card.title,
      msg.slice(0, 300),
      now
    );
    return { ok: false, error: msg };
  }
}

export async function detectTelegramChatId(botToken: string): Promise<{
  botUsername?: string;
  chats: Array<{ chatId: string; title: string; type: string }>;
}> {
  const token = botToken.trim();
  if (!token) throw new Error('Enter your Telegram Bot Token first');

  const [meRes, updatesRes] = await Promise.all([
    fetch(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(10000) }),
    fetch(`https://api.telegram.org/bot${token}/getUpdates?limit=15`, { signal: AbortSignal.timeout(10000) }),
  ]);

  const me = (await meRes.json().catch(() => null)) as { ok?: boolean; result?: { username?: string }; description?: string } | null;
  if (!meRes.ok || !me?.ok) {
    throw new Error(`Invalid Telegram Bot Token: ${me?.description || `HTTP ${meRes.status}`}`);
  }

  const updates = (await updatesRes.json().catch(() => null)) as {
    ok?: boolean;
    result?: Array<{
      message?: {
        chat?: { id: number; type?: string; title?: string; username?: string; first_name?: string; last_name?: string };
      };
      channel_post?: {
        chat?: { id: number; type?: string; title?: string; username?: string; first_name?: string; last_name?: string };
      };
    }>;
  } | null;

  const seen = new Map<string, { chatId: string; title: string; type: string }>();
  for (const upd of updates?.result || []) {
    const chat = upd.message?.chat || upd.channel_post?.chat;
    if (!chat?.id) continue;
    const chatId = String(chat.id);
    if (seen.has(chatId)) continue;
    const label =
      chat.title ||
      [chat.first_name, chat.last_name].filter(Boolean).join(' ') ||
      (chat.username ? `@${chat.username}` : `Chat ${chatId}`);
    seen.set(chatId, { chatId, title: label, type: chat.type || 'private' });
  }

  return {
    botUsername: me.result?.username,
    chats: Array.from(seen.values()),
  };
}

// ============================================================================
// Brief & Alert Content Builders
// ============================================================================

function getSummaryLang(): 'zh' | 'en' {
  const profile = db.prepare('SELECT summary_language FROM profile WHERE id = ?').get('default') as
    | { summary_language?: string }
    | undefined;
  return profile?.summary_language === 'zh' ? 'zh' : 'en';
}

function getActiveAccounts(): AccountRow[] {
  return db
    .prepare('SELECT * FROM accounts WHERE is_active = 1 ORDER BY created_at ASC')
    .all() as unknown as AccountRow[];
}

export function buildDailyBriefCard(
  kind: 'morning' | 'evening',
  options?: {
    includeCommitments?: boolean;
    includeCalendar?: boolean;
    includeExpenses?: boolean;
    appUrl?: string | null;
  }
): NotificationCard {
  const isZh = getSummaryLang() === 'zh';
  const accounts = getActiveAccounts();
  const accountIds = accounts.map((a) => a.id);
  const now = new Date();
  const dateLabel = now.toLocaleDateString(isZh ? 'zh-CN' : 'en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });

  const sections: NotificationSection[] = [];
  const telegramButtons: Array<Array<{ text: string; callback_data?: string; url?: string }>> = [];

  if (accountIds.length > 0) {
    const placeholders = accountIds.map(() => '?').join(', ');

    // 1. Priority / Action Required threads
    const priorityThreads = db
      .prepare(
        `SELECT * FROM threads
         WHERE account_id IN (${placeholders})
           AND is_archived = 0 AND is_outside_synced_outlook_folders = 0 AND is_trashed = 0 AND is_spam = 0
           AND (snoozed_until IS NULL OR snoozed_until <= ?)
           AND (ai_category = 'priority' OR ai_needs_reply = 1)
         ORDER BY
           CASE ai_urgency WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END ASC,
           last_message_at DESC
         LIMIT 5`
      )
      .all(...accountIds, now.toISOString()) as unknown as ThreadRow[];

    const unreadCountRow = db
      .prepare(
        `SELECT COUNT(*) as c FROM threads
         WHERE account_id IN (${placeholders})
           AND is_archived = 0 AND is_outside_synced_outlook_folders = 0 AND is_trashed = 0 AND is_spam = 0 AND is_unread = 1`
      )
      .get(...accountIds) as { c: number } | undefined;

    if (priorityThreads.length > 0) {
      const lines = priorityThreads.map((t) => {
        const parts = safeJsonParse<Array<{ name: string; email: string }>>(t.participants_json, []);
        const sender = parts[0]?.name || parts[0]?.email || 'Sender';
        const urgencyTag = t.ai_urgency === 'high' ? '[URGENT] ' : '';
        const summary = (t.ai_summary || t.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 95);
        return `${urgencyTag}${sender} — ${t.subject}${summary ? ` (${summary})` : ''}`;
      });
      sections.push({
        heading: isZh
          ? `重点待处理 (${priorityThreads.length} 封 · 共 ${unreadCountRow?.c || 0} 封未读)`
          : `Priority & Action Required (${priorityThreads.length} · ${unreadCountRow?.c || 0} unread)`,
        lines,
      });

      // Add quick Archive button on Telegram for top priority item
      const top = priorityThreads[0];
      if (top) {
        telegramButtons.push([
          { text: `Archive: ${top.subject.slice(0, 22)}`, callback_data: `arc:${top.id}` },
          { text: 'Snooze 1d', callback_data: `snz:${top.id}` },
        ]);
      }
    } else {
      sections.push({
        heading: isZh ? '收件箱状态' : 'Inbox Status',
        lines: [
          isZh
            ? `目前没有紧急待回复邮件（共 ${unreadCountRow?.c || 0} 封未读）。`
            : `Inbox clear — no urgent replies pending (${unreadCountRow?.c || 0} unread total).`,
        ],
      });
    }

    // 2. Commitment & Follow-up Radar
    if (options?.includeCommitments !== false) {
      const commRows = db
        .prepare(
          `SELECT c.*, t.subject as thread_subject
           FROM commitments c
           LEFT JOIN threads t ON t.id = c.thread_id
           WHERE c.account_id IN (${placeholders}) AND c.status = 'open'
           ORDER BY c.due_date IS NULL ASC, c.due_date ASC, c.promised_at ASC
           LIMIT 8`
        )
        .all(...accountIds) as unknown as Array<CommitmentRow & { thread_subject?: string }>;

      const serialized = commRows.map((r) => serializeCommitment(r, r.thread_subject || ''));
      const madeByMe = serialized.filter((c) => c.direction === 'made_by_me').slice(0, 3);
      const waitingOnThem = serialized.filter((c) => c.direction === 'waiting_on_them').slice(0, 3);

      const commLines: string[] = [];
      for (const c of madeByMe) {
        const due = c.isOverdue
          ? isZh
            ? `已逾期 ${c.daysOverdue} 天`
            : `${c.daysOverdue}d overdue`
          : c.dueLabel || c.dueDate || '';
        commLines.push(
          `${isZh ? '[我答应的]' : '[I promised]'} ${c.counterpartyName || c.counterpartyEmail}: ${c.summary}${due ? ` (${due})` : ''}`
        );
      }
      for (const c of waitingOnThem) {
        const due = c.isOverdue
          ? isZh
            ? `逾期 ${c.daysOverdue} 天待催`
            : `${c.daysOverdue}d overdue`
          : c.dueLabel || c.dueDate || '';
        commLines.push(
          `${isZh ? '[等对方回复]' : '[Waiting on]'} ${c.counterpartyName || c.counterpartyEmail}: ${c.summary}${due ? ` (${due})` : ''}`
        );
      }

      if (commLines.length > 0) {
        sections.push({
          heading: isZh ? '承诺雷达 (Commitments)' : 'Commitment Radar',
          lines: commLines,
        });
      }
    }

    // 3. Calendar today & open windows
    if (options?.includeCalendar !== false) {
      const upcoming = getUpcomingCalendarEvents(1).slice(0, 4);
      const freeSlots = computeFreeSlots({ daysAhead: 2, durationMin: 30 }).freeSlots.slice(0, 3);
      const calLines: string[] = [];
      for (const ev of upcoming) {
        const timeStr = ev.isAllDay
          ? isZh
            ? '全天'
            : 'All day'
          : new Date(ev.startAt).toLocaleTimeString(isZh ? 'zh-CN' : 'en-US', {
              hour: '2-digit',
              minute: '2-digit',
            });
        calLines.push(`${timeStr} · ${ev.summary}`);
      }
      if (freeSlots.length > 0) {
        calLines.push(
          `${isZh ? '空闲档期' : 'Open windows'}: ${freeSlots.map((s) => `${s.dayLabel} ${s.timeRange}`).join(' | ')}`
        );
      }
      if (calLines.length > 0) {
        sections.push({
          heading: isZh ? '今日日程与空闲' : 'Schedule & Open Windows',
          lines: calLines,
        });
      }
    }

    // 4. Current month expenses snapshot
    if (options?.includeExpenses !== false) {
      const month = now.toISOString().slice(0, 7);
      const allExps = accountIds.flatMap((aid) => listExpenses(aid, month));
      if (allExps.length > 0) {
        const byCurrency = new Map<string, { total: number; tax: number }>();
        for (const e of allExps) {
          const cur = byCurrency.get(e.currency) || { total: 0, tax: 0 };
          cur.total += e.amount;
          cur.tax += e.taxAmount || 0;
          byCurrency.set(e.currency, cur);
        }
        const summaryStr = Array.from(byCurrency.entries())
          .map(
            ([c, v]) =>
              `${c} ${v.total.toFixed(2)}${v.tax > 0 ? ` (Tax/VAT ${v.tax.toFixed(2)})` : ''}`
          )
          .join(' · ');
        sections.push({
          heading: isZh ? `本月报销凭证 (${month})` : `Month-to-Date Expenses (${month})`,
          lines: [
            isZh
              ? `已自动归集 ${allExps.length} 张凭证：${summaryStr}`
              : `${allExps.length} receipts tracked: ${summaryStr}`,
          ],
        });
      }
    }
  } else {
    sections.push({
      heading: isZh ? '尚未连接邮箱' : 'No mailbox connected',
      lines: [isZh ? '请在 Daily Mail 中连接邮箱以启用定时简报。' : 'Connect a mailbox in Daily Mail to activate briefings.'],
    });
  }

  return {
    eventType: kind === 'morning' ? 'morning_brief' : 'evening_brief',
    title:
      kind === 'morning'
        ? isZh
          ? `☀️ Daily Mail 晨报 · ${dateLabel}`
          : `☀️ Daily Mail Morning Brief · ${dateLabel}`
        : isZh
          ? `🌙 Daily Mail 晚间复盘 · ${dateLabel}`
          : `🌙 Daily Mail Evening Wrap-up · ${dateLabel}`,
    subtitle:
      accounts.length > 0
        ? accounts.map((a) => a.email).join(', ')
        : 'Local AI Inbox Autopilot',
    accent: kind === 'morning' ? 'blue' : 'indigo',
    sections,
    appUrl: options?.appUrl ?? null,
    telegramButtons: telegramButtons.length > 0 ? telegramButtons : undefined,
  };
}

export function buildMonthlyExpenseCard(appUrl?: string | null): NotificationCard | null {
  const isZh = getSummaryLang() === 'zh';
  const accounts = getActiveAccounts();
  const month = new Date().toISOString().slice(0, 7);
  const allExps = accounts.flatMap((a) => listExpenses(a.id, month));
  if (allExps.length === 0) return null;

  const byCurrency = new Map<string, { total: number; tax: number; count: number }>();
  for (const e of allExps) {
    const cur = byCurrency.get(e.currency) || { total: 0, tax: 0, count: 0 };
    cur.total += e.amount;
    cur.tax += e.taxAmount || 0;
    cur.count += 1;
    byCurrency.set(e.currency, cur);
  }

  const totalLines = Array.from(byCurrency.entries()).map(
    ([c, v]) =>
      `${c} ${v.total.toFixed(2)} (${v.count} ${isZh ? '笔' : 'items'}${v.tax > 0 ? ` · Tax/VAT ${c} ${v.tax.toFixed(2)}` : ''})`
  );
  const topLines = allExps
    .slice()
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5)
    .map((e) => `${e.expenseDate} · ${e.merchant} (${e.category}) — ${e.currency} ${e.amount.toFixed(2)}`);

  return {
    eventType: 'monthly_expenses',
    title: isZh ? `🧾 ${month} 月度报销汇总已就绪` : `🧾 ${month} Monthly Expense & Tax Rollup`,
    subtitle: isZh
      ? '支持导出 Standard / QuickBooks / Xero CSV 与发票 ZIP，或一键转发至 Expensify / Ramp / Brex'
      : 'Ready to export (Standard / QuickBooks / Xero CSV + Receipts ZIP) or forward to Expensify / Ramp / Brex',
    accent: 'green',
    sections: [
      { heading: isZh ? '总额与税额 (Tax / VAT)' : 'Totals & Tax / VAT Split', lines: totalLines },
      { heading: isZh ? '主要支出项' : 'Top Expenses', lines: topLines },
    ],
    appUrl: appUrl ?? null,
  };
}

export async function sendTestNotification(channelId: string): Promise<{ ok: boolean; error?: string }> {
  const row = db
    .prepare('SELECT * FROM notification_channels WHERE id = ?')
    .get(channelId) as unknown as NotificationChannelRow | undefined;
  if (!row) throw new Error('Notification channel not found');

  const card: NotificationCard = {
    eventType: 'test',
    title: `✅ Daily Mail connected to ${row.name}`,
    subtitle: `Local AI Autopilot · ${row.provider.toUpperCase()} channel verified`,
    accent: 'green',
    sections: [
      {
        heading: 'Active Automation Rules',
        lines: [
          row.schedule_morning_enabled
            ? `Morning Brief: ${row.schedule_morning_time}${row.schedule_weekdays_only ? ' (Weekdays)' : ' (Daily)'}`
            : 'Morning Brief: Off',
          row.schedule_evening_enabled ? `Evening Wrap-up: ${row.schedule_evening_time}` : 'Evening Wrap-up: Off',
          `Real-time Alerts: ${[
            row.alert_vip_urgent ? 'VIP & Urgent' : '',
            row.alert_2fa_codes ? '2FA Codes' : '',
            row.alert_red_flags ? 'Contract Red Flags' : '',
          ]
            .filter(Boolean)
            .join(', ') || 'None'}`,
        ],
      },
    ],
  };

  return sendCardToChannel(row, card);
}

export async function sendBriefNowToChannel(
  channelId: string,
  kind: 'morning' | 'evening' = 'morning'
): Promise<{ ok: boolean; error?: string }> {
  const row = db
    .prepare('SELECT * FROM notification_channels WHERE id = ?')
    .get(channelId) as unknown as NotificationChannelRow | undefined;
  if (!row) throw new Error('Notification channel not found');

  const card = buildDailyBriefCard(kind, {
    includeCommitments: Boolean(row.include_commitments),
    includeCalendar: Boolean(row.include_calendar),
    includeExpenses: Boolean(row.include_expenses),
    appUrl: row.app_url,
  });
  return sendCardToChannel(row, card);
}

// ============================================================================
// Real-Time Alerts (VIP / Urgent, 2FA Codes, High-Risk Contract Red Flags)
// ============================================================================

function isSenderVip(participants: Array<{ name: string; email: string }>): boolean {
  const emails = participants.map((p) => p.email.toLowerCase()).filter(Boolean);
  if (emails.length === 0) return false;
  const vipRows = db
    .prepare('SELECT email_or_domain, match_type FROM sender_preferences WHERE is_vip = 1')
    .all() as Array<{ email_or_domain: string; match_type: string }>;
  return vipRows.some((v) => {
    const key = v.email_or_domain.toLowerCase();
    return emails.some((e) => (v.match_type === 'domain' ? e.endsWith(`@${key}`) || e === key : e === key));
  });
}

export async function notifyRealtimeOtpForNewThreads(threadIds: string[]): Promise<void> {
  if (!threadIds.length) return;
  const channels = db
    .prepare('SELECT * FROM notification_channels WHERE enabled = 1 AND alert_2fa_codes = 1')
    .all() as unknown as NotificationChannelRow[];
  if (channels.length === 0) return;

  const fifteenMinAgo = Date.now() - 15 * 60 * 1000;

  for (const tid of threadIds) {
    const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(tid) as unknown as ThreadRow | undefined;
    if (!thread || thread.is_sent_only || thread.is_trashed || thread.is_spam) continue;
    const msgTime = Date.parse(thread.last_message_at);
    if (!Number.isFinite(msgTime) || msgTime < fifteenMinAgo) continue;

    const latestMsg = db
      .prepare('SELECT from_name, from_email, body_text FROM messages WHERE thread_id = ? ORDER BY sent_at DESC LIMIT 1')
      .get(tid) as { from_name: string; from_email: string; body_text: string } | undefined;

    const otp = extractOtpCode(thread.subject, `${thread.snippet}\n${latestMsg?.body_text || ''}`);
    if (!otp) continue;

    const sender = latestMsg?.from_name || latestMsg?.from_email || 'Verification';
    const card: NotificationCard = {
      eventType: 'otp_alert',
      title: `🔐 2FA Code: ${otp}`,
      subtitle: `${sender} · ${thread.subject}`,
      accent: 'green',
      sections: [
        {
          heading: 'Verification Code',
          lines: [`Code: ${otp}`, `From: ${sender}`],
        },
      ],
    };

    for (const ch of channels) {
      await sendCardToChannel(ch, card, `otp:${tid}:${otp}`);
    }
  }
}

export async function notifyRealtimeVipOrUrgentThread(
  threadId: string,
  skipChannelIds?: Set<string>
): Promise<void> {
  const channels = db
    .prepare('SELECT * FROM notification_channels WHERE enabled = 1 AND alert_vip_urgent = 1')
    .all() as unknown as NotificationChannelRow[];
  if (channels.length === 0) return;

  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(threadId) as unknown as ThreadRow | undefined;
  if (!thread || thread.is_sent_only || thread.is_archived || thread.is_trashed || thread.is_spam) return;

  // Avoid alerting on historical backlog emails older than 6 hours
  const msgTime = Date.parse(thread.last_message_at);
  if (!Number.isFinite(msgTime) || Date.now() - msgTime > 6 * 3600 * 1000) return;

  const participants = safeJsonParse<Array<{ name: string; email: string }>>(thread.participants_json, []);
  const vip = isSenderVip(participants);
  const urgentPriority = thread.ai_category === 'priority' && thread.ai_urgency === 'high';
  if (!vip && !urgentPriority) return;

  const sender = participants[0]?.name || participants[0]?.email || 'Sender';
  const summary = (thread.ai_summary || thread.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 220);

  const card: NotificationCard = {
    eventType: 'vip_alert',
    title: `${vip ? '⭐ VIP Email' : '🚨 Urgent Priority'}: ${thread.subject}`,
    subtitle: `From ${sender}${participants[0]?.email ? ` <${participants[0].email}>` : ''}`,
    accent: vip ? 'amber' : 'red',
    sections: [
      {
        heading: 'Summary',
        lines: [summary || thread.subject],
      },
    ],
    telegramButtons: [
      [
        { text: 'Archive', callback_data: `arc:${thread.id}` },
        { text: 'Snooze 1d', callback_data: `snz:${thread.id}` },
      ],
    ],
  };

  for (const ch of channels) {
    if (skipChannelIds?.has(ch.id)) continue;
    await sendCardToChannel(ch, card, `vip:${thread.id}`);
  }
}

export async function notifyRealtimeContractRedFlag(params: {
  attachmentId: string;
  filename: string;
  threadSubject: string;
  docType: string;
  overallRisk: 'high' | 'medium' | 'low';
  summary: string;
  flags: Array<{ severity: string; title: string; recommendation: string }>;
}): Promise<void> {
  if (params.overallRisk !== 'high') return;
  const channels = db
    .prepare('SELECT * FROM notification_channels WHERE enabled = 1 AND alert_red_flags = 1')
    .all() as unknown as NotificationChannelRow[];
  if (channels.length === 0) return;

  const topFlags = params.flags
    .slice(0, 3)
    .map((f) => `[${f.severity.toUpperCase()}] ${f.title} — ${f.recommendation}`);

  const card: NotificationCard = {
    eventType: 'red_flag_alert',
    title: `🚩 High-Risk Contract Red Flags: ${params.filename}`,
    subtitle: `${params.docType} · ${params.threadSubject}`,
    accent: 'red',
    sections: [
      { heading: 'Assessment', lines: [params.summary] },
      ...(topFlags.length > 0 ? [{ heading: 'Top Red Flags', lines: topFlags }] : []),
    ],
  };

  for (const ch of channels) {
    await sendCardToChannel(ch, card, `redflag:${params.attachmentId}`);
  }
}

export function resolveNotificationChannel(params: {
  channelId?: string | null;
  provider?: NotificationProvider | null;
  includeDisabled?: boolean;
}): NotificationChannelRow | null {
  const rows = db
    .prepare(
      params.includeDisabled
        ? 'SELECT * FROM notification_channels ORDER BY enabled DESC, created_at ASC'
        : 'SELECT * FROM notification_channels WHERE enabled = 1 ORDER BY created_at ASC'
    )
    .all() as unknown as NotificationChannelRow[];
  if (rows.length === 0) return null;

  if (params.channelId) {
    const byId = rows.find((r) => r.id === params.channelId);
    if (byId) return byId;
  }
  if (params.provider) {
    const byProvider = rows.find((r) => r.provider === params.provider);
    if (byProvider) return byProvider;
    return null;
  }
  return rows[0] || null;
}

export async function sendCustomImMessage(params: {
  channelId?: string | null;
  provider?: NotificationProvider | null;
  title: string;
  lines: string[];
  subtitle?: string;
}): Promise<{
  ok: boolean;
  channelId?: string;
  channelName?: string;
  provider?: NotificationProvider;
  error?: string;
}> {
  const channel = resolveNotificationChannel({
    channelId: params.channelId,
    provider: params.provider,
  });
  if (!channel) {
    return {
      ok: false,
      provider: params.provider || undefined,
      error: params.provider
        ? `No enabled ${params.provider} channel found`
        : 'No enabled notification channel found',
    };
  }

  const card: NotificationCard = {
    eventType: 'ask_message',
    title: params.title.slice(0, 120) || 'Daily Mail · Assistant Message',
    subtitle: params.subtitle || 'Sent via Daily Mail Ask AI',
    accent: 'blue',
    sections: [
      {
        heading: 'Message',
        lines: params.lines.filter(Boolean).slice(0, 12),
      },
    ],
  };

  const res = await sendCardToChannel(channel, card);
  return {
    ok: res.ok,
    channelId: channel.id,
    channelName: channel.name,
    provider: channel.provider,
    error: res.error,
  };
}

export async function notifyCustomRuleMatch(params: {
  ruleId: string;
  ruleName: string;
  notifyChannelId?: string | null;
  threadId: string;
}): Promise<string[]> {
  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(params.threadId) as unknown as
    | ThreadRow
    | undefined;
  if (!thread || thread.is_trashed || thread.is_spam) return [];

  // Avoid blasting ancient historical mail during bulk initial sync (>72h old)
  const msgTime = Date.parse(thread.last_message_at);
  if (Number.isFinite(msgTime) && Date.now() - msgTime > 72 * 3600 * 1000) return [];

  let targets: NotificationChannelRow[] = [];
  if (params.notifyChannelId) {
    const ch = db
      .prepare('SELECT * FROM notification_channels WHERE id = ? AND enabled = 1')
      .get(params.notifyChannelId) as unknown as NotificationChannelRow | undefined;
    if (ch) targets = [ch];
  } else {
    targets = db
      .prepare('SELECT * FROM notification_channels WHERE enabled = 1 ORDER BY created_at ASC')
      .all() as unknown as NotificationChannelRow[];
  }
  if (targets.length === 0) return [];

  const participants = safeJsonParse<Array<{ name: string; email: string }>>(thread.participants_json, []);
  const sender = participants[0]?.name || participants[0]?.email || 'Sender';
  const summary = (thread.ai_summary || thread.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 260);

  const card: NotificationCard = {
    eventType: 'rule_alert',
    title: `🔔 ${params.ruleName}`,
    subtitle: `From ${sender}${participants[0]?.email ? ` <${participants[0].email}>` : ''} · ${thread.subject}`,
    accent: 'indigo',
    sections: [
      {
        heading: 'Matched Email',
        lines: [
          `Subject: ${thread.subject}`,
          ...(summary ? [`Summary: ${summary}`] : []),
        ],
      },
    ],
    telegramButtons: [
      [
        { text: 'Archive', callback_data: `arc:${thread.id}` },
        { text: 'Snooze 1d', callback_data: `snz:${thread.id}` },
      ],
    ],
  };

  const notifiedIds: string[] = [];
  for (const ch of targets) {
    const res = await sendCardToChannel(ch, card, `rule:${params.ruleId}:${thread.id}`);
    if (res.ok) notifiedIds.push(ch.id);
  }
  return notifiedIds;
}

// ============================================================================
// Scheduled Cron Tick (Morning Brief, Evening Recap, Monthly Expense Rollup)
// ============================================================================

function formatLocalDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseMinutesOfDay(hhmm: string): number {
  const m = TIME_RE.exec(hhmm);
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
}

let scheduledBusy = false;

export async function processScheduledNotifications(): Promise<number> {
  if (scheduledBusy) return 0;
  scheduledBusy = true;
  let sentCount = 0;

  try {
    const channels = db
      .prepare('SELECT * FROM notification_channels WHERE enabled = 1')
      .all() as unknown as NotificationChannelRow[];
    if (channels.length === 0) return 0;

    const now = new Date();
    const todayStr = formatLocalDate(now);
    const monthStr = todayStr.slice(0, 7);
    const dayOfWeek = now.getDay(); // 0=Sun, 6=Sat
    const isWeekday = dayOfWeek >= 1 && dayOfWeek <= 5;
    const nowMinutes = now.getHours() * 60 + now.getMinutes();

    for (const ch of channels) {
      if (ch.schedule_weekdays_only && !isWeekday) continue;

      // Morning Brief (fires within a 120-min window after target time, once per day)
      if (ch.schedule_morning_enabled && ch.last_morning_sent_date !== todayStr) {
        const target = parseMinutesOfDay(ch.schedule_morning_time || '08:30');
        if (target >= 0 && nowMinutes >= target && nowMinutes < target + 120) {
          const card = buildDailyBriefCard('morning', {
            includeCommitments: Boolean(ch.include_commitments),
            includeCalendar: Boolean(ch.include_calendar),
            includeExpenses: Boolean(ch.include_expenses),
            appUrl: ch.app_url,
          });
          const res = await sendCardToChannel(ch, card);
          if (res.ok) {
            db.prepare('UPDATE notification_channels SET last_morning_sent_date = ? WHERE id = ?').run(todayStr, ch.id);
            sentCount += 1;
          }
        }
      }

      // Evening Wrap-up (fires within a 120-min window after target time, once per day)
      if (ch.schedule_evening_enabled && ch.last_evening_sent_date !== todayStr) {
        const target = parseMinutesOfDay(ch.schedule_evening_time || '18:00');
        if (target >= 0 && nowMinutes >= target && nowMinutes < target + 120) {
          const card = buildDailyBriefCard('evening', {
            includeCommitments: Boolean(ch.include_commitments),
            includeCalendar: Boolean(ch.include_calendar),
            includeExpenses: Boolean(ch.include_expenses),
            appUrl: ch.app_url,
          });
          const res = await sendCardToChannel(ch, card);
          if (res.ok) {
            db.prepare('UPDATE notification_channels SET last_evening_sent_date = ? WHERE id = ?').run(todayStr, ch.id);
            sentCount += 1;
          }
        }
      }

      // Monthly Expense Rollup (fires on 28th or later at morning time, once per month)
      if (ch.schedule_monthly_expense_enabled && now.getDate() >= 28 && ch.last_monthly_sent_month !== monthStr) {
        const target = parseMinutesOfDay(ch.schedule_morning_time || '08:30');
        if (target >= 0 && nowMinutes >= target && nowMinutes < target + 120) {
          const card = buildMonthlyExpenseCard(ch.app_url);
          if (card) {
            const res = await sendCardToChannel(ch, card);
            if (res.ok) {
              db.prepare('UPDATE notification_channels SET last_monthly_sent_month = ? WHERE id = ?').run(
                monthStr,
                ch.id
              );
              sentCount += 1;
            }
          }
        }
      }
    }
  } finally {
    scheduledBusy = false;
  }

  return sentCount;
}

// ============================================================================
// Telegram Interactive Bot (Zero-Public-IP Long Polling for /brief & Buttons)
// ============================================================================

const telegramOffsets = new Map<string, number>();
let telegramPollBusy = false;

async function answerTelegramCallback(botToken: string, callbackQueryId: string, text: string): Promise<void> {
  await fetch(`https://api.telegram.org/bot${botToken}/answerCallbackQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ callback_query_id: callbackQueryId, text }),
    signal: AbortSignal.timeout(8000),
  }).catch(() => {});
}

export async function pollTelegramBotCommands(): Promise<void> {
  if (telegramPollBusy || process.env.DISABLE_TELEGRAM_POLLING === '1') return;

  const channels = db
    .prepare("SELECT * FROM notification_channels WHERE enabled = 1 AND provider = 'telegram'")
    .all() as unknown as NotificationChannelRow[];

  const interactiveChannels = channels
    .map((row) => ({ row, cfg: getChannelConfig(row) }))
    .filter((item) => item.cfg.botToken && item.cfg.chatId && item.cfg.allowCommands !== false);

  if (interactiveChannels.length === 0) return;

  telegramPollBusy = true;
  try {
    // Group by botToken so we never poll the same bot twice
    const byToken = new Map<string, Array<{ row: NotificationChannelRow; cfg: NotificationChannelConfig }>>();
    for (const item of interactiveChannels) {
      const tok = item.cfg.botToken!.trim();
      const arr = byToken.get(tok) || [];
      arr.push(item);
      byToken.set(tok, arr);
    }

    for (const [token, boundChannels] of byToken.entries()) {
      const offset = telegramOffsets.get(token);
      const url = `https://api.telegram.org/bot${token}/getUpdates?timeout=0&limit=10${
        offset !== undefined ? `&offset=${offset}` : ''
      }`;
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) }).catch(() => null);
      if (!res || !res.ok) continue;
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        result?: Array<{
          update_id: number;
          message?: { chat?: { id: number }; text?: string };
          callback_query?: { id: string; message?: { chat?: { id: number } }; data?: string };
        }>;
      } | null;

      if (!data?.ok || !Array.isArray(data.result) || data.result.length === 0) continue;

      // On first boot without an offset, fast-forward past stale historical messages
      if (offset === undefined) {
        const maxId = Math.max(...data.result.map((u) => u.update_id));
        telegramOffsets.set(token, maxId + 1);
        continue;
      }

      for (const upd of data.result) {
        telegramOffsets.set(token, upd.update_id + 1);

        // Handle inline button callback
        if (upd.callback_query?.data) {
          const chatId = String(upd.callback_query.message?.chat?.id || '');
          const matched = boundChannels.find((b) => b.cfg.chatId?.trim() === chatId);
          if (!matched) continue;

          const cbData = upd.callback_query.data;
          if (cbData.startsWith('arc:')) {
            const tid = cbData.slice(4);
            db.prepare('UPDATE threads SET is_archived = 1, is_unread = 0 WHERE id = ?').run(tid);
            await answerTelegramCallback(token, upd.callback_query.id, 'Archived in Daily Mail');
          } else if (cbData.startsWith('snz:')) {
            const tid = cbData.slice(4);
            const tomorrow = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
            db.prepare('UPDATE threads SET snoozed_until = ?, is_unread = 0 WHERE id = ?').run(tomorrow, tid);
            await answerTelegramCallback(token, upd.callback_query.id, 'Snoozed for 24h');
          } else if (cbData.startsWith('done:')) {
            const cid = cbData.slice(5);
            db.prepare("UPDATE commitments SET status = 'done', updated_at = ? WHERE id = ?").run(
              new Date().toISOString(),
              cid
            );
            await answerTelegramCallback(token, upd.callback_query.id, 'Marked commitment done');
          }
          continue;
        }

        // Handle slash commands from authorized chat only
        const text = (upd.message?.text || '').trim();
        const chatId = String(upd.message?.chat?.id || '');
        if (!text.startsWith('/') || !chatId) continue;

        const matched = boundChannels.find((b) => b.cfg.chatId?.trim() === chatId);
        if (!matched) continue;

        const cmd = text.split(/\s+/)[0].toLowerCase().split('@')[0];
        if (cmd === '/brief' || cmd === '/today') {
          const card = buildDailyBriefCard('morning', {
            includeCommitments: Boolean(matched.row.include_commitments),
            includeCalendar: Boolean(matched.row.include_calendar),
            includeExpenses: Boolean(matched.row.include_expenses),
            appUrl: matched.row.app_url,
          });
          card.eventType = 'telegram_cmd';
          await sendCardToChannel(matched.row, card);
        } else if (cmd === '/expenses') {
          const card = buildMonthlyExpenseCard(matched.row.app_url) || {
            eventType: 'telegram_cmd' as const,
            title: '🧾 Monthly Expenses',
            accent: 'blue' as const,
            sections: [{ heading: 'Status', lines: ['No expenses detected yet for this month.'] }],
          };
          card.eventType = 'telegram_cmd';
          await sendCardToChannel(matched.row, card);
        } else if (cmd === '/commitments') {
          const accounts = getActiveAccounts();
          const ids = accounts.map((a) => a.id);
          const lines: string[] = [];
          if (ids.length > 0) {
            const ph = ids.map(() => '?').join(', ');
            const rows = db
              .prepare(
                `SELECT c.*, t.subject as thread_subject
                 FROM commitments c LEFT JOIN threads t ON t.id = c.thread_id
                 WHERE c.account_id IN (${ph}) AND c.status = 'open'
                 ORDER BY c.due_date IS NULL ASC, c.due_date ASC LIMIT 8`
              )
              .all(...ids) as unknown as Array<CommitmentRow & { thread_subject?: string }>;
            for (const r of rows) {
              const c = serializeCommitment(r, r.thread_subject || '');
              const tag = c.direction === 'made_by_me' ? '[I promised]' : '[Waiting on]';
              lines.push(`${tag} ${c.counterpartyName || c.counterpartyEmail}: ${c.summary}`);
            }
          }
          await sendCardToChannel(matched.row, {
            eventType: 'telegram_cmd',
            title: '🎯 Open Commitments Radar',
            accent: 'indigo',
            sections: [{ heading: 'Active Follow-ups', lines: lines.length > 0 ? lines : ['All commitments clear!'] }],
          });
        } else if (cmd === '/help' || cmd === '/start') {
          await sendCardToChannel(matched.row, {
            eventType: 'telegram_cmd',
            title: '🤖 Daily Mail Local Bot Commands',
            accent: 'blue',
            sections: [
              {
                heading: 'Available Commands',
                lines: [
                  '/brief — Send today’s Priority, Commitments & Calendar brief',
                  '/commitments — List open Promises & Waiting-On follow-ups',
                  '/expenses — Current month expenses & Tax/VAT summary',
                ],
              },
            ],
          });
        }
      }
    }
  } finally {
    telegramPollBusy = false;
  }
}
