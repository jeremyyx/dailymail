import crypto from 'node:crypto';
import { config } from './config.ts';
import { decryptSecret, encryptSecret } from './crypto.ts';
import {
  db,
  safeJsonParse,
  type MessageRow,
  type ProfileRow,
  type RuleRow,
  type ThreadRow,
} from './db.ts';

interface StoredAiConfigRow {
  id: string;
  base_url: string;
  encrypted_api_key: string | null;
  model: string;
  updated_at: string;
}

export function getRuntimeAiConfig(): {
  baseUrl: string;
  apiKey: string;
  model: string;
  source: 'database' | 'env';
} {
  const row = db.prepare('SELECT * FROM ai_config WHERE id = ?').get('default') as unknown as
    | StoredAiConfigRow
    | undefined;
  if (row && row.base_url) {
    const keyObj = decryptSecret<{ apiKey?: string }>(row.encrypted_api_key);
    return {
      baseUrl: row.base_url.replace(/\/+$/, ''),
      apiKey: keyObj?.apiKey ?? '',
      model: row.model || config.ai.model,
      source: 'database',
    };
  }
  return {
    baseUrl: config.ai.baseUrl.replace(/\/+$/, ''),
    apiKey: config.ai.apiKey,
    model: config.ai.model,
    source: 'env',
  };
}

export function getPublicAiConfig() {
  const curr = getRuntimeAiConfig();
  return {
    baseUrl: curr.baseUrl,
    model: curr.model,
    hasApiKey: Boolean(curr.apiKey),
    apiKeyPreview: curr.apiKey ? `${curr.apiKey.slice(0, 6)}••••${curr.apiKey.slice(-4)}` : '',
    source: curr.source,
  };
}

export function saveRuntimeAiConfig(input: { baseUrl: string; apiKey?: string; model?: string }) {
  const existing = getRuntimeAiConfig();
  const normalizedUrl = input.baseUrl.trim().replace(/\/+$/, '');
  const nextApiKey = input.apiKey !== undefined ? input.apiKey.trim() : existing.apiKey;
  const nextModel = (input.model?.trim() || existing.model || 'default').trim();
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO ai_config (id, base_url, encrypted_api_key, model, updated_at)
    VALUES ('default', ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      base_url = excluded.base_url,
      encrypted_api_key = excluded.encrypted_api_key,
      model = excluded.model,
      updated_at = excluded.updated_at
  `).run(normalizedUrl, nextApiKey ? encryptSecret({ apiKey: nextApiKey }) : null, nextModel, now);

  return getPublicAiConfig();
}

export function resetRuntimeAiConfig() {
  db.prepare('DELETE FROM ai_config WHERE id = ?').run('default');
  return getPublicAiConfig();
}

export async function testAiEndpoint(input: {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}): Promise<{ ok: boolean; models: string[]; activeModel: string; message: string }> {
  const current = getRuntimeAiConfig();
  const baseUrl = (input.baseUrl?.trim() || current.baseUrl).replace(/\/+$/, '');
  const apiKey = input.apiKey !== undefined ? input.apiKey.trim() : current.apiKey;

  try {
    const res = await fetch(`${baseUrl}/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => res.statusText);
      return {
        ok: false,
        models: [],
        activeModel: input.model || current.model,
        message: `Endpoint returned HTTP ${res.status}: ${txt.slice(0, 120)}`,
      };
    }
    const data = (await res.json()) as { data?: Array<{ id?: string }> };
    const models = (data.data || []).map((m) => String(m.id || '')).filter(Boolean);
    const activeModel = input.model?.trim() || models[0] || current.model;
    return {
      ok: true,
      models,
      activeModel,
      message: models.length > 0 ? `Connected (${models.length} model${models.length === 1 ? '' : 's'} available).` : 'Connected to OpenAI-compatible endpoint.',
    };
  } catch (err) {
    return {
      ok: false,
      models: [],
      activeModel: input.model || current.model,
      message: err instanceof Error ? err.message : 'Could not reach AI endpoint',
    };
  }
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

async function callAi(
  messages: ChatMessage[],
  options: {
    temperature?: number;
    maxTokens?: number;
    thinking?: boolean;
  } = {}
): Promise<string> {
  const { temperature = 0.25, maxTokens = 900, thinking = false } = options;
  const aiCfg = getRuntimeAiConfig();

  const body: Record<string, unknown> = {
    model: aiCfg.model,
    messages,
    temperature,
    max_tokens: maxTokens,
    chat_template_kwargs: {
      enable_thinking: thinking,
    },
  };

  const res = await fetch(`${aiCfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(aiCfg.apiKey ? { Authorization: `Bearer ${aiCfg.apiKey}` } : {}),
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`Personal AI request failed (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  let content = data.choices?.[0]?.message?.content || '';
  // Strip any stray <think>...</think> blocks if present
  content = content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  return content;
}

function parseJsonLoose<T>(raw: string, fallback: T): T {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as T;
      } catch {
        // fall through
      }
    }
    return fallback;
  }
}

