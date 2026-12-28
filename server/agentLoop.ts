import crypto from 'node:crypto';
import {
  db,
  safeJsonParse,
  serializeCommitment,
  type CommitmentRow,
  type MessageRow,
  type RuleRow,
  type ThreadRow,
} from './db.ts';
import {
  parseJsonLoose,
  runAiChat,
  type AskInboxAction,
  type ChatMessage,
} from './aiEngine.ts';
import {
  listNotificationChannels,
  resolveNotificationChannel,
  sendBriefNowToChannel,
  sendCustomImMessage,
  type NotificationProvider,
} from './notificationService.ts';
import { computeFreeSlots, getUpcomingCalendarEvents } from './calendarService.ts';
import { listExpenses } from './expenseService.ts';
import {
  forgetMemoriesMatching,
  listMemories,
  recallMemoriesForQuery,
  saveMemoryItem,
  type MemoryCategory,
  type SerializedMemory,
} from './memoryService.ts';
import { syncThreadFlagToServerIfEnabled } from './mailService.ts';

export type BatchEmailActionType =
  | 'trash'
  | 'archive'
  | 'mark_read'
  | 'mark_unread'
  | 'star'
  | 'snooze'
  | 'label';

export interface AgentStepEvent {
  step: number;
  maxSteps: number;
  phase: 'thinking' | 'tool' | 'done';
  tool?: string;
  label: string;
  summary?: string;
  ms?: number;
}

export interface AgentBatchProposalItem {
  threadId: string;
  subject: string;
  fromName: string;
  fromEmail: string;
  date: string;
  category: string;
  isUnread: boolean;
  hasUnsubscribe: boolean;
  selected: boolean;
  reason: string;
}

export interface AgentBatchProposal {
  id: string;
  action: BatchEmailActionType;
  title: string;
  labelName?: string | null;
  snoozeHours?: number | null;
  suggestMuteSenders?: boolean;
  items: AgentBatchProposalItem[];
}

export interface AgentRunResult {
  answer: string;
  citations: Array<{
    refIndex: number;
    threadId: string;
    subject: string;
    fromName: string;
    sentAt: string;
    excerpt: string;
  }>;
  action?: AskInboxAction | null;
  proposal?: AgentBatchProposal | null;
  usedMemories?: SerializedMemory[];
  steps: AgentStepEvent[];
  aborted?: boolean;
}

export interface AgentHistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AgentRunOptions {
  accountId: string;
  question: string;
  history?: AgentHistoryTurn[];
  maxSteps?: number;
  signal?: AbortSignal;
  onStep?: (ev: AgentStepEvent) => void;
}

const DEFAULT_MAX_STEPS = Math.max(5, Math.min(60, Number(process.env.AGENT_MAX_STEPS || 40)));
const VALID_PROVIDERS: NotificationProvider[] = ['feishu', 'slack', 'teams', 'telegram'];
const VALID_BATCH_ACTIONS: BatchEmailActionType[] = [
  'trash',
  'archive',
  'mark_read',
  'mark_unread',
  'star',
  'snooze',
  'label',
];

function inferProvider(raw: unknown, fallbackText = ''): NotificationProvider | null {
  const s = `${String(raw || '')} ${fallbackText}`.toLowerCase();
  if (/飞书|feishu|lark/.test(s)) return 'feishu';
  if (/slack/.test(s)) return 'slack';
  if (/teams/.test(s)) return 'teams';
  if (/telegram|\btg\b|电报/.test(s)) return 'telegram';
  return null;
}

function getProviderDisplayName(p: NotificationProvider | null | undefined, isZh: boolean): string {
  if (p === 'feishu') return isZh ? '飞书' : 'Feishu';
  if (p === 'slack') return 'Slack';
  if (p === 'teams') return 'Microsoft Teams';
  if (p === 'telegram') return 'Telegram';
  return isZh ? 'IM 通道' : 'IM channel';
}

