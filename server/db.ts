import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.ts';

fs.mkdirSync(config.dataDir, { recursive: true });

export const db = new DatabaseSync(config.dbPath);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    provider TEXT NOT NULL,
    auth_type TEXT NOT NULL DEFAULT 'password',
    imap_host TEXT,
    imap_port INTEGER DEFAULT 993,
    imap_secure INTEGER DEFAULT 1,
    smtp_host TEXT,
    smtp_port INTEGER DEFAULT 465,
    smtp_secure INTEGER DEFAULT 1,
    username TEXT,
    encrypted_secret TEXT,
    sync_days INTEGER DEFAULT 30,
    sync_limit INTEGER DEFAULT 50,
    two_way_sync INTEGER DEFAULT 0,
    last_synced_at TEXT,
    sync_status TEXT DEFAULT 'idle',
    sync_error TEXT,
    is_active INTEGER DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS threads (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    participants_json TEXT NOT NULL DEFAULT '[]',
    snippet TEXT NOT NULL DEFAULT '',
    last_message_at TEXT NOT NULL,
    message_count INTEGER NOT NULL DEFAULT 1,
    is_unread INTEGER NOT NULL DEFAULT 1,
    is_starred INTEGER NOT NULL DEFAULT 0,
    is_archived INTEGER NOT NULL DEFAULT 0,
    is_sent_only INTEGER NOT NULL DEFAULT 0,
    snoozed_until TEXT,
    ai_triaged INTEGER NOT NULL DEFAULT 0,
    ai_category TEXT NOT NULL DEFAULT 'priority',
    ai_urgency TEXT NOT NULL DEFAULT 'normal',
    ai_needs_reply INTEGER NOT NULL DEFAULT 0,
    ai_summary TEXT,
    ai_brief_json TEXT DEFAULT '[]',
    ai_action_items_json TEXT DEFAULT '[]',
    ai_dates_json TEXT DEFAULT '[]',
    ai_tags_json TEXT DEFAULT '[]',
    ai_matched_rules_json TEXT DEFAULT '[]',
    ai_draft TEXT,
    ai_intent_chips_json TEXT DEFAULT '[]',
    ai_draft_updated_at TEXT,
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_threads_account_date
    ON threads(account_id, last_message_at DESC);

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    external_uid INTEGER,
    message_id_header TEXT,
    in_reply_to TEXT,
    from_name TEXT NOT NULL DEFAULT '',
    from_email TEXT NOT NULL,
    to_json TEXT NOT NULL DEFAULT '[]',
    cc_json TEXT NOT NULL DEFAULT '[]',
    subject TEXT NOT NULL,
    body_text TEXT NOT NULL,
    body_html TEXT,
    sent_at TEXT NOT NULL,
    is_from_me INTEGER NOT NULL DEFAULT 0,
    attachments_json TEXT NOT NULL DEFAULT '[]',
    FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE,
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_messages_thread_date
    ON messages(thread_id, sent_at ASC);

  CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    message_id UNINDEXED,
    thread_id UNINDEXED,
    account_id UNINDEXED,
    subject,
    from_name,
    from_email,
    body_text
  );

  CREATE TABLE IF NOT EXISTS rules (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    instruction TEXT NOT NULL,
    action_type TEXT NOT NULL DEFAULT 'categorize',
    target_category TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    is_preset INTEGER NOT NULL DEFAULT 0,
    matched_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS profile (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL DEFAULT 'Alex Rivera',
    role_bio TEXT NOT NULL DEFAULT 'Independent product designer & founder in San Francisco',
    writing_style TEXT NOT NULL DEFAULT 'concise',
    sign_off TEXT NOT NULL DEFAULT 'Best,\nAlex',
    custom_facts TEXT NOT NULL DEFAULT 'Timezone: Pacific Time (PT). Available for calls Tue-Thu afternoons. Scheduling link: cal.com/alexrivera',
    learn_from_sent INTEGER NOT NULL DEFAULT 1,
    auto_draft_enabled INTEGER NOT NULL DEFAULT 1,
    auto_triage_enabled INTEGER NOT NULL DEFAULT 1,
    theme TEXT NOT NULL DEFAULT 'light'
  );

  CREATE TABLE IF NOT EXISTS briefings (
    account_id TEXT PRIMARY KEY,
    generated_at TEXT NOT NULL,
    data_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS oauth_apps (
    provider TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    encrypted_client_secret TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ai_config (
    id TEXT PRIMARY KEY,
    base_url TEXT NOT NULL,
    encrypted_api_key TEXT,
    model TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

export interface AccountRow {
  id: string;
  name: string;
  email: string;
  provider: string;
  auth_type: string;
  imap_host: string | null;
  imap_port: number;
  imap_secure: number;
  smtp_host: string | null;
  smtp_port: number;
  smtp_secure: number;
  username: string | null;
  encrypted_secret: string | null;
  sync_days: number;
  sync_limit: number;
  two_way_sync: number;
  last_synced_at: string | null;
  sync_status: string;
  sync_error: string | null;
  is_active: number;
  created_at: string;
}

export interface ThreadRow {
  id: string;
  account_id: string;
  subject: string;
  participants_json: string;
  snippet: string;
  last_message_at: string;
  message_count: number;
  is_unread: number;
  is_starred: number;
  is_archived: number;
  is_sent_only: number;
  snoozed_until: string | null;
  ai_triaged: number;
  ai_category: string;
  ai_urgency: string;
  ai_needs_reply: number;
  ai_summary: string | null;
  ai_brief_json: string;
  ai_action_items_json: string;
  ai_dates_json: string;
  ai_tags_json: string;
  ai_matched_rules_json: string;
  ai_draft: string | null;
  ai_intent_chips_json: string;
  ai_draft_updated_at: string | null;
}

export interface MessageRow {
  id: string;
  thread_id: string;
  account_id: string;
  external_uid: number | null;
  message_id_header: string | null;
  in_reply_to: string | null;
  from_name: string;
  from_email: string;
  to_json: string;
  cc_json: string;
  subject: string;
  body_text: string;
  body_html: string | null;
  sent_at: string;
  is_from_me: number;
  attachments_json: string;
}

export interface RuleRow {
  id: string;
  name: string;
  instruction: string;
  action_type: string;
  target_category: string | null;
  enabled: number;
  is_preset: number;
  matched_count: number;
  created_at: string;
}

export interface ProfileRow {
  id: string;
  display_name: string;
  role_bio: string;
  writing_style: string;
  sign_off: string;
  custom_facts: string;
  learn_from_sent: number;
  auto_draft_enabled: number;
  auto_triage_enabled: number;
  theme: string;
}

export function ensureDefaults(): void {
  const existingProfile = db.prepare('SELECT id FROM profile WHERE id = ?').get('default');
  if (!existingProfile) {
    db.prepare(`
      INSERT INTO profile (
        id, display_name, role_bio, writing_style, sign_off, custom_facts,
        learn_from_sent, auto_draft_enabled, auto_triage_enabled, theme
      ) VALUES (?, ?, ?, ?, ?, ?, 1, 1, 1, 'light')
    `).run(
      'default',
      'Me',
      '',
      'concise',
      'Best,',
      ''
    );
  }

  // Clean up any legacy sample sandbox accounts
  const sampleAccounts = db.prepare("SELECT id FROM accounts WHERE provider = 'sample'").all() as Array<{ id: string }>;
  for (const s of sampleAccounts) {
    db.prepare('DELETE FROM messages_fts WHERE account_id = ?').run(s.id);
    db.prepare('DELETE FROM briefings WHERE account_id = ?').run(s.id);
    db.prepare('DELETE FROM accounts WHERE id = ?').run(s.id);
  }

  // Clean up legacy sample persona ("Alex Rivera") in profile and sync from real account if present
  const prof = db.prepare('SELECT display_name, role_bio FROM profile WHERE id = ?').get('default') as
    | { display_name: string; role_bio: string }
    | undefined;
  if (prof && (prof.display_name === 'Alex Rivera' || prof.role_bio.includes('San Francisco'))) {
    const firstAcc = db
      .prepare('SELECT name FROM accounts ORDER BY created_at ASC LIMIT 1')
      .get() as { name: string } | undefined;
    const rawName = firstAcc?.name?.trim() || 'Me';
    const niceName = rawName ? rawName.charAt(0).toUpperCase() + rawName.slice(1) : 'Me';
    const firstName = niceName.split(' ')[0];
    db.prepare(`
      UPDATE profile
      SET display_name = ?,
          role_bio = '',
          sign_off = ?,
          custom_facts = ''
      WHERE id = 'default'
    `).run(niceName, niceName === 'Me' ? 'Best,' : `Best,\n${firstName}`);
    db.prepare('DELETE FROM briefings').run();
  }

  const ruleCount = (db.prepare('SELECT COUNT(*) as c FROM rules').get() as { c: number }).c;
  if (ruleCount === 0) {
    const now = new Date().toISOString();
    const presets = [
      {
        id: 'rule-promo-archive',
        name: 'Quiet promotional noise',
        instruction: 'Move promotional sales, marketing blasts, and discount offers to Digests and mark them low priority.',
        action_type: 'categorize',
        target_category: 'digest',
        enabled: 1,
        is_preset: 1,
      },
      {
        id: 'rule-receipts-bills',
        name: 'Track receipts & bills',
        instruction: 'Identify invoices, receipts, utility bills, and travel bookings; extract amounts and due dates clearly.',
        action_type: 'extract',
        target_category: 'digest',
        enabled: 1,
        is_preset: 1,
      },
      {
        id: 'rule-deadlines-star',
        name: 'Surface urgent deadlines',
        instruction: 'Highlight and star personal or client emails with explicit deadlines within the next 7 days.',
        action_type: 'star',
        target_category: 'priority',
        enabled: 1,
        is_preset: 1,
      },
    ];
    const stmt = db.prepare(`
      INSERT INTO rules (id, name, instruction, action_type, target_category, enabled, is_preset, matched_count, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
    `);
    for (const r of presets) {
      stmt.run(r.id, r.name, r.instruction, r.action_type, r.target_category, r.enabled, r.is_preset, now);
    }
  }
}

export function indexMessageFts(msg: {
  id: string;
  thread_id: string;
  account_id: string;
  subject: string;
  from_name: string;
  from_email: string;
  body_text: string;
}): void {
  db.prepare('DELETE FROM messages_fts WHERE message_id = ?').run(msg.id);
  db.prepare(`
    INSERT INTO messages_fts (message_id, thread_id, account_id, subject, from_name, from_email, body_text)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(msg.id, msg.thread_id, msg.account_id, msg.subject, msg.from_name, msg.from_email, msg.body_text);
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function serializeAccount(row: AccountRow) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    provider: row.provider,
    authType: row.auth_type,
    imapHost: row.imap_host,
    imapPort: row.imap_port,
    imapSecure: Boolean(row.imap_secure),
    smtpHost: row.smtp_host,
    smtpPort: row.smtp_port,
    smtpSecure: Boolean(row.smtp_secure),
    username: row.username,
    syncDays: row.sync_days,
    syncLimit: row.sync_limit,
    twoWaySync: Boolean(row.two_way_sync),
    lastSyncedAt: row.last_synced_at,
    syncStatus: row.sync_status,
    syncError: row.sync_error,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
  };
}

export function serializeThread(row: ThreadRow) {
  return {
    id: row.id,
    accountId: row.account_id,
    subject: row.subject,
    participants: safeJsonParse<Array<{ name: string; email: string }>>(row.participants_json, []),
    snippet: row.snippet,
    lastMessageAt: row.last_message_at,
    messageCount: row.message_count,
    isUnread: Boolean(row.is_unread),
    isStarred: Boolean(row.is_starred),
    isArchived: Boolean(row.is_archived),
    isSentOnly: Boolean(row.is_sent_only),
    snoozedUntil: row.snoozed_until,
    aiTriaged: Boolean(row.ai_triaged),
    aiCategory: row.ai_category as 'priority' | 'waiting' | 'fyi' | 'digest',
    aiUrgency: row.ai_urgency as 'high' | 'normal' | 'low',
    aiNeedsReply: Boolean(row.ai_needs_reply),
    aiSummary: row.ai_summary,
    aiBrief: safeJsonParse<string[]>(row.ai_brief_json, []),
    aiActionItems: safeJsonParse<Array<{ id: string; text: string; dueDate?: string; done: boolean }>>(
      row.ai_action_items_json,
      []
    ),
    aiDates: safeJsonParse<Array<{ label: string; date: string; type?: string }>>(row.ai_dates_json, []),
    aiTags: safeJsonParse<string[]>(row.ai_tags_json, []),
    aiMatchedRules: safeJsonParse<Array<{ ruleId: string; ruleName: string; action: string }>>(
      row.ai_matched_rules_json,
      []
    ),
    aiDraft: row.ai_draft,
    aiIntentChips: safeJsonParse<string[]>(row.ai_intent_chips_json, []),
    aiDraftUpdatedAt: row.ai_draft_updated_at,
  };
}

export function serializeMessage(row: MessageRow) {
  return {
    id: row.id,
    threadId: row.thread_id,
    accountId: row.account_id,
    externalUid: row.external_uid,
    messageIdHeader: row.message_id_header,
    inReplyTo: row.in_reply_to,
    fromName: row.from_name,
    fromEmail: row.from_email,
    to: safeJsonParse<Array<{ name: string; email: string }>>(row.to_json, []),
    cc: safeJsonParse<Array<{ name: string; email: string }>>(row.cc_json, []),
    subject: row.subject,
    bodyText: row.body_text,
    bodyHtml: row.body_html,
    sentAt: row.sent_at,
    isFromMe: Boolean(row.is_from_me),
    attachments: safeJsonParse<Array<{ filename: string; contentType: string; size: number }>>(
      row.attachments_json,
      []
    ),
  };
}

export function serializeRule(row: RuleRow) {
  return {
    id: row.id,
    name: row.name,
    instruction: row.instruction,
    actionType: row.action_type,
    targetCategory: row.target_category,
    enabled: Boolean(row.enabled),
    isPreset: Boolean(row.is_preset),
    matchedCount: row.matched_count,
    createdAt: row.created_at,
  };
}

export function serializeProfile(row: ProfileRow) {
  return {
    displayName: row.display_name,
    roleBio: row.role_bio,
    writingStyle: row.writing_style as 'concise' | 'warm' | 'direct' | 'formal',
    signOff: row.sign_off,
    customFacts: row.custom_facts,
    learnFromSent: Boolean(row.learn_from_sent),
    autoDraftEnabled: Boolean(row.auto_draft_enabled),
    autoTriageEnabled: Boolean(row.auto_triage_enabled),
    theme: row.theme as 'system' | 'light' | 'dark',
  };
}