export function getProfileRow(): ProfileRow {
  return db.prepare('SELECT * FROM profile WHERE id = ?').get('default') as unknown as ProfileRow;
}

function getSentStyleExamples(accountId: string): string {
  const profile = getProfileRow();
  if (!profile.learn_from_sent) return '';

  const sentMsgs = db
    .prepare(
      `SELECT subject, body_text FROM messages
       WHERE account_id = ? AND is_from_me = 1
       ORDER BY sent_at DESC LIMIT 3`
    )
    .all(accountId) as Array<{ subject: string; body_text: string }>;

  if (sentMsgs.length === 0) return '';
  return sentMsgs
    .map((m, i) => `Example ${i + 1} (Subject: ${m.subject}):\n${m.body_text.slice(0, 450)}`)
    .join('\n\n');
}

function buildPersonaSystemBlock(profile: ProfileRow, styleExamples: string): string {
  const styleDesc: Record<string, string> = {
    concise: 'Concise, clear, modern, zero fluff, respects the reader’s time.',
    warm: 'Warm, approachable, friendly yet clear and organized.',
    direct: 'Direct, crisp, executive-style, straight to decisions and next steps.',
    formal: 'Polite, structured, and professionally formal.',
  };

  return [
    `You are the personal email AI for ${profile.display_name}.`,
    `About the user: ${profile.role_bio}`,
    `Preferred writing style: ${styleDesc[profile.writing_style] || styleDesc.concise}`,
    `Preferred sign-off:\n${profile.sign_off}`,
    profile.custom_facts ? `Personal context & facts (use only when relevant):\n${profile.custom_facts}` : '',
    styleExamples
      ? `Samples of how ${profile.display_name} actually writes (mirror their rhythm, brevity, and greeting style):\n${styleExamples}`
      : '',
    `Rules: Never use cliché filler like "I hope this email finds you well" or "I trust you are doing great". Sound like a thoughtful real person writing quickly and clearly.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

interface TriageResult {
  category: 'priority' | 'waiting' | 'fyi' | 'digest';
  urgency: 'high' | 'normal' | 'low';
  needsReply: boolean;
  oneLineSummary: string;
  brief: string[];
  actionItems: Array<{ text: string; dueDate?: string }>;
  dates: Array<{ label: string; date: string; type: 'deadline' | 'event' | 'bill' | 'travel' }>;
  tags: string[];
  intentChips: string[];
  matchedRuleIds: string[];
}

export async function triageThread(threadId: string, generateProactiveDraft = true): Promise<ThreadRow> {
  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(threadId) as ThreadRow | undefined;
  if (!thread) throw new Error('Thread not found');

  const messages = db
    .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY sent_at ASC')
    .all(threadId) as unknown as MessageRow[];

  const activeRules = db
    .prepare('SELECT * FROM rules WHERE enabled = 1 ORDER BY created_at ASC')
    .all() as unknown as RuleRow[];

  const lastMsg = messages[messages.length - 1];
  const lastIsFromMe = Boolean(lastMsg?.is_from_me);

  const threadText = messages
    .map(
      (m) =>
        `From: ${m.from_name} <${m.from_email}> ${m.is_from_me ? '(USER)' : ''}\nDate: ${m.sent_at}\n${m.body_text.slice(0, 1800)}`
    )
    .join('\n\n---\n\n');

  const rulesBlock =
    activeRules.length > 0
      ? activeRules.map((r) => `- id="${r.id}" | name="${r.name}" | instruction="${r.instruction}"`).join('\n')
      : '(none)';

  const todayStr = new Date().toISOString().slice(0, 10);

  const prompt = `Today is ${todayStr}. Analyze this personal email thread and return ONLY a valid JSON object matching the exact schema below.

Subject: ${thread.subject}
Latest message sent by user: ${lastIsFromMe ? 'YES' : 'NO'}

Thread:
${threadText}

Active User Rules:
${rulesBlock}

Category rules:
- "priority": Real human email directed to the user requiring attention, reply, or decision (clients, landlord, CPA, friends, opportunities).
- "waiting": The latest message was sent BY THE USER and is awaiting a response from the other person.
- "fyi": Informational updates, shipping notices, flight confirmations, account security alerts that need no reply.
- "digest": Newsletters, receipts, utility bills, marketing promotions, automated digests.

Return JSON with these exact keys:
{
  "category": "priority" | "waiting" | "fyi" | "digest",
  "urgency": "high" | "normal" | "low",
  "needsReply": boolean,
  "oneLineSummary": "One crisp sentence under 105 chars summarizing what matters or what they want",
  "brief": ["2 to 3 concise bullet points capturing key facts/numbers"],
  "actionItems": [{"text": "Concrete action item", "dueDate": "optional short date like Dec 11"}],
  "dates": [{"label": "Short event/deadline/bill label", "date": "e.g. Dec 11, 5:00 PM or Dec 18", "type": "deadline" | "event" | "bill" | "travel"}],
  "tags": ["1 or 2 short lowercase tags like client, housing, tax, personal, travel, receipt, newsletter, promo"],
  "intentChips": ["If needsReply is true (or waiting), 3 short specific reply intents under 36 chars each; else []"],
  "matchedRuleIds": ["array of matching rule ids from Active User Rules, or []"]
}`;

  const raw = await callAi(
    [
      {
        role: 'system',
        content:
          'You are an accurate email triage engine for a personal email client. Output strict valid JSON only, no markdown fences or commentary.',
      },
      { role: 'user', content: prompt },
    ],
    { temperature: 0.15, maxTokens: 700, thinking: false }
  );

  const fallback: TriageResult = {
    category: lastIsFromMe ? 'waiting' : 'priority',
    urgency: 'normal',
    needsReply: !lastIsFromMe,
    oneLineSummary: thread.snippet.slice(0, 100),
    brief: [thread.snippet.slice(0, 140)],
    actionItems: [],
    dates: [],
    tags: [],
    intentChips: lastIsFromMe
      ? ['Send polite follow-up', 'Ask for status update']
      : ['Reply & confirm', 'Ask for more details', 'Decline politely'],
    matchedRuleIds: [],
  };

  const parsed = parseJsonLoose<Partial<TriageResult>>(raw, fallback);

  let category: TriageResult['category'] =
    parsed.category && ['priority', 'waiting', 'fyi', 'digest'].includes(parsed.category)
      ? parsed.category
      : fallback.category;
  if (lastIsFromMe && category === 'priority') {
    category = 'waiting';
  }

  let urgency: TriageResult['urgency'] =
    parsed.urgency && ['high', 'normal', 'low'].includes(parsed.urgency) ? parsed.urgency : 'normal';
  const needsReply = lastIsFromMe ? false : Boolean(parsed.needsReply);

  const matchedRuleIds = Array.isArray(parsed.matchedRuleIds) ? parsed.matchedRuleIds : [];
  const matchedRules: Array<{ ruleId: string; ruleName: string; action: string }> = [];
  let shouldStar = Boolean(thread.is_starred);
  let shouldArchive = Boolean(thread.is_archived);

  for (const rid of matchedRuleIds) {
    const rule = activeRules.find((r) => r.id === rid);
    if (!rule) continue;
    matchedRules.push({ ruleId: rule.id, ruleName: rule.name, action: rule.action_type });
    if (rule.action_type === 'star') shouldStar = true;
    if (rule.action_type === 'archive') shouldArchive = true;
    if (rule.action_type === 'categorize' && rule.target_category && ['priority', 'waiting', 'fyi', 'digest'].includes(rule.target_category)) {
      category = rule.target_category as TriageResult['category'];
    }
    if (rule.action_type === 'highlight') urgency = 'high';
  }

  const actionItems = (Array.isArray(parsed.actionItems) ? parsed.actionItems : [])
    .slice(0, 4)
    .map((item) => ({
      id: `act-${crypto.randomUUID().slice(0, 8)}`,
      text: String(item.text || '').trim(),
      dueDate: item.dueDate ? String(item.dueDate).trim() : undefined,
      done: false,
    }))
    .filter((a) => a.text.length > 0);

  const dates = (Array.isArray(parsed.dates) ? parsed.dates : [])
    .slice(0, 4)
    .map((d) => ({
      label: String(d.label || '').trim(),
      date: String(d.date || '').trim(),
      type: d.type || 'event',
    }))
    .filter((d) => d.label && d.date);

  const brief = (Array.isArray(parsed.brief) ? parsed.brief : [])
    .map((b) => String(b).trim())
    .filter(Boolean)
    .slice(0, 3);

  const tags = (Array.isArray(parsed.tags) ? parsed.tags : [])
    .map((t) => String(t).toLowerCase().trim())
    .filter(Boolean)
    .slice(0, 3);

  let intentChips = (Array.isArray(parsed.intentChips) ? parsed.intentChips : [])
    .map((c) => String(c).trim())
    .filter(Boolean)
    .slice(0, 3);

  if (intentChips.length === 0 && (needsReply || category === 'waiting')) {
    intentChips = lastIsFromMe
      ? ['Send friendly follow-up', 'Ask for quick status update']
      : ['Reply & confirm', 'Ask for more details', 'Politely decline'];
  }

  const oneLineSummary = String(parsed.oneLineSummary || fallback.oneLineSummary).trim().slice(0, 150);

  db.prepare(`
    UPDATE threads
    SET ai_triaged = 1,
        ai_category = ?,
        ai_urgency = ?,
        ai_needs_reply = ?,
        ai_summary = ?,
        ai_brief_json = ?,
        ai_action_items_json = ?,
        ai_dates_json = ?,
        ai_tags_json = ?,
        ai_matched_rules_json = ?,
        ai_intent_chips_json = ?,
        is_starred = ?,
        is_archived = ?
    WHERE id = ?
  `).run(
    category,
    urgency,
    needsReply ? 1 : 0,
    oneLineSummary,
    JSON.stringify(brief),
    JSON.stringify(actionItems),
    JSON.stringify(dates),
    JSON.stringify(tags),
    JSON.stringify(matchedRules),
    JSON.stringify(intentChips),
    shouldStar ? 1 : 0,
    shouldArchive ? 1 : 0,
    threadId
  );

  // Proactively pre-generate a ready-to-review personal draft for threads that need a reply
  const profile = getProfileRow();
  if (generateProactiveDraft && profile.auto_draft_enabled && needsReply && !thread.ai_draft) {
    await generateDraftForThread(threadId);
  }

  return db.prepare('SELECT * FROM threads WHERE id = ?').get(threadId) as unknown as ThreadRow;
}

export async function generateDraftForThread(
  threadId: string,
  options: {
    intent?: string;
    shorthand?: string;
    tone?: 'shorter' | 'warmer' | 'more_formal' | 'direct';
    existingDraft?: string;
  } = {}
): Promise<string> {
  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(threadId) as ThreadRow | undefined;
  if (!thread) throw new Error('Thread not found');

  const messages = db
    .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY sent_at ASC')
    .all(threadId) as unknown as MessageRow[];

  const profile = getProfileRow();
  const styleExamples = getSentStyleExamples(thread.account_id);
  const systemPrompt = buildPersonaSystemBlock(profile, styleExamples);

  const threadText = messages
    .map(
      (m) =>
        `From: ${m.from_name} <${m.from_email}> ${m.is_from_me ? '(ME)' : ''}\nDate: ${m.sent_at}\n${m.body_text.slice(0, 1800)}`
    )
    .join('\n\n---\n\n');

  const lastIsFromMe = Boolean(messages[messages.length - 1]?.is_from_me);

  let taskPrompt = '';
  if (options.existingDraft && options.tone) {
    const toneInstructions: Record<string, string> = {
      shorter: 'Make this reply noticeably shorter and tighter while keeping every key fact.',
      warmer: 'Make this reply warmer, friendlier, and more personable while staying natural.',
      more_formal: 'Make this reply more polished and professionally formal.',
      direct: 'Make this reply crisp, direct, and action-oriented with zero filler.',
    };
    taskPrompt = `Rewrite the user's current reply draft for the thread below.\nInstruction: ${toneInstructions[options.tone]}\n\nCurrent draft:\n${options.existingDraft}\n\nEmail thread for context:\nSubject: ${thread.subject}\n${threadText}\n\nReturn ONLY the rewritten email body (no subject line, no quotes, no commentary).`;
  } else if (options.shorthand) {
    taskPrompt = `Expand the user's brief shorthand instruction into a complete, natural email reply.\n\nUser's shorthand instruction: "${options.shorthand}"\n\nEmail thread:\nSubject: ${thread.subject}\n${threadText}\n\nReturn ONLY the ready-to-send email body (no subject line, no meta explanation).`;
  } else if (options.intent) {
    taskPrompt = `Draft a reply to this thread following this chosen intent: "${options.intent}".\n\nEmail thread:\nSubject: ${thread.subject}\n${threadText}\n\nReturn ONLY the ready-to-send email body (no subject line, no meta explanation).`;
  } else if (lastIsFromMe) {
    taskPrompt = `The user sent the last message in this thread and hasn't heard back yet. Write a brief, polite, low-pressure follow-up email.\n\nEmail thread:\nSubject: ${thread.subject}\n${threadText}\n\nReturn ONLY the ready-to-send email body (no subject line, no meta explanation).`;
  } else {
    taskPrompt = `Proactively draft a thoughtful, ready-to-send reply on behalf of ${profile.display_name} addressing every question or request in the latest email. If a concrete detail (like an exact choice) isn't certain, leave a clean bracketed placeholder like [confirm/adjust] only when truly necessary.\n\nEmail thread:\nSubject: ${thread.subject}\n${threadText}\n\nReturn ONLY the ready-to-send email body (no subject line, no meta explanation).`;
  }

  const draft = await callAi(
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: taskPrompt },
    ],
    { temperature: 0.45, maxTokens: 600, thinking: false }
  );

  const cleaned = draft.replace(/^Subject:.*\n+/i, '').trim();
  db.prepare('UPDATE threads SET ai_draft = ?, ai_draft_updated_at = ? WHERE id = ?').run(
    cleaned,
    new Date().toISOString(),
    threadId
  );

  return cleaned;
}