function getActiveAccountIds(accountId: string): string[] {
  if (accountId && accountId !== 'all') return [accountId];
  const rows = db.prepare('SELECT id FROM accounts WHERE is_active = 1').all() as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

// ============================================================================
// Tool Implementations (Read / Immediate Act / Human-in-the-Loop Proposal)
// ============================================================================

interface ToolContext {
  accountId: string;
  question: string;
  isZh: boolean;
  seenThreads: Map<
    string,
    { threadId: string; subject: string; fromName: string; fromEmail: string; sentAt: string; snippet: string }
  >;
  readThreadIds: Set<string>;
  lastAction: AskInboxAction | null;
  proposal: AgentBatchProposal | null;
}

function toolSearchEmails(args: Record<string, unknown>, ctx: ToolContext): { summary: string; data: unknown } {
  const accountIds = getActiveAccountIds(ctx.accountId);
  if (accountIds.length === 0) {
    return { summary: 'No active mailbox connected', data: { total: 0, emails: [] } };
  }

  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const sender = typeof args.sender === 'string' ? args.sender.trim().toLowerCase() : '';
  const category = typeof args.category === 'string' ? args.category.trim().toLowerCase() : '';
  const unreadOnly = Boolean(args.unreadOnly);
  const hasAttachment = Boolean(args.hasAttachment);
  const hasUnsubscribe = Boolean(args.hasUnsubscribe);
  const includeArchived = Boolean(args.includeArchived);
  const limit = Math.max(1, Math.min(80, Number(args.limit) || 50));
  const offset = Math.max(0, Number(args.offset) || 0);

  const ph = accountIds.map(() => '?').join(', ');
  const where: string[] = [`t.account_id IN (${ph})`, 't.is_trashed = 0', 't.is_spam = 0'];
  const params: Array<string | number> = [...accountIds];

  if (!includeArchived) where.push('t.is_archived = 0');
  if (unreadOnly) where.push('t.is_unread = 1');
  if (category && ['priority', 'waiting', 'fyi', 'digest'].includes(category)) {
    where.push('t.ai_category = ?');
    params.push(category);
  }
  if (sender) {
    where.push('(LOWER(t.participants_json) LIKE ? OR EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND (LOWER(m.from_email) LIKE ? OR LOWER(m.from_name) LIKE ?)))');
    const like = `%${sender}%`;
    params.push(like, like, like);
  }
  if (hasAttachment) {
    where.push('EXISTS (SELECT 1 FROM attachments a WHERE a.thread_id = t.id AND a.is_inline = 0)');
  }
  if (hasUnsubscribe) {
    where.push("EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.list_unsubscribe IS NOT NULL AND m.list_unsubscribe != '')");
  }
  if (query) {
    // Support both FTS5 (ASCII) and LIKE (Unicode / Chinese)
    const tokens = query
      .replace(/[^\p{L}\p{N}\s@.-]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2)
      .slice(0, 5);
    if (tokens.length > 0) {
      const orClauses: string[] = [];
      for (const tok of tokens) {
        orClauses.push(
          '(t.subject LIKE ? OR t.snippet LIKE ? OR COALESCE(t.ai_summary, "") LIKE ? OR t.participants_json LIKE ? OR EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.body_text LIKE ?))'
        );
        const like = `%${tok}%`;
        params.push(like, like, like, like, like);
      }
      where.push(`(${orClauses.join(' OR ')})`);
    }
  }

  const whereSql = where.join(' AND ');
  const totalRow = db
    .prepare(`SELECT COUNT(*) as c FROM threads t WHERE ${whereSql}`)
    .get(...params) as { c: number };

  const rows = db
    .prepare(
      `SELECT t.*,
              EXISTS(SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.list_unsubscribe IS NOT NULL AND m.list_unsubscribe != '') as has_unsub,
              (SELECT COUNT(*) FROM attachments a WHERE a.thread_id = t.id AND a.is_inline = 0) as att_count
       FROM threads t
       WHERE ${whereSql}
       ORDER BY t.last_message_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset) as unknown as Array<ThreadRow & { has_unsub: number; att_count: number }>;

  const emails = rows.map((r) => {
    const parts = safeJsonParse<Array<{ name: string; email: string }>>(r.participants_json, []);
    const fromName = parts[0]?.name || parts[0]?.email || 'Unknown';
    const fromEmail = parts[0]?.email || '';
    const summary = (r.ai_summary || r.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 72);
    ctx.seenThreads.set(r.id, {
      threadId: r.id,
      subject: r.subject,
      fromName,
      fromEmail,
      sentAt: r.last_message_at,
      snippet: summary,
    });
    const flags = [
      r.ai_category,
      r.is_unread ? 'unread' : 'read',
      r.has_unsub ? 'unsub' : '',
      r.att_count > 0 ? `att:${r.att_count}` : '',
    ]
      .filter(Boolean)
      .join(',');
    const senderShort = fromName.slice(0, 28);
    return `${r.id} | ${r.last_message_at.slice(5, 10)} | ${flags} | ${senderShort} | ${r.subject.slice(0, 68)} | ${summary}`;
  });

  return {
    summary: `Found ${emails.length} of ${totalRow.c} emails`,
    data: {
      totalMatching: totalRow.c,
      offset,
      returned: emails.length,
      hasMore: offset + emails.length < totalRow.c,
      format: 'threadId | MM-DD | flags | sender | subject | summary',
      ...(emails.length === 0 && (query || sender)
        ? { hint: '0 matches for this narrow filter. Try search_emails with {"limit": 50} to see recent emails.' }
        : {}),
      rows: emails,
    },
  };
}

function toolReadThreads(args: Record<string, unknown>, ctx: ToolContext): { summary: string; data: unknown } {
  const rawIds = Array.isArray(args.threadIds)
    ? args.threadIds.map((x) => String(x || '').trim()).filter(Boolean)
    : typeof args.threadId === 'string' && args.threadId.trim()
      ? [args.threadId.trim()]
      : [];
  const ids = rawIds.slice(0, 6);
  if (ids.length === 0) {
    return { summary: 'No threadIds provided', data: { error: 'Pass threadIds array (up to 6)' } };
  }

  const out: Array<Record<string, unknown>> = [];
  for (const tid of ids) {
    const tRow = db.prepare('SELECT * FROM threads WHERE id = ?').get(tid) as unknown as ThreadRow | undefined;
    if (!tRow) continue;
    const msgs = db
      .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY sent_at ASC')
      .all(tid) as unknown as MessageRow[];
    const picked = msgs.length <= 4 ? msgs : [msgs[0], ...msgs.slice(-3)];
    const atts = db
      .prepare('SELECT filename, content_type, ai_summary FROM attachments WHERE thread_id = ? AND is_inline = 0')
      .all(tid) as Array<{ filename: string; content_type: string; ai_summary: string | null }>;

    const parts = safeJsonParse<Array<{ name: string; email: string }>>(tRow.participants_json, []);
    ctx.readThreadIds.add(tid);
    ctx.seenThreads.set(tid, {
      threadId: tid,
      subject: tRow.subject,
      fromName: parts[0]?.name || msgs[0]?.from_name || '',
      fromEmail: parts[0]?.email || msgs[0]?.from_email || '',
      sentAt: tRow.last_message_at,
      snippet: (tRow.ai_summary || tRow.snippet || '').slice(0, 140),
    });

    out.push({
      threadId: tid,
      subject: tRow.subject,
      category: tRow.ai_category,
      isArchived: Boolean(tRow.is_archived),
      isUnread: Boolean(tRow.is_unread),
      hasUnsubscribeHeader: msgs.some((m) => Boolean(m.list_unsubscribe)),
      messages: picked.map((m) => ({
        from: `${m.from_name} <${m.from_email}>`,
        isFromMe: Boolean(m.is_from_me),
        date: m.sent_at.slice(0, 16),
        body: m.body_text.replace(/\s+/g, ' ').trim().slice(0, 1000),
      })),
      attachments: atts.map((a) => ({
        filename: a.filename,
        summary: a.ai_summary ? a.ai_summary.slice(0, 450) : null,
      })),
    });
  }

  return {
    summary: `Read ${out.length} thread${out.length === 1 ? '' : 's'} in detail`,
    data: { threads: out },
  };
}

function toolListCommitments(args: Record<string, unknown>, ctx: ToolContext): { summary: string; data: unknown } {
  const accountIds = getActiveAccountIds(ctx.accountId);
  if (accountIds.length === 0) return { summary: 'No accounts', data: { commitments: [] } };
  const ph = accountIds.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT c.*, t.subject as thread_subject
       FROM commitments c LEFT JOIN threads t ON t.id = c.thread_id
       WHERE c.account_id IN (${ph}) AND c.status = 'open'
       ORDER BY c.due_date IS NULL ASC, c.due_date ASC LIMIT 25`
    )
    .all(...accountIds) as unknown as Array<CommitmentRow & { thread_subject?: string }>;

  let items = rows.map((r) => serializeCommitment(r, r.thread_subject || ''));
  if (args.direction === 'made_by_me' || args.direction === 'waiting_on_them') {
    items = items.filter((i) => i.direction === args.direction);
  }
  if (args.overdueOnly) {
    items = items.filter((i) => i.isOverdue);
  }

  return {
    summary: `Found ${items.length} open commitments`,
    data: {
      commitments: items.map((c) => ({
        id: c.id,
        threadId: c.threadId,
        direction: c.direction,
        counterparty: c.counterpartyName || c.counterpartyEmail,
        summary: c.summary,
        dueDate: c.dueDate,
        isOverdue: c.isOverdue,
        daysOverdue: c.daysOverdue,
      })),
    },
  };
}

function toolListExpenses(args: Record<string, unknown>, ctx: ToolContext): { summary: string; data: unknown } {
  const accountIds = getActiveAccountIds(ctx.accountId);
  const month = typeof args.month === 'string' && /^\d{4}-\d{2}$/.test(args.month) ? args.month : undefined;
  let all = accountIds.flatMap((aid) => listExpenses(aid, month));
  if (typeof args.category === 'string' && args.category.trim()) {
    const cat = args.category.trim().toLowerCase();
    all = all.filter((e) => e.category.toLowerCase().includes(cat));
  }
  return {
    summary: `Found ${all.length} expense records`,
    data: {
      count: all.length,
      expenses: all.slice(0, 30).map((e) => ({
        id: e.id,
        threadId: e.threadId,
        merchant: e.merchant,
        category: e.category,
        amount: e.amount,
        netAmount: e.netAmount,
        taxAmount: e.taxAmount,
        taxRate: e.taxRate,
        currency: e.currency,
        date: e.expenseDate,
      })),
    },
  };
}

function toolGetCalendar(args: Record<string, unknown>): { summary: string; data: unknown } {
  const days = Math.max(1, Math.min(14, Number(args.days) || 5));
  const events = getUpcomingCalendarEvents(days).slice(0, 15);
  const avail = computeFreeSlots({ daysAhead: days, durationMin: 30 });
  return {
    summary: `${events.length} upcoming events, ${avail.freeSlots.length} open windows`,
    data: {
      events: events.map((e) => ({ summary: e.summary, startAt: e.startAt, endAt: e.endAt, location: e.location })),
      freeSlots: avail.freeSlots.slice(0, 8).map((s) => `${s.dayLabel} ${s.timeRange}`),
    },
  };
}

function toolListImChannels(): { summary: string; data: unknown } {
  const channels = listNotificationChannels();
  return {
    summary: `${channels.filter((c) => c.enabled).length} active IM channels`,
    data: {
      channels: channels.map((c) => ({
        id: c.id,
        name: c.name,
        provider: c.provider,
        enabled: c.enabled,
      })),
    },
  };
}

function toolListRules(): { summary: string; data: unknown } {
  const rows = db.prepare('SELECT * FROM rules ORDER BY created_at DESC LIMIT 30').all() as unknown as RuleRow[];
  const labelNames = new Map(
    (db.prepare('SELECT id, name FROM labels').all() as Array<{ id: string; name: string }>).map((l) => [l.id, l.name])
  );
  return {
    summary: `${rows.length} rules`,
    data: {
      rules: rows.map((r) => ({
        id: r.id,
        name: r.name,
        actionType: r.action_type,
        targetLabelId: r.target_label_id || null,
        targetLabelName: r.target_label_id ? labelNames.get(r.target_label_id) || null : null,
        targetLabelMissing: r.action_type === 'label' && (!r.target_label_id || !labelNames.has(r.target_label_id)),
        instruction: r.instruction,
        enabled: Boolean(r.enabled),
      })),
    },
  };
}

function toolListLabels(): { summary: string; data: unknown } {
  const rows = db.prepare('SELECT id, name, color FROM labels ORDER BY name ASC').all() as Array<{
    id: string;
    name: string;
    color: string;
  }>;
  return { summary: `${rows.length} labels`, data: { labels: rows } };
}

async function toolSendImMessage(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<{ summary: string; data: unknown }> {
  const provider = inferProvider(args.provider, `${String(args.channelName || '')} ${ctx.question}`);
  const channelId = typeof args.channelId === 'string' && args.channelId.trim() ? args.channelId.trim() : null;
  const channel = resolveNotificationChannel({ channelId, provider });

  if (!channel) {
    const pName = getProviderDisplayName(provider, ctx.isZh);
    ctx.lastAction = {
      type: 'setup_channel',
      ok: false,
      provider,
      error: ctx.isZh ? `未配置 ${pName} 通道` : `${pName} channel not connected`,
    };
    return {
      summary: `${pName} channel not connected`,
      data: { ok: false, missingChannel: true, provider, message: `No active ${pName} channel connected yet.` },
    };
  }

  const msg = String(args.message || '').trim() || 'Hello from Daily Mail!';
  const title =
    String(args.title || '').trim() || (ctx.isZh ? 'Daily Mail · 助手消息' : 'Daily Mail · Assistant Message');
  const lines = msg
    .split(/\n+/)
    .map((l) => l.replace(/^[-•*]\s*/, '').trim())
    .filter(Boolean);

  const sent = await sendCustomImMessage({
    channelId: channel.id,
    title,
    lines: lines.length > 0 ? lines : [msg],
  });

  ctx.lastAction = {
    type: 'send_message',
    ok: sent.ok,
    provider: channel.provider,
    channelName: channel.name,
    messagePreview: msg,
    error: sent.error,
  };

  return {
    summary: sent.ok ? `Sent message to ${channel.name}` : `Delivery failed: ${sent.error}`,
    data: { ok: sent.ok, channelName: channel.name, provider: channel.provider, error: sent.error },
  };
}

async function toolSendImBrief(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<{ summary: string; data: unknown }> {
  const provider = inferProvider(args.provider, ctx.question);
  const channelId = typeof args.channelId === 'string' && args.channelId.trim() ? args.channelId.trim() : null;
  const channel = resolveNotificationChannel({ channelId, provider });
  const kind = args.kind === 'evening' ? 'evening' : 'morning';

  if (!channel) {
    const pName = getProviderDisplayName(provider, ctx.isZh);
    ctx.lastAction = {
      type: 'setup_channel',
      ok: false,
      provider,
      error: ctx.isZh ? `未配置 ${pName} 通道` : `${pName} channel not connected`,
    };
    return {
      summary: `${pName} channel not connected`,
      data: { ok: false, missingChannel: true, provider },
    };
  }

  const sent = await sendBriefNowToChannel(channel.id, kind);
  ctx.lastAction = {
    type: 'send_brief',
    ok: sent.ok,
    provider: channel.provider,
    channelName: channel.name,
    error: sent.error,
  };

  return {
    summary: sent.ok ? `Sent ${kind} brief to ${channel.name}` : `Brief failed: ${sent.error}`,
    data: { ok: sent.ok, channelName: channel.name, provider: channel.provider, kind, error: sent.error },
  };
}

function toolCreateRule(args: Record<string, unknown>, ctx: ToolContext): { summary: string; data: unknown } {
  const actionType = ['notify', 'categorize', 'archive', 'star', 'highlight', 'extract', 'label'].includes(
    String(args.actionType || '')
  )
    ? String(args.actionType)
    : 'notify';
  const provider = actionType === 'notify' ? inferProvider(args.provider, ctx.question) : null;
  const channelId = typeof args.notifyChannelId === 'string' && args.notifyChannelId.trim() ? args.notifyChannelId.trim() : null;
  const matchedChannel =
    actionType === 'notify' ? resolveNotificationChannel({ channelId, provider }) : null;

  let matchedLabel: { id: string; name: string } | null = null;
  if (actionType === 'label') {
    const reqLabelId = typeof args.targetLabelId === 'string' ? args.targetLabelId.trim() : '';
    const reqLabelName = typeof args.labelName === 'string' ? args.labelName.trim() : '';
    if (reqLabelId) {
      matchedLabel =
        (db.prepare('SELECT id, name FROM labels WHERE id = ?').get(reqLabelId) as
          | { id: string; name: string }
          | undefined) || null;
    } else if (reqLabelName) {
      matchedLabel =
        (db.prepare('SELECT id, name FROM labels WHERE lower(name) = lower(?)').get(reqLabelName) as
          | { id: string; name: string }
          | undefined) || null;
    }
    if (!matchedLabel) {
      return {
        summary: 'Target label not found',
        data: { ok: false, error: 'Select an existing Daily Mail label before creating an Apply label rule.' },
      };
    }
  }

  const pName = matchedChannel ? matchedChannel.name : getProviderDisplayName(provider, ctx.isZh);
  const name =
    String(args.name || '').trim().slice(0, 80) ||
    (matchedLabel
      ? ctx.isZh
        ? `自动打标 → ${matchedLabel.name}`
        : `Apply label → ${matchedLabel.name}`
      : ctx.isZh
        ? `自定义规则 → ${pName}`
        : `Custom rule → ${pName}`);
  const instruction = String(args.instruction || ctx.question).trim().slice(0, 400);
  const targetCategory =
    actionType === 'categorize' && ['priority', 'fyi', 'digest'].includes(String(args.targetCategory || ''))
      ? String(args.targetCategory)
      : null;

  const id = `rule-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO rules (id, name, instruction, action_type, target_category, notify_channel_id, target_label_id, enabled, is_preset, matched_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 0, ?)`
  ).run(
    id,
    name,
    instruction,
    actionType,
    targetCategory,
    matchedChannel ? matchedChannel.id : null,
    matchedLabel ? matchedLabel.id : null,
    now
  );

  const missingChannel = actionType === 'notify' && !matchedChannel;
  ctx.lastAction = {
    type: 'create_rule',
    ok: true,
    provider: matchedChannel?.provider || provider,
    channelName: matchedChannel?.name || null,
    ruleId: id,
    ruleName: name,
    instruction,
    error: missingChannel
      ? ctx.isZh
        ? `待连接 ${pName} 通道`
        : `Connect ${pName} in Settings to deliver alerts`
      : undefined,
  };

  return {
    summary: `Created rule "${name}"`,
    data: {
      ok: true,
      ruleId: id,
      ruleName: name,
      actionType,
      channelName: matchedChannel?.name || null,
      missingChannel,
    },
  };
}

function toolProposeBatchEmailAction(
  args: Record<string, unknown>,
  ctx: ToolContext
): { summary: string; data: unknown } {
  const rawAction = String(args.action || 'archive').toLowerCase() as BatchEmailActionType;
  const action: BatchEmailActionType = VALID_BATCH_ACTIONS.includes(rawAction) ? rawAction : 'archive';
  const rawItems = Array.isArray(args.items) ? args.items : [];

  const enriched: AgentBatchProposalItem[] = [];
  const seenIds = new Set<string>();

  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const tid = String(obj.threadId || '').trim();
    if (!tid || seenIds.has(tid)) continue;

    const row = db
      .prepare(
        `SELECT t.*,
                EXISTS(SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.list_unsubscribe IS NOT NULL AND m.list_unsubscribe != '') as has_unsub
         FROM threads t
         WHERE t.id = ? AND t.is_trashed = 0`
      )
      .get(tid) as unknown as (ThreadRow & { has_unsub: number }) | undefined;
    if (!row) continue;

    seenIds.add(tid);
    const parts = safeJsonParse<Array<{ name: string; email: string }>>(row.participants_json, []);
    const fromName = parts[0]?.name || parts[0]?.email || 'Unknown';
    const fromEmail = parts[0]?.email || '';

    ctx.seenThreads.set(tid, {
      threadId: tid,
      subject: row.subject,
      fromName,
      fromEmail,
      sentAt: row.last_message_at,
      snippet: (row.ai_summary || row.snippet || '').slice(0, 140),
    });

    enriched.push({
      threadId: tid,
      subject: row.subject,
      fromName,
      fromEmail,
      date: row.last_message_at.slice(0, 10),
      category: row.ai_category,
      isUnread: Boolean(row.is_unread),
      hasUnsubscribe: Boolean(row.has_unsub),
      selected: obj.selected !== false,
      reason: String(obj.reason || '').trim().slice(0, 140),
    });
  }

  // Sort selected (high-confidence) items first, borderline/unchecked items after
  enriched.sort((a, b) => Number(b.selected) - Number(a.selected));

  const defaultTitles: Record<BatchEmailActionType, string> = {
    trash: ctx.isZh ? '确认移入回收站' : 'Review & Move to Trash',
    archive: ctx.isZh ? '确认批量归档' : 'Review & Archive Emails',
    mark_read: ctx.isZh ? '确认批量标为已读' : 'Review & Mark as Read',
    mark_unread: ctx.isZh ? '确认批量标为未读' : 'Review & Mark as Unread',
    star: ctx.isZh ? '确认批量标星' : 'Review & Star Emails',
    snooze: ctx.isZh ? '确认批量延后处理' : 'Review & Snooze Emails',
    label: ctx.isZh ? '确认批量打标签' : 'Review & Apply Label',
  };

  const proposal: AgentBatchProposal = {
    id: `prop-${crypto.randomUUID().slice(0, 10)}`,
    action,
    title: String(args.title || '').trim().slice(0, 80) || defaultTitles[action],
    labelName: typeof args.labelName === 'string' && args.labelName.trim() ? args.labelName.trim().slice(0, 40) : null,
    snoozeHours:
      action === 'snooze' ? Math.max(1, Math.min(24 * 14, Number(args.snoozeHours) || 18)) : null,
    suggestMuteSenders: Boolean(args.suggestMuteSenders ?? (action === 'trash' || action === 'archive')),
    items: enriched,
  };

  ctx.proposal = proposal;
  const selectedCount = enriched.filter((i) => i.selected).length;

  return {
    summary: `Staged ${action} checklist (${selectedCount}/${enriched.length} pre-selected)`,
    data: {
      ok: true,
      proposalId: proposal.id,
      action,
      totalItems: enriched.length,
      selectedCount,
      keptUncheckedCount: enriched.length - selectedCount,
      note: `Interactive checkable confirmation card is now shown to the user with EXACTLY ${selectedCount} pre-selected and ${enriched.length - selectedCount} unchecked items. In your final answer, write ONLY 1-2 brief sentences citing ${selectedCount} selected items — do NOT repeat the email list or draw a Markdown table.`,
    },
  };
}

// ============================================================================
// Main 40-Step ReAct Agent Loop
// ============================================================================

function defaultToolStatusLabel(toolName: string, isZh: boolean): string {
  const enMap: Record<string, string> = {
    search_emails: 'Scanning inbox emails...',
    read_threads: 'Reading email details...',
    list_commitments: 'Checking follow-ups & commitments...',
    list_expenses: 'Checking expenses & receipts...',
    get_calendar_availability: 'Checking calendar availability...',
    list_im_channels: 'Checking connected IM channels...',
    list_rules: 'Checking automation rules...',
    list_labels: 'Checking labels...',
    send_im_message: 'Sending IM notification...',
    send_im_brief: 'Sending daily brief...',
    create_rule: 'Creating automation rule...',
    propose_batch_email_action: 'Preparing review checklist...',
    save_memory: 'Saving personal memory...',
    forget_memory: 'Removing memory...',
    list_memories: 'Checking saved memories...',
  };
  const zhMap: Record<string, string> = {
    search_emails: '正在扫描收件箱邮件…',
    read_threads: '正在阅读邮件详情…',
    list_commitments: '正在查看待办与跟进事项…',
    list_expenses: '正在查看报销与发票记录…',
    get_calendar_availability: '正在查看日程空闲时间…',
    list_im_channels: '正在检查已连接的 IM 通道…',
    list_rules: '正在查看自动化规则…',
    list_labels: '正在查看邮件标签…',
    send_im_message: '正在发送 IM 通知…',
    send_im_brief: '正在发送每日简报…',
    create_rule: '正在创建自动化规则…',
    propose_batch_email_action: '正在生成待确认清单…',
    save_memory: '正在保存个人记忆…',
    forget_memory: '正在删除指定记忆…',
    list_memories: '正在查看已保存的记忆…',
  };
  if (isZh) return zhMap[toolName] || `调用工具 ${toolName}`;
  return enMap[toolName] || `Running ${toolName}...`;
}

function compactHistory(messages: ChatMessage[]): ChatMessage[] {
  // Keep system + original user prompt + last 8 turns verbatim; compact older tool observations
  if (messages.length <= 12) return messages;
  const head = messages.slice(0, 2);
  const tail = messages.slice(-8);
  const middle = messages.slice(2, -8).map((m) => {
    if (m.role === 'user' && typeof m.content === 'string' && m.content.length > 520) {
      return { ...m, content: `${m.content.slice(0, 480)}… [compacted earlier observation]` };
    }
    return m;
  });
  return [...head, ...middle, ...tail];
}

export async function runEmailAgentLoop(options: AgentRunOptions): Promise<AgentRunResult> {
  const maxSteps = Math.max(5, Math.min(60, options.maxSteps ?? DEFAULT_MAX_STEPS));
  const isZh = /[\u4e00-\u9fff]/.test(options.question);
  const todayStr = new Date().toISOString().slice(0, 10);

  const ctx: ToolContext = {
    accountId: options.accountId || 'all',
    question: options.question,
    isZh,
    seenThreads: new Map(),
    readThreadIds: new Set(),
    lastAction: null,
    proposal: null,
  };

  const steps: AgentStepEvent[] = [];
  const emit = (ev: AgentStepEvent) => {
    steps.push(ev);
    options.onStep?.(ev);
  };

  const connectedChannels = listNotificationChannels().filter((c) => c.enabled);
  const channelsOverview =
    connectedChannels.length > 0
      ? connectedChannels.map((c) => `${c.name} (id=${c.id}, provider=${c.provider})`).join('; ')
      : 'none connected';

  const { usedMemories: recalledMemories, promptBlock: memoryPromptBlock } = recallMemoriesForQuery(
    options.question,
    6
  );
  const touchedMemories: SerializedMemory[] = [...recalledMemories];

  const languageDirective = isZh
    ? 'Write ALL user-facing fields ("status", "answer", "title", "reason", "message") in Simplified Chinese to match the user.'
    : 'Write ALL user-facing fields ("status", "answer", "title", "reason", "message") strictly in the SAME language as the user\'s message (e.g., English). Never output Chinese or another language unless the user writes in it.';

  const systemPrompt = `You are Daily Mail's local autonomous Email Agent (running 100% locally on Tiiny AI hardware). Today is ${todayStr}.
Connected IM channels: ${channelsOverview}.${memoryPromptBlock}

You solve the user's request by calling tools step by step (up to ${maxSteps} steps), then returning a clear, concise final answer.
LANGUAGE RULE: ${languageDirective}

Available Tools (call ONE tool per step):
1. search_emails — args: {"query"?: string, "category"?: "priority"|"waiting"|"fyi"|"digest", "sender"?: string, "unreadOnly"?: boolean, "hasAttachment"?: boolean, "hasUnsubscribe"?: boolean, "includeArchived"?: boolean, "limit"?: number (up to 80), "offset"?: number}
   Use this to scan the inbox. To inspect all inbox emails (e.g. find all ads/promos/newsletters), call search_emails with {"limit": 80} (and no restrictive query).
2. read_threads — args: {"threadIds": string[]} (up to 6 IDs at once)
   Use this to inspect full email bodies & attachment summaries when an email is ambiguous (e.g. checking if an email with an unsubscribe link is actually an invoice/receipt vs a real ad).
3. list_commitments — args: {"direction"?: "made_by_me"|"waiting_on_them", "overdueOnly"?: boolean}
4. list_expenses — args: {"month"?: "YYYY-MM", "category"?: string}
5. get_calendar_availability — args: {"days"?: number}
6. list_im_channels — args: {}
7. list_rules — args: {}
8. list_labels — args: {}
9. send_im_message — args: {"provider"?: "feishu"|"slack"|"teams"|"telegram", "channelId"?: string, "title": string, "message": string}
   Immediately sends a message card to the user's connected IM channel. ONLY call when the user explicitly asks to send/forward/push a message right now.
10. send_im_brief — args: {"provider"?: "feishu"|"slack"|"teams"|"telegram", "channelId"?: string, "kind"?: "morning"|"evening"}
    Immediately sends today's live Morning/Evening Brief. ONLY call when explicitly asked.
11. create_rule — args: {"name": string, "instruction": string, "actionType": "notify"|"categorize"|"archive"|"star"|"highlight"|"extract", "targetCategory"?: "priority"|"fyi"|"digest", "provider"?: "feishu"|"slack"|"teams"|"telegram", "notifyChannelId"?: string}
    Creates an ongoing automatic rule for FUTURE incoming emails (e.g. "Whenever an email from D&B arrives, notify me immediately on Slack/Feishu").
12. propose_batch_email_action — args: {"action": "trash"|"archive"|"mark_read"|"mark_unread"|"star"|"snooze"|"label", "title"?: string, "labelName"?: string, "snoozeHours"?: number, "suggestMuteSenders"?: boolean, "items": [{"threadId": string, "selected": boolean, "reason": string}]}
    ALWAYS use this tool when the user asks to delete, clean up, archive, mark read/unread, star, snooze, or label emails in bulk!
    Safety rule for promotions/ads cleanup:
    - Set "selected": true ONLY for genuine ads, marketing promos, or newsletters.
    - For borderline items (invoices/receipts with unsubscribe links, real business/colleague/client emails, security alerts), either omit them OR include them with "selected": false and a clear reason explaining why you kept them unchecked by default.
    - NEVER invent threadIds; ONLY use exact threadId values returned by search_emails/read_threads.
13. save_memory — args: {"content": string, "category"?: "contact"|"preference"|"fact", "scopeKey"?: string}
    ONLY call when the user explicitly asks you to remember a preference, contact detail, or lasting fact (e.g. "Remember that I prefer concise replies", "记住 James Yan 负责认证对接").
14. forget_memory — args: {"query": string}
    ONLY call when the user explicitly asks you to forget or remove a saved memory.
15. list_memories — args: {}
    Lists all saved personal email memories.

CRITICAL RULES:
- If the user is merely asking ABOUT emails from Feishu/Slack/D&B (e.g. "What emails did Feishu send me recently?", "Did Slack send an invoice last month?"), DO NOT call send_im_message or create_rule — just call search_emails and answer!
- If the user asks to send a simple greeting ("Say hello to me on Slack/Feishu"), call send_im_message directly on Step 1 — no need to search emails first.
- If the user asks to create a future notification rule ("Notify me on Slack whenever D&B emails me"), call create_rule directly on Step 1.
- Never claim "I cannot delete/archive emails" — you CAN via propose_batch_email_action, which gives the user a 1-click checkable confirmation card with Undo!
- When you have staged a propose_batch_email_action card, keep your final "answer" to 1-2 crisp sentences (do NOT draw a Markdown table or repeat all emails, because the interactive card already displays every email with checkboxes and reasons).

Output Format — ALWAYS output ONLY raw valid JSON (no prose before or after, no markdown fences) in ONE of these two exact shapes:

Shape A (call a tool — use this until you have all facts & actions done):
{"tool": "search_emails", "args": {"limit": 80}, "status": "Scanning inbox emails..."}

Shape B (finish and answer the user):
{"final": true, "answer": "Clear, concise Markdown answer in the user's language", "citedThreadIds": ["exact threadId values referenced, or []"]}

Example:
User: "Find all promotional emails and delete them in one click"
Step 1 output: {"tool": "search_emails", "args": {"limit": 80}, "status": "Scanning inbox for promotional and marketing emails..."}
Step 2 output (after reviewing results): {"tool": "propose_batch_email_action", "args": {"action": "trash", "title": "Clean up promotional emails", "suggestMuteSenders": true, "items": [{"threadId": "thr-1", "selected": true, "reason": "Marketing newsletter"}, {"threadId": "thr-2", "selected": false, "reason": "Contains an invoice — kept unchecked by default"}]}, "status": "Preparing review checklist..."}
Step 3 output: {"final": true, "answer": "Scanned your inbox, pre-selected 1 promotional email to move to Trash, and kept 1 invoice email unchecked.", "citedThreadIds": ["thr-1", "thr-2"]}`;

  const priorTurns: ChatMessage[] = Array.isArray(options.history)
    ? options.history
        .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string' && h.content.trim())
        .slice(-10)
        .map((h) => ({
          role: h.role,
          content: h.content.trim().slice(0, 1200),
        }))
    : [];

  const history: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    ...priorTurns,
    { role: 'user', content: options.question },
  ];

  const seenCalls = new Map<string, number>();
  let stagnantReadSteps = 0;

  for (let step = 1; step <= maxSteps; step++) {
    if (options.signal?.aborted) {
      return {
        answer: isZh ? '已手动停止 Agent 执行。' : 'Agent stopped by user.',
        citations: [],
        action: ctx.lastAction,
        proposal: ctx.proposal,
        steps,
        aborted: true,
      };
    }

    const stepStart = Date.now();
    let llmRaw = '';
    try {
      const res = await runAiChat(compactHistory(history), {
        temperature: 0.15,
        maxTokens: 1800,
        thinking: false,
        priority: 0,
        signal: options.signal,
      });
      llmRaw = res.content;
    } catch (err) {
      if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return {
          answer: isZh ? '已手动停止 Agent 执行。' : 'Agent stopped by user.',
          citations: [],
          action: ctx.lastAction,
          proposal: ctx.proposal,
          steps,
          aborted: true,
        };
      }
      throw err;
    }

    const parsed = parseJsonLoose<{
      final?: boolean;
      answer?: string;
      citedThreadIds?: string[];
      tool?: string;
      args?: Record<string, unknown>;
      status?: string;
    }>(llmRaw, {});

    // Final answer path
    if (parsed.final || (!parsed.tool && parsed.answer)) {
      const answerText = (parsed.answer || llmRaw || '').trim();
      const citedIds = Array.isArray(parsed.citedThreadIds)
        ? parsed.citedThreadIds.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
      const citations = Array.from(new Set(citedIds))
        .map((tid) => ctx.seenThreads.get(tid))
        .filter((t): t is NonNullable<typeof t> => Boolean(t))
        .slice(0, 8)
        .map((t, idx) => ({
          refIndex: idx + 1,
          threadId: t.threadId,
          subject: t.subject,
          fromName: t.fromName || t.fromEmail,
          sentAt: t.sentAt,
          excerpt: t.snippet,
        }));

      emit({
        step,
        maxSteps,
        phase: 'done',
        label: isZh ? '完成' : 'Done',
        ms: Date.now() - stepStart,
      });

      return {
        answer: answerText,
        citations,
        action: ctx.lastAction,
        proposal: ctx.proposal,
        usedMemories: touchedMemories,
        steps,
      };
    }

    const toolName = String(parsed.tool || '').trim();
    const toolArgs = parsed.args && typeof parsed.args === 'object' ? parsed.args : {};
    const rawStatus = String(parsed.status || '').trim();
    const statusLabel =
      rawStatus && (isZh || !/[\u4e00-\u9fff]/.test(rawStatus))
        ? rawStatus
        : defaultToolStatusLabel(toolName, isZh);

    if (!toolName) {
      // If model emitted plain prose (e.g. "I'll scan the inbox first") instead of JSON, nudge once to output JSON!
      const alreadyNudged = seenCalls.get('__json_nudge__') || 0;
      if (alreadyNudged < 2 && step < maxSteps) {
        seenCalls.set('__json_nudge__', alreadyNudged + 1);
        history.push({ role: 'assistant', content: llmRaw.slice(0, 600) });
        history.push({
          role: 'user',
          content:
            'FORMAT ERROR: Reply ONLY with a single raw JSON object — either {"tool": "...", "args": {...}, "status": "..."} to call a tool, OR {"final": true, "answer": "...", "citedThreadIds": [...]}. Do not write plain text outside JSON.',
        });
        continue;
      }
      // Fallback after retries
      emit({ step, maxSteps, phase: 'done', label: isZh ? '完成' : 'Done', ms: Date.now() - stepStart });
      return {
        answer: llmRaw.trim() || (isZh ? '已完成。' : 'Done.'),
        citations: [],
        action: ctx.lastAction,
        proposal: ctx.proposal,
        steps,
      };
    }

    // Duplicate-call circuit breaker
    const callKey = `${toolName}:${JSON.stringify(toolArgs)}`;
    const repeatCount = (seenCalls.get(callKey) || 0) + 1;
    seenCalls.set(callKey, repeatCount);

    history.push({ role: 'assistant', content: JSON.stringify({ tool: toolName, args: toolArgs }) });

    if (repeatCount >= 3) {
      history.push({
        role: 'user',
        content:
          'Loop guard: You repeated the exact same tool call 3 times. Immediately return {"final": true, "answer": "...", "citedThreadIds": [...]} using the information already collected.',
      });
      continue;
    }

    if (repeatCount === 2) {
      emit({
        step,
        maxSteps,
        phase: 'tool',
        tool: toolName,
        label: statusLabel,
        summary: 'Duplicate call skipped — nudging agent to proceed',
        ms: Date.now() - stepStart,
      });
      history.push({
        role: 'user',
        content:
          'You already called this exact tool with the same arguments earlier. Do not repeat it; either inspect different data or finish with {"final": true, "answer": "..."}.',
      });
      continue;
    }

    // Execute the requested tool
    const prevSeenCount = ctx.seenThreads.size;
    const prevReadCount = ctx.readThreadIds.size;
    let toolResult: { summary: string; data: unknown };
    try {
      switch (toolName) {
        case 'search_emails':
          toolResult = toolSearchEmails(toolArgs, ctx);
          break;
        case 'read_threads':
          toolResult = toolReadThreads(toolArgs, ctx);
          break;
        case 'list_commitments':
          toolResult = toolListCommitments(toolArgs, ctx);
          break;
        case 'list_expenses':
          toolResult = toolListExpenses(toolArgs, ctx);
          break;
        case 'get_calendar_availability':
          toolResult = toolGetCalendar(toolArgs);
          break;
        case 'list_im_channels':
          toolResult = toolListImChannels();
          break;
        case 'list_rules':
          toolResult = toolListRules();
          break;
        case 'list_labels':
          toolResult = toolListLabels();
          break;
        case 'send_im_message':
          toolResult = await toolSendImMessage(toolArgs, ctx);
          break;
        case 'send_im_brief':
          toolResult = await toolSendImBrief(toolArgs, ctx);
          break;
        case 'create_rule':
          toolResult = toolCreateRule(toolArgs, ctx);
          break;
        case 'propose_batch_email_action':
          toolResult = toolProposeBatchEmailAction(toolArgs, ctx);
          break;
        case 'save_memory': {
          const content = String(toolArgs.content || '').trim();
          const catRaw = String(toolArgs.category || 'fact').toLowerCase();
          const category: MemoryCategory =
            catRaw === 'contact' || catRaw === 'preference' ? catRaw : 'fact';
          const scopeKey = String(toolArgs.scopeKey || '').trim().toLowerCase();
          const saved = saveMemoryItem({ content, category, scopeKey, source: 'explicit' });
          if (saved && !touchedMemories.some((m) => m.id === saved.id)) {
            touchedMemories.unshift(saved);
          }
          toolResult = saved
            ? { summary: `Saved memory: ${saved.content.slice(0, 60)}`, data: { ok: true, memory: saved } }
            : { summary: 'Could not save memory', data: { ok: false, error: 'Memory content was empty or invalid.' } };
          break;
        }
        case 'forget_memory': {
          const q = String(toolArgs.query || '').trim();
          const removed = forgetMemoriesMatching(q);
          toolResult = {
            summary: removed > 0 ? `Removed ${removed} matching memor${removed === 1 ? 'y' : 'ies'}` : 'No matching memories found',
            data: { ok: true, removed },
          };
          break;
        }
        case 'list_memories': {
          const items = listMemories();
          toolResult = {
            summary: `${items.length} saved memor${items.length === 1 ? 'y' : 'ies'}`,
            data: { memories: items.slice(0, 30) },
          };
          break;
        }
        default:
          toolResult = {
            summary: `Unknown tool: ${toolName}`,
            data: { error: `Tool "${toolName}" does not exist. Choose from the listed tools or return final JSON.` },
          };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toolResult = { summary: `Tool error: ${msg}`, data: { error: msg } };
    }

    emit({
      step,
      maxSteps,
      phase: 'tool',
      tool: toolName,
      label: statusLabel,
      summary: toolResult.summary,
      ms: Date.now() - stepStart,
    });

    const isReadSearch = toolName === 'search_emails' || toolName === 'read_threads';
    const discoveredNew = ctx.seenThreads.size > prevSeenCount || ctx.readThreadIds.size > prevReadCount;
    if (isReadSearch && !discoveredNew) {
      stagnantReadSteps += 1;
    } else {
      stagnantReadSteps = 0;
    }

    const convergenceHint =
      stagnantReadSteps >= 2
        ? '\n[Convergence hint: No new emails were discovered — you already have all relevant mailbox data above. Do NOT call search_emails again; immediately proceed to your action tool or return {"final": true, "answer": "...", "citedThreadIds": [...]}.]'
        : '';

    const obsJson = JSON.stringify(toolResult.data);
    history.push({
      role: 'user',
      content: `Tool result (${toolName}): ${obsJson.slice(0, 9_500)}${convergenceHint}${
        step >= maxSteps - 1
          ? '\n[Step limit reached: return your {"final": true, "answer": "...", "citedThreadIds": [...]} JSON now.]'
          : ''
      }`,
    });
  }

  // Graceful fallback if maxSteps exhausted without explicit final
  return {
    answer: ctx.proposal
      ? isZh
        ? `已整理好待确认的操作清单（共 ${ctx.proposal.items.length} 封），请勾选确认后一键执行。`
        : `Prepared an action checklist (${ctx.proposal.items.length} emails) for your confirmation below.`
      : isZh
        ? `已达到最大步数上限（${maxSteps} 步），以上为已完成的操作与查询结果。`
        : `Reached the ${maxSteps}-step limit. Please review the results above.`,
    citations: [],
    action: ctx.lastAction,
    proposal: ctx.proposal,
    steps,
  };
}