export async function composeNewEmailWithAi(params: {
  accountId: string;
  to: string;
  subject: string;
  instruction: string;
}): Promise<{ subject: string; body: string }> {
  const profile = getProfileRow();
  const styleExamples = getSentStyleExamples(params.accountId);
  const systemPrompt = buildPersonaSystemBlock(profile, styleExamples);

  const raw = await callAi(
    [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: `Draft a new email based on the user's shorthand notes.\nRecipient: ${params.to || '(not specified yet)'}\nSubject hint: ${params.subject || '(suggest a crisp subject)'}\nNotes: ${params.instruction}\n\nReturn ONLY valid JSON: {"subject": "...", "body": "..."}`,
      },
    ],
    { temperature: 0.45, maxTokens: 600, thinking: false }
  );

  const parsed = parseJsonLoose<{ subject?: string; body?: string }>(raw, {});
  return {
    subject: parsed.subject?.trim() || params.subject || 'Quick note',
    body: parsed.body?.trim() || raw,
  };
}

export interface OrganizeJobState {
  accountId: string;
  running: boolean;
  total: number;
  completed: number;
  currentSubject: string;
  error?: string;
}

const organizeJobs = new Map<string, OrganizeJobState>();

export function getOrganizeJobState(accountId: string): OrganizeJobState {
  return (
    organizeJobs.get(accountId) || {
      accountId,
      running: false,
      total: 0,
      completed: 0,
      currentSubject: '',
    }
  );
}

export function refreshRuleMatchCounts(): void {
  const allRules = db.prepare('SELECT id FROM rules').all() as Array<{ id: string }>;
  const counts = new Map<string, number>();
  for (const r of allRules) counts.set(r.id, 0);

  const threads = db.prepare('SELECT ai_matched_rules_json FROM threads').all() as Array<{
    ai_matched_rules_json: string;
  }>;
  for (const t of threads) {
    const matched = safeJsonParse<Array<{ ruleId: string }>>(t.ai_matched_rules_json, []);
    for (const m of matched) {
      if (counts.has(m.ruleId)) {
        counts.set(m.ruleId, (counts.get(m.ruleId) || 0) + 1);
      }
    }
  }

  const stmt = db.prepare('UPDATE rules SET matched_count = ? WHERE id = ?');
  for (const [id, count] of counts.entries()) {
    stmt.run(count, id);
  }
}

export async function organizeAccountThreads(accountId: string, forceAll = false): Promise<OrganizeJobState> {
  const existing = organizeJobs.get(accountId);
  if (existing?.running) return existing;

  const query = forceAll
    ? 'SELECT id, subject FROM threads WHERE account_id = ? AND is_archived = 0 ORDER BY last_message_at DESC'
    : 'SELECT id, subject FROM threads WHERE account_id = ? AND is_archived = 0 AND ai_triaged = 0 ORDER BY last_message_at DESC';

  const targets = db.prepare(query).all(accountId) as Array<{ id: string; subject: string }>;

  const state: OrganizeJobState = {
    accountId,
    running: true,
    total: targets.length,
    completed: 0,
    currentSubject: targets[0]?.subject || '',
  };
  organizeJobs.set(accountId, state);

  if (targets.length === 0) {
    state.running = false;
    return state;
  }

  // Run in parallel chunks of 4 for fast throughput on Qwen3.6-35B-A3B
  const concurrency = 4;
  let failureCount = 0;
  let lastErrorMsg = '';
  try {
    for (let i = 0; i < targets.length; i += concurrency) {
      const batch = targets.slice(i, i + concurrency);
      state.currentSubject = batch[0]?.subject || '';
      await Promise.all(
        batch.map(async (item) => {
          try {
            await triageThread(item.id, true);
          } catch (err) {
            failureCount += 1;
            lastErrorMsg = err instanceof Error ? err.message : String(err);
            console.error(`[AI triage error for ${item.id}]`, lastErrorMsg);
          } finally {
            state.completed += 1;
          }
        })
      );
    }
    if (failureCount > 0 && failureCount === targets.length) {
      state.error = lastErrorMsg.includes('DEVICE_NOT_SELECTED')
        ? 'Personal AI device is not connected. Reconnect your device and click Organize again.'
        : `Personal AI is temporarily unavailable (${lastErrorMsg.slice(0, 90)})`;
    }
    refreshRuleMatchCounts();
    // Invalidate briefing so Today regenerates cleanly with fresh data
    db.prepare('DELETE FROM briefings WHERE account_id = ?').run(accountId);
  } catch (err) {
    state.error = err instanceof Error ? err.message : String(err);
  } finally {
    state.running = false;
    state.currentSubject = '';
  }

  return state;
}