// ============================================================================
// Batch Proposal Execution & Instant Undo
// ============================================================================

export interface BatchUndoToken {
  action: BatchEmailActionType;
  labelId?: string | null;
  mutedEmails?: string[];
  previousStates: Array<{
    id: string;
    isTrashed: number;
    isArchived: number;
    isUnread: number;
    isStarred: number;
    snoozedUntil: string | null;
  }>;
}

export async function executeBatchEmailProposal(params: {
  action: BatchEmailActionType;
  threadIds: string[];
  labelName?: string | null;
  snoozeHours?: number | null;
  muteSenders?: boolean;
}): Promise<{
  ok: boolean;
  count: number;
  action: BatchEmailActionType;
  mutedCount: number;
  undo: BatchUndoToken;
}> {
  const uniqueIds = Array.from(new Set(params.threadIds.map((s) => String(s || '').trim()).filter(Boolean))).slice(
    0,
    200
  );
  if (uniqueIds.length === 0) {
    throw new Error('Select at least one email to apply this action.');
  }

  const ph = uniqueIds.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT id, account_id, participants_json, is_trashed, is_archived, is_unread, is_starred, snoozed_until
       FROM threads WHERE id IN (${ph})`
    )
    .all(...uniqueIds) as Array<{
    id: string;
    account_id: string;
    participants_json: string;
    is_trashed: number;
    is_archived: number;
    is_unread: number;
    is_starred: number;
    snoozed_until: string | null;
  }>;

  const previousStates = rows.map((r) => ({
    id: r.id,
    isTrashed: r.is_trashed,
    isArchived: r.is_archived,
    isUnread: r.is_unread,
    isStarred: r.is_starred,
    snoozedUntil: r.snoozed_until,
  }));

  let labelId: string | null = null;
  const nowIso = new Date().toISOString();

  if (params.action === 'label') {
    const cleanName = (params.labelName || 'AI Tagged').trim().slice(0, 40);
    const existing = db.prepare('SELECT id FROM labels WHERE LOWER(name) = LOWER(?)').get(cleanName) as
      | { id: string }
      | undefined;
    if (existing) {
      labelId = existing.id;
    } else {
      labelId = `lbl-${crypto.randomUUID().slice(0, 8)}`;
      db.prepare('INSERT INTO labels (id, name, color, created_at) VALUES (?, ?, ?, ?)').run(
        labelId,
        cleanName,
        '#007AFF',
        nowIso
      );
    }
  }

  const snoozeIso =
    params.action === 'snooze'
      ? new Date(Date.now() + Math.max(1, Number(params.snoozeHours) || 18) * 3600 * 1000).toISOString()
      : null;

  const touchedAccounts = new Set<string>();
  const senderEmailsToMute = new Set<string>();

  for (const r of rows) {
    touchedAccounts.add(r.account_id);
    if (params.muteSenders) {
      const parts = safeJsonParse<Array<{ name: string; email: string }>>(r.participants_json, []);
      const email = parts[0]?.email?.trim().toLowerCase();
      if (email && email.includes('@')) senderEmailsToMute.add(email);
    }

    if (params.action === 'trash') {
      db.prepare('UPDATE threads SET is_trashed = 1, is_unread = 0 WHERE id = ?').run(r.id);
      void syncThreadFlagToServerIfEnabled(r.account_id, r.id, { trashed: true }).catch(() => {});
    } else if (params.action === 'archive') {
      db.prepare('UPDATE threads SET is_archived = 1, is_unread = 0 WHERE id = ?').run(r.id);
      void syncThreadFlagToServerIfEnabled(r.account_id, r.id, { archived: true }).catch(() => {});
    } else if (params.action === 'mark_read') {
      db.prepare('UPDATE threads SET is_unread = 0 WHERE id = ?').run(r.id);
      void syncThreadFlagToServerIfEnabled(r.account_id, r.id, { read: true }).catch(() => {});
    } else if (params.action === 'mark_unread') {
      db.prepare('UPDATE threads SET is_unread = 1 WHERE id = ?').run(r.id);
      void syncThreadFlagToServerIfEnabled(r.account_id, r.id, { read: false }).catch(() => {});
    } else if (params.action === 'star') {
      db.prepare('UPDATE threads SET is_starred = 1 WHERE id = ?').run(r.id);
      void syncThreadFlagToServerIfEnabled(r.account_id, r.id, { starred: true }).catch(() => {});
    } else if (params.action === 'snooze' && snoozeIso) {
      db.prepare('UPDATE threads SET snoozed_until = ?, is_unread = 0 WHERE id = ?').run(snoozeIso, r.id);
    } else if (params.action === 'label' && labelId) {
      db.prepare('INSERT OR IGNORE INTO thread_labels (thread_id, label_id, created_at) VALUES (?, ?, ?)').run(
        r.id,
        labelId,
        nowIso
      );
    }
  }

  const newlyMuted: string[] = [];
  if (params.muteSenders && senderEmailsToMute.size > 0) {
    for (const email of senderEmailsToMute) {
      const exists = db.prepare('SELECT id FROM sender_preferences WHERE email_or_domain = ?').get(email);
      if (!exists) newlyMuted.push(email);
      db.prepare(
        `INSERT INTO sender_preferences (id, email_or_domain, match_type, forced_category, is_vip, is_muted, updated_at)
         VALUES (?, ?, 'email', 'digest', 0, 1, ?)
         ON CONFLICT(email_or_domain) DO UPDATE SET is_muted = 1, forced_category = 'digest', updated_at = excluded.updated_at`
      ).run(`sp-${crypto.randomUUID().slice(0, 8)}`, email, nowIso);
    }
  }

  for (const accId of touchedAccounts) {
    db.prepare('DELETE FROM briefings WHERE account_id = ?').run(accId);
  }

  return {
    ok: true,
    count: rows.length,
    action: params.action,
    mutedCount: newlyMuted.length,
    undo: {
      action: params.action,
      labelId,
      mutedEmails: newlyMuted,
      previousStates,
    },
  };
}

export function undoBatchEmailExecution(undo: BatchUndoToken): { ok: boolean; restored: number } {
  const states = Array.isArray(undo?.previousStates) ? undo.previousStates : [];
  for (const s of states) {
    db.prepare(
      `UPDATE threads
       SET is_trashed = ?, is_archived = ?, is_unread = ?, is_starred = ?, snoozed_until = ?
       WHERE id = ?`
    ).run(s.isTrashed, s.isArchived, s.isUnread, s.isStarred, s.snoozedUntil, s.id);

    if (undo.action === 'label' && undo.labelId) {
      db.prepare('DELETE FROM thread_labels WHERE thread_id = ? AND label_id = ?').run(s.id, undo.labelId);
    }
  }

  if (Array.isArray(undo?.mutedEmails)) {
    for (const email of undo.mutedEmails) {
      db.prepare('DELETE FROM sender_preferences WHERE email_or_domain = ?').run(email);
    }
  }

  db.prepare('DELETE FROM briefings').run();
  return { ok: true, restored: states.length };
}