export interface BriefingData {
  generatedAt: string;
  greeting: string;
  headline: string;
  attentionItems: Array<{
    threadId: string;
    subject: string;
    sender: string;
    summary: string;
    urgency: 'high' | 'normal' | 'low';
    hasDraft: boolean;
    reason: string;
  }>;
  upcomingDates: Array<{
    threadId: string;
    subject: string;
    label: string;
    date: string;
    type: string;
  }>;
  waitingItems: Array<{
    threadId: string;
    subject: string;
    recipient: string;
    waitingDays: number;
    summary: string;
  }>;
  digestSummary: Array<{
    threadId: string;
    source: string;
    takeaway: string;
  }>;
  digestThreadIds: string[];
  counts: {
    priority: number;
    waiting: number;
    fyi: number;
    digest: number;
    draftsReady: number;
  };
}

export async function getOrGenerateBriefing(accountId: string, forceRefresh = false): Promise<BriefingData> {
  if (!forceRefresh) {
    const cached = db.prepare('SELECT generated_at, data_json FROM briefings WHERE account_id = ?').get(accountId) as
      | { generated_at: string; data_json: string }
      | undefined;
    if (cached) {
      const ageMs = Date.now() - new Date(cached.generated_at).getTime();
      if (ageMs < 15 * 60 * 1000) {
        return safeJsonParse<BriefingData>(cached.data_json, {} as BriefingData);
      }
    }
  }

  const threads = db
    .prepare(
      `SELECT * FROM threads
       WHERE account_id = ? AND is_archived = 0
       ORDER BY last_message_at DESC LIMIT 60`
    )
    .all(accountId) as unknown as ThreadRow[];

  const profile = getProfileRow();
  const account = db.prepare('SELECT name FROM accounts WHERE id = ?').get(accountId) as { name?: string } | undefined;
  const rawName =
    profile.display_name && profile.display_name !== 'Me'
      ? profile.display_name
      : account?.name || 'there';
  const rawFirst = rawName.trim().split(' ')[0] || 'there';
  const firstName = rawFirst === 'there' ? 'there' : rawFirst.charAt(0).toUpperCase() + rawFirst.slice(1);
  const hour = new Date().getHours();
  const greeting =
    hour < 12 ? `Good morning, ${firstName}` : hour < 18 ? `Good afternoon, ${firstName}` : `Good evening, ${firstName}`;

  const triagedThreads = threads.filter((t) => Boolean(t.ai_triaged));
  const priorityThreads = triagedThreads.filter((t) => t.ai_category === 'priority');
  const waitingThreads = triagedThreads.filter((t) => t.ai_category === 'waiting');
  const fyiThreads = triagedThreads.filter((t) => t.ai_category === 'fyi');
  const digestThreads = triagedThreads.filter((t) => t.ai_category === 'digest');
  const draftsReady = threads.filter((t) => Boolean(t.ai_draft)).length;

  const sortedAttention = [...priorityThreads].sort((a, b) => {
    const rank = { high: 0, normal: 1, low: 2 };
    const rDiff = (rank[a.ai_urgency as 'high' | 'normal' | 'low'] ?? 1) - (rank[b.ai_urgency as 'high' | 'normal' | 'low'] ?? 1);
    if (rDiff !== 0) return rDiff;
    return b.last_message_at.localeCompare(a.last_message_at);
  });

  const attentionItems = sortedAttention.slice(0, 5).map((t) => {
    const participants = safeJsonParse<Array<{ name: string; email: string }>>(t.participants_json, []);
    const sender = participants[0]?.name || participants[0]?.email || 'Sender';
    const dates = safeJsonParse<Array<{ label: string; date: string }>>(t.ai_dates_json, []);
    return {
      threadId: t.id,
      subject: t.subject,
      sender,
      summary: t.ai_summary || t.snippet,
      urgency: (t.ai_urgency as 'high' | 'normal' | 'low') || 'normal',
      hasDraft: Boolean(t.ai_draft),
      reason: dates[0] ? `${dates[0].label} (${dates[0].date})` : t.ai_needs_reply ? 'Reply requested' : 'Needs review',
    };
  });

  const upcomingDates: BriefingData['upcomingDates'] = [];
  for (const t of threads) {
    const dates = safeJsonParse<Array<{ label: string; date: string; type?: string }>>(t.ai_dates_json, []);
    for (const d of dates) {
      upcomingDates.push({
        threadId: t.id,
        subject: t.subject,
        label: d.label,
        date: d.date,
        type: d.type || 'event',
      });
    }
  }

  const waitingItems = waitingThreads.map((t) => {
    const participants = safeJsonParse<Array<{ name: string; email: string }>>(t.participants_json, []);
    const recipient = participants.find((p) => !p.name.toLowerCase().includes(firstName.toLowerCase()))?.name || participants[0]?.email || 'Recipient';
    const waitingDays = Math.max(1, Math.round((Date.now() - new Date(t.last_message_at).getTime()) / (24 * 3600 * 1000)));
    return {
      threadId: t.id,
      subject: t.subject,
      recipient,
      waitingDays,
      summary: t.ai_summary || t.snippet,
    };
  });

  const digestSummary = digestThreads.slice(0, 6).map((t) => {
    const participants = safeJsonParse<Array<{ name: string; email: string }>>(t.participants_json, []);
    return {
      threadId: t.id,
      source: participants[0]?.name || t.subject,
      takeaway: t.ai_summary || t.snippet,
    };
  });

  // Synthesize a calm, crisp personal headline via Personal AI
  let headline =
    attentionItems.length > 0
      ? `You have ${attentionItems.length} priority thread${attentionItems.length === 1 ? '' : 's'} to review today and ${digestThreads.length} quiet digest items ready to clear.`
      : 'Your inbox is calm — nothing urgent needs your attention right now.';

  if (threads.length > 0) {
    try {
      const compactContext = attentionItems
        .map((a) => `- [${a.urgency}] ${a.sender}: ${a.summary} (${a.reason})`)
        .join('\n');
      const waitContext = waitingItems.map((w) => `- Waiting ${w.waitingDays}d on ${w.recipient}: ${w.subject}`).join('\n');
      const aiHeadline = await callAi(
        [
          {
            role: 'system',
            content:
              'Write ONE calm, helpful, human sentence (max 28 words) summarizing the user’s inbox focus for today. No greeting, no emojis, no quotes.',
          },
          {
            role: 'user',
            content: `Priority threads (${priorityThreads.length}):\n${compactContext || '(none)'}\n\nWaiting on others (${waitingItems.length}):\n${waitContext || '(none)'}\n\nDigests & receipts: ${digestThreads.length}. Drafts ready: ${draftsReady}.`,
          },
        ],
        { temperature: 0.3, maxTokens: 80, thinking: false }
      );
      if (aiHeadline && aiHeadline.length > 12 && aiHeadline.length < 240) {
        headline = aiHeadline.replace(/^["']|["']$/g, '').trim();
      }
    } catch {
      // Keep deterministic fallback headline
    }
  }

  const briefing: BriefingData = {
    generatedAt: new Date().toISOString(),
    greeting,
    headline,
    attentionItems,
    upcomingDates: upcomingDates.slice(0, 8),
    waitingItems: waitingItems.slice(0, 5),
    digestSummary,
    digestThreadIds: digestThreads.map((t) => t.id),
    counts: {
      priority: priorityThreads.length,
      waiting: waitingThreads.length,
      fyi: fyiThreads.length,
      digest: digestThreads.length,
      draftsReady,
    },
  };

  db.prepare(`
    INSERT INTO briefings (account_id, generated_at, data_json)
    VALUES (?, ?, ?)
    ON CONFLICT(account_id) DO UPDATE SET generated_at = excluded.generated_at, data_json = excluded.data_json
  `).run(accountId, briefing.generatedAt, JSON.stringify(briefing));

  return briefing;
}

export interface AskInboxResult {
  answer: string;
  citations: Array<{
    refIndex: number;
    threadId: string;
    subject: string;
    fromName: string;
    sentAt: string;
    excerpt: string;
  }>;
}

export async function askInbox(accountId: string, question: string): Promise<AskInboxResult> {
  // 1. Try FTS5 match on meaningful words
  const tokens = question
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['what', 'when', 'where', 'have', 'about', 'from', 'with', 'that', 'this', 'your', 'does', 'need', 'email', 'emails', 'inbox', 'show', 'tell', 'find', 'summarize', 'summary'].includes(w));

  let matchedThreadIds: string[] = [];
  if (tokens.length > 0) {
    const ftsQuery = tokens.slice(0, 6).map((t) => `${t}*`).join(' OR ');
    try {
      const rows = db
        .prepare(
          `SELECT DISTINCT thread_id FROM messages_fts
           WHERE account_id = ? AND messages_fts MATCH ?
           LIMIT 10`
        )
        .all(accountId, ftsQuery) as Array<{ thread_id: string }>;
      matchedThreadIds = rows.map((r) => r.thread_id);
    } catch {
      matchedThreadIds = [];
    }
  }

  // Always include recent threads as fallback / broader context so general questions ("what do I owe?", "any travel plans?") work seamlessly
  const recentRows = db
    .prepare('SELECT id FROM threads WHERE account_id = ? ORDER BY last_message_at DESC LIMIT 18')
    .all(accountId) as Array<{ id: string }>;

  const combinedIds = Array.from(new Set([...matchedThreadIds, ...recentRows.map((r) => r.id)])).slice(0, 16);

  const candidates: Array<{
    refIndex: number;
    threadId: string;
    subject: string;
    fromName: string;
    sentAt: string;
    body: string;
  }> = [];

  for (const tid of combinedIds) {
    const msgs = db
      .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY sent_at DESC LIMIT 2')
      .all(tid) as unknown as MessageRow[];
    if (msgs.length === 0) continue;
    const latest = msgs[0];
    candidates.push({
      refIndex: candidates.length + 1,
      threadId: tid,
      subject: latest.subject,
      fromName: latest.from_name || latest.from_email,
      sentAt: latest.sent_at,
      body: msgs
        .reverse()
        .map((m) => `${m.from_name} (${m.sent_at.slice(0, 10)}): ${m.body_text.slice(0, 750)}`)
        .join('\n'),
    });
  }

  if (candidates.length === 0) {
    return {
      answer: 'There are no emails in this mailbox yet. Connect an account or load the sample inbox to ask questions.',
      citations: [],
    };
  }

  const contextBlock = candidates
    .map((c) => `[${c.refIndex}] Subject: ${c.subject} | From: ${c.fromName} | Date: ${c.sentAt.slice(0, 10)}\n${c.body}`)
    .join('\n\n---\n\n');

  const raw = await callAi(
    [
      {
        role: 'system',
        content:
          'You are the user’s Personal AI email assistant. Answer the user’s question accurately using ONLY the provided emails. Cite sources inline using bracket numbers like [1], [2]. Keep answers clear, structured, and concise. Never invent facts not present in the emails. Return ONLY valid JSON: {"answer": "...", "citedRefs": [1, 2]}',
      },
      {
        role: 'user',
        content: `Question: ${question}\n\nEmails:\n${contextBlock}`,
      },
    ],
    { temperature: 0.2, maxTokens: 700, thinking: false }
  );

  const parsed = parseJsonLoose<{ answer?: string; citedRefs?: number[] }>(raw, {
    answer: raw,
    citedRefs: [],
  });

  const answerText = parsed.answer?.trim() || raw;
  // Extract refs from both citedRefs array and inline [N] markers in answer
  const inlineRefs = Array.from(answerText.matchAll(/\[(\d+)\]/g)).map((m) => Number(m[1]));
  const refSet = new Set<number>([...(Array.isArray(parsed.citedRefs) ? parsed.citedRefs : []), ...inlineRefs]);

  const citations = Array.from(refSet)
    .map((idx) => candidates.find((c) => c.refIndex === idx))
    .filter((c): c is NonNullable<typeof c> => Boolean(c))
    .map((c) => ({
      refIndex: c.refIndex,
      threadId: c.threadId,
      subject: c.subject,
      fromName: c.fromName,
      sentAt: c.sentAt,
      excerpt: c.body.replace(/\s+/g, ' ').slice(0, 140),
    }));

  return { answer: answerText, citations };
}
