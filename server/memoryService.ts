import crypto from 'node:crypto';
import {
  db,
  extractOtpCode,
  safeJsonParse,
  serializeMemory,
  type MemoryRow,
  type MessageRow,
  type ThreadRow,
} from './db.ts';
import { detectEmailLanguage, getLanguageLabel, type DetectedLanguageCode } from './language.ts';

export type MemoryCategory = 'contact' | 'preference' | 'fact';
export type MemorySource = 'auto' | 'explicit';

export interface SerializedMemory {
  id: string;
  category: MemoryCategory;
  scopeKey: string;
  content: string;
  evidenceQuote: string | null;
  sourceThreadId: string | null;
  source: MemorySource;
  createdAt: string;
  updatedAt: string;
}

export interface ContactBehaviorHint {
  email: string;
  sentCount: number;
  dominantLanguage: DetectedLanguageCode | null;
  commonGreeting: string | null;
  typicalBrevity: 'brief' | 'detailed' | null;
}

const MAX_ACTIVE_AUTO_MEMORIES = 80;
const MAX_TOMBSTONES = 200;
const AUTOMATED_SENDER_RE =
  /(?:^|[\W_])(no-?reply|donotreply|notifications?|mailer-daemon|postmaster|newsletter|marketing|alerts?|digest|updates?|billing|receipts?|bounce|auto|bot)(?:@|[\W_])/i;

// Reject ephemeral / noisy facts (prices, OTPs, one-off meeting times, invoice numbers)
const EPHEMERAL_CONTENT_RE =
  /(?:\$\s*\d|€\s*\d|£\s*\d|¥\s*\d|\b\d{4,8}\b.*\b(code|otp|pin|verification)\b|验证码|\b(tomorrow|tonight|today|next\s+(?:mon|tue|wed|thu|fri|sat|sun)|at\s+\d{1,2}:\d{2})\b|invoice\s*#|order\s*#|tracking\s*#)/i;

function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildMemoryFingerprint(category: MemoryCategory, scopeKey: string, content: string): string {
  const normScope = scopeKey.trim().toLowerCase();
  const normContent = normalizeText(content)
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .trim()
    .slice(0, 120);
  return crypto
    .createHash('sha1')
    .update(`${category}|${normScope}|${normContent}`)
    .digest('hex')
    .slice(0, 20);
}

function tokenize(text: string): string[] {
  const tokens = new Set<string>();
  const lower = text.toLowerCase();
  // ASCII words (len >= 3)
  for (const m of lower.matchAll(/[a-z0-9][a-z0-9._-]{2,}/g)) {
    tokens.add(m[0]);
  }
  // Chinese 2-char bigrams for lightweight CJK matching without FTS5
  const cjkRuns = lower.match(/[\u4e00-\u9fff]{2,}/g) || [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      tokens.add(run.slice(i, i + 2));
    }
  }
  return Array.from(tokens);
}

export function listMemories(opts?: { category?: MemoryCategory; q?: string }): SerializedMemory[] {
  const rows = db
    .prepare(
      `SELECT * FROM memories
       WHERE status = 'active'
       ORDER BY CASE WHEN source = 'explicit' THEN 0 ELSE 1 END, updated_at DESC`
    )
    .all() as unknown as MemoryRow[];

  let filtered = rows;
  if (opts?.category) {
    filtered = filtered.filter((r) => r.category === opts.category);
  }
  if (opts?.q?.trim()) {
    const q = opts.q.trim().toLowerCase();
    filtered = filtered.filter(
      (r) =>
        r.content.toLowerCase().includes(q) ||
        r.scope_key.toLowerCase().includes(q) ||
        (r.evidence_quote || '').toLowerCase().includes(q)
    );
  }
  return filtered.map(serializeMemory);
}

export function isTombstoned(category: MemoryCategory, scopeKey: string, content: string): boolean {
  const fp = buildMemoryFingerprint(category, scopeKey, content);
  const exact = db
    .prepare("SELECT 1 FROM memories WHERE status = 'deleted' AND fingerprint = ? LIMIT 1")
    .get(fp);
  if (exact) return true;

  // Also check high token overlap against deleted tombstones in the same scope
  const normScope = scopeKey.trim().toLowerCase();
  const deletedRows = db
    .prepare("SELECT content FROM memories WHERE status = 'deleted' AND category = ? AND scope_key = ? LIMIT 30")
    .all(category, normScope) as unknown as Array<{ content: string }>;
  if (deletedRows.length === 0) return false;

  const newToks = new Set(tokenize(content));
  if (newToks.size === 0) return false;
  for (const d of deletedRows) {
    const dToks = tokenize(d.content);
    if (dToks.length === 0) continue;
    const overlap = dToks.filter((t) => newToks.has(t)).length;
    if (overlap / Math.max(dToks.length, newToks.size) >= 0.65) {
      return true;
    }
  }
  return false;
}

export function saveMemoryItem(params: {
  category: MemoryCategory;
  scopeKey?: string;
  content: string;
  evidenceQuote?: string | null;
  sourceThreadId?: string | null;
  source: MemorySource;
}): SerializedMemory | null {
  const content = params.content.trim().replace(/\s+/g, ' ').slice(0, 240);
  if (content.length < 4) return null;
  const scopeKey = (params.scopeKey || '').trim().toLowerCase().slice(0, 120);
  const fp = buildMemoryFingerprint(params.category, scopeKey, content);
  const now = new Date().toISOString();

  // For auto-extracted memories, strictly respect user-deleted tombstones
  if (params.source === 'auto' && isTombstoned(params.category, scopeKey, content)) {
    return null;
  }

  // Exact fingerprint match -> refresh in place
  const existingExact = db
    .prepare('SELECT * FROM memories WHERE fingerprint = ? LIMIT 1')
    .get(fp) as unknown as MemoryRow | undefined;

  if (existingExact) {
    if (existingExact.status === 'deleted' && params.source === 'auto') {
      return null;
    }
    db.prepare(
      `UPDATE memories
       SET content = ?,
           evidence_quote = COALESCE(?, evidence_quote),
           source_thread_id = COALESCE(?, source_thread_id),
           source = CASE WHEN source = 'explicit' THEN 'explicit' ELSE ? END,
           status = 'active',
           updated_at = ?
       WHERE id = ?`
    ).run(
      content,
      params.evidenceQuote?.trim() || null,
      params.sourceThreadId || null,
      params.source,
      now,
      existingExact.id
    );
    const updated = db.prepare('SELECT * FROM memories WHERE id = ?').get(existingExact.id) as unknown as MemoryRow;
    return serializeMemory(updated);
  }

  // For contact memories on the same email (auto), update in-place instead of piling up duplicates
  if (params.category === 'contact' && scopeKey && params.source === 'auto') {
    const existingContact = db
      .prepare(
        "SELECT * FROM memories WHERE status = 'active' AND category = 'contact' AND scope_key = ? AND source = 'auto' LIMIT 1"
      )
      .get(scopeKey) as unknown as MemoryRow | undefined;
    if (existingContact) {
      db.prepare(
        `UPDATE memories
         SET content = ?, evidence_quote = ?, source_thread_id = ?, fingerprint = ?, updated_at = ?
         WHERE id = ?`
      ).run(content, params.evidenceQuote?.trim() || null, params.sourceThreadId || null, fp, now, existingContact.id);
      const updated = db.prepare('SELECT * FROM memories WHERE id = ?').get(existingContact.id) as unknown as MemoryRow;
      return serializeMemory(updated);
    }
  }

  // Dedupe near-identical active memories for auto-extracted items (never silently overwrite distinct explicit user rules)
  if (params.source === 'auto') {
    const sameScope = db
      .prepare("SELECT * FROM memories WHERE status = 'active' AND category = ? AND scope_key = ? LIMIT 40")
      .all(params.category, scopeKey) as unknown as MemoryRow[];
    const newToks = new Set(tokenize(content));
    for (const row of sameScope) {
      const oldToks = tokenize(row.content);
      if (oldToks.length === 0 || newToks.size === 0) continue;
      const overlap = oldToks.filter((t) => newToks.has(t)).length;
      if (overlap / Math.max(oldToks.length, newToks.size) >= 0.7) {
        if (row.source === 'explicit') {
          return serializeMemory(row);
        }
        db.prepare(
          `UPDATE memories
           SET content = ?, evidence_quote = COALESCE(?, evidence_quote), source_thread_id = COALESCE(?, source_thread_id), fingerprint = ?, updated_at = ?
           WHERE id = ?`
        ).run(content, params.evidenceQuote?.trim() || null, params.sourceThreadId || null, fp, now, row.id);
        const updated = db.prepare('SELECT * FROM memories WHERE id = ?').get(row.id) as unknown as MemoryRow;
        return serializeMemory(updated);
      }
    }
  }

  const id = `mem-${crypto.randomUUID().slice(0, 12)}`;
  db.prepare(
    `INSERT INTO memories (
      id, category, scope_key, content, evidence_quote, source_thread_id,
      source, status, fingerprint, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`
  ).run(
    id,
    params.category,
    scopeKey,
    content,
    params.evidenceQuote?.trim().slice(0, 220) || null,
    params.sourceThreadId || null,
    params.source,
    fp,
    now,
    now
  );

  // Keep auto memories lean (LRU cap at MAX_ACTIVE_AUTO_MEMORIES)
  if (params.source === 'auto') {
    db.prepare(
      `DELETE FROM memories
       WHERE id IN (
         SELECT id FROM memories
         WHERE status = 'active' AND source = 'auto'
         ORDER BY updated_at DESC
         LIMIT -1 OFFSET ?
       )`
    ).run(MAX_ACTIVE_AUTO_MEMORIES);
  }

  const created = db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as unknown as MemoryRow;
  return serializeMemory(created);
}

export function updateMemoryItem(
  id: string,
  patch: { content?: string; category?: MemoryCategory; scopeKey?: string }
): SerializedMemory | null {
  const existing = db.prepare("SELECT * FROM memories WHERE id = ? AND status = 'active'").get(id) as
    | MemoryRow
    | undefined;
  if (!existing) return null;

  const nextCategory = patch.category || (existing.category as MemoryCategory);
  const nextScope = patch.scopeKey !== undefined ? patch.scopeKey.trim().toLowerCase() : existing.scope_key;
  const nextContent = (patch.content !== undefined ? patch.content : existing.content).trim().slice(0, 240);
  if (nextContent.length < 2) return null;

  const nextFp = buildMemoryFingerprint(nextCategory, nextScope, nextContent);
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE memories
     SET category = ?, scope_key = ?, content = ?, source = 'explicit', fingerprint = ?, updated_at = ?
     WHERE id = ?`
  ).run(nextCategory, nextScope, nextContent, nextFp, now, id);

  const updated = db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as unknown as MemoryRow;
  return serializeMemory(updated);
}

export function deleteMemoryItem(id: string): boolean {
  const existing = db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as unknown as MemoryRow | undefined;
  if (!existing) return false;
  const now = new Date().toISOString();
  if (existing.source === 'auto') {
    // Keep a compact tombstone so auto-extraction never re-learns a deleted memory
    db.prepare(
      "UPDATE memories SET status = 'deleted', evidence_quote = NULL, updated_at = ? WHERE id = ?"
    ).run(now, id);
    // Keep tombstones bounded so long-term DB footprint stays tiny
    db.prepare(
      `DELETE FROM memories
       WHERE id IN (
         SELECT id FROM memories
         WHERE status = 'deleted'
         ORDER BY updated_at DESC
         LIMIT -1 OFFSET ?
       )`
    ).run(MAX_TOMBSTONES);
  } else {
    db.prepare('DELETE FROM memories WHERE id = ?').run(id);
  }
  return true;
}

export function forgetMemoriesMatching(query: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const active = db.prepare("SELECT * FROM memories WHERE status = 'active'").all() as unknown as MemoryRow[];
  const qToks = tokenize(q);
  let removed = 0;
  for (const row of active) {
    const hay = `${row.scope_key} ${row.content}`.toLowerCase();
    const directHit = hay.includes(q);
    const tokenHit =
      qToks.length > 0 && qToks.filter((t) => hay.includes(t)).length >= Math.min(2, qToks.length);
    if (directHit || tokenHit) {
      if (deleteMemoryItem(row.id)) removed++;
    }
  }
  return removed;
}

// ============================================================================
// Zero-storage Deterministic Contact Behavior Hint (computed on-the-fly from Sent)
// ============================================================================

export function getContactBehaviorHint(contactEmail: string): ContactBehaviorHint | null {
  const email = contactEmail.trim().toLowerCase();
  if (!email || !email.includes('@') || AUTOMATED_SENDER_RE.test(email)) return null;

  const sentRows = db
    .prepare(
      `SELECT body_text FROM messages
       WHERE is_from_me = 1 AND LOWER(to_json) LIKE ?
       ORDER BY sent_at DESC
       LIMIT 8`
    )
    .all(`%${email}%`) as unknown as Array<{ body_text: string }>;

  if (sentRows.length === 0) return null;

  const langCounts = new Map<DetectedLanguageCode, number>();
  let totalChars = 0;
  const greetings = new Map<string, number>();

  for (const r of sentRows) {
    const clean = (r.body_text || '').split(/\n(?:On .+ wrote:|Op .+ schreef:|Am .+ schrieb:|Le .+ a écrit\s*:|---+|From:|在 .+ 写道)/i)[0].trim();
    if (!clean) continue;
    totalChars += clean.length;
    const detected = detectEmailLanguage(clean);
    if (detected) {
      langCounts.set(detected, (langCounts.get(detected) || 0) + 1);
    }

    const firstLine = clean.split('\n')[0]?.trim() || '';
    if (
      firstLine.length >= 2 &&
      firstLine.length <= 32 &&
      /^(?:hi|hey|hello|dear|thanks|thank you|beste|hoi|dag|hallo|bonjour|salut|hola|[\u4e00-\u9fff]{1,6}(?:总|老师|您好|你好|哥|姐)?[,，:：!]?$)/i.test(firstLine)
    ) {
      const normGreet = firstLine.replace(/[,，:：!]+$/, '').trim();
      greetings.set(normGreet, (greetings.get(normGreet) || 0) + 1);
    }
  }

  let dominantLanguage: DetectedLanguageCode | null = null;
  let bestLangCount = 0;
  for (const [lang, count] of langCounts.entries()) {
    if (count >= 2 && count > bestLangCount) {
      dominantLanguage = lang;
      bestLangCount = count;
    }
  }

  let commonGreeting: string | null = null;
  let bestGreetCount = 0;
  for (const [g, count] of greetings.entries()) {
    if (count >= 2 && count > bestGreetCount) {
      commonGreeting = g;
      bestGreetCount = count;
    }
  }

  const avgLen = sentRows.length > 0 ? totalChars / sentRows.length : 0;
  const typicalBrevity: 'brief' | 'detailed' | null =
    sentRows.length >= 2 ? (avgLen < 240 ? 'brief' : avgLen > 600 ? 'detailed' : null) : null;

  return {
    email,
    sentCount: sentRows.length,
    dominantLanguage,
    commonGreeting,
    typicalBrevity,
  };
}

// ============================================================================
// High-Precision Slotted Memory Recall (for Draft, Compose & Ask AI)
// ============================================================================
// Uses independent slots so contact/fact memories NEVER crowd out explicit user rules:
// - Preferences: ALL active global/matching explicit rules (up to 10) are guaranteed injected,
//   ranked by current email scenario (language + topic keywords).
// - Contacts: up to 2 exact-email / domain-matched memories (strictly isolated).
// - Facts: up to 3 keyword / scope-matched memories.

function scorePreferenceRelevance(content: string, contextText: string, contextTokens: Set<string>): number {
  let bonus = 0;
  const isZhContext = (contextText.match(/[\u4e00-\u9fff]/g) || []).length >= 6;
  const mentionsEn = /\b(english|en)\b|英文|英语/i.test(content);
  const mentionsZh = /\b(chinese|mandarin|zh)\b|中文|汉语/i.test(content);
  if (mentionsZh && isZhContext) bonus += 35;
  if (mentionsEn && !isZhContext) bonus += 35;
  // Slightly deprioritize language-specific rule for the opposite language when ranking overflow
  if (mentionsZh && !mentionsEn && !isZhContext) bonus -= 25;
  if (mentionsEn && !mentionsZh && isZhContext) bonus -= 25;

  const memToks = tokenize(content);
  const hits = memToks.filter((t) => contextTokens.has(t)).length;
  bonus += hits * 15;
  return bonus;
}

function autoAgeAdjustment(row: MemoryRow): number {
  if (row.source === 'explicit') return 0;
  const ts = Date.parse(row.updated_at || row.created_at || '');
  if (!Number.isFinite(ts)) return 0;
  const ageDays = Math.max(0, (Date.now() - ts) / (24 * 3600 * 1000));
  if (ageDays <= 30) return 15;
  if (ageDays <= 90) return 0;
  if (ageDays <= 180) return -15;
  return -35;
}

function formatMonthStamp(iso: string): string {
  return iso && iso.length >= 7 ? iso.slice(0, 7) : '';
}

export function recallMemoriesForThread(
  thread: ThreadRow,
  messages: MessageRow[],
  _limit = 5
): { usedMemories: SerializedMemory[]; promptBlock: string } {
  const active = db
    .prepare(
      `SELECT * FROM memories
       WHERE status = 'active'
       ORDER BY CASE WHEN source = 'explicit' THEN 0 ELSE 1 END, updated_at DESC
       LIMIT 200`
    )
    .all() as unknown as MemoryRow[];

  const participants = safeJsonParse<Array<{ name?: string; email?: string }>>(thread.participants_json, []);
  const contactEmails = new Set<string>();
  const contactDomains = new Set<string>();
  for (const p of participants) {
    const em = (p.email || '').trim().toLowerCase();
    if (em.includes('@')) {
      contactEmails.add(em);
      contactDomains.add(em.split('@')[1]);
    }
  }
  const latestOther = [...messages].reverse().find((m) => !m.is_from_me);
  const primaryContactEmail = latestOther?.from_email?.toLowerCase() || Array.from(contactEmails)[0] || '';
  if (primaryContactEmail.includes('@')) {
    contactEmails.add(primaryContactEmail);
    contactDomains.add(primaryContactEmail.split('@')[1]);
  }

  const contextText = `${thread.subject} ${thread.snippet} ${messages.slice(-2).map((m) => m.body_text.slice(0, 600)).join(' ')}`;
  const contextTokens = new Set(tokenize(contextText));

  const prefCandidates: Array<{ row: MemoryRow; score: number }> = [];
  const contactCandidates: Array<{ row: MemoryRow; score: number }> = [];
  const factCandidates: Array<{ row: MemoryRow; score: number }> = [];

  for (const row of active) {
    if (row.category === 'preference') {
      // Respect optional scope_key if user scoped a preference to a specific contact/domain
      if (row.scope_key && !contactEmails.has(row.scope_key) && !contactDomains.has(row.scope_key)) {
        continue;
      }
      const base = row.source === 'explicit' ? 100 : 50;
      const scopeBoost = row.scope_key ? 30 : 0;
      const rel = scorePreferenceRelevance(row.content, contextText, contextTokens);
      prefCandidates.push({ row, score: base + scopeBoost + rel });
    } else if (row.category === 'contact') {
      if (row.scope_key && contactEmails.has(row.scope_key)) {
        contactCandidates.push({
          row,
          score: 100 + (row.source === 'explicit' ? 15 : 0) + autoAgeAdjustment(row),
        });
      } else if (row.scope_key && contactDomains.has(row.scope_key)) {
        contactCandidates.push({
          row,
          score: 45 + (row.source === 'explicit' ? 15 : 0) + autoAgeAdjustment(row),
        });
      }
    } else {
      let score = 0;
      if (row.scope_key && (contactEmails.has(row.scope_key) || contactDomains.has(row.scope_key))) {
        score += 80;
      }
      const memToks = tokenize(row.content);
      const hits = memToks.filter((t) => contextTokens.has(t)).length;
      if (hits >= 2 || (hits >= 1 && memToks.length <= 3)) {
        score += 25 + hits * 12;
      }
      if (score > 0) {
        if (row.source === 'explicit') score += 15;
        score += autoAgeAdjustment(row);
        if (score > 0) factCandidates.push({ row, score });
      }
    }
  }

  const byScoreDesc = (a: { row: MemoryRow; score: number }, b: { row: MemoryRow; score: number }) =>
    b.score - a.score || b.row.updated_at.localeCompare(a.row.updated_at);

  prefCandidates.sort(byScoreDesc);
  contactCandidates.sort(byScoreDesc);
  factCandidates.sort(byScoreDesc);

  // Guarantee ALL active explicit preferences (up to 10) + up to 2 auto preferences
  const explicitPrefs = prefCandidates.filter((p) => p.row.source === 'explicit').slice(0, 10);
  const autoPrefs = prefCandidates.filter((p) => p.row.source !== 'explicit').slice(0, 2);
  const selectedPrefs = [...explicitPrefs, ...autoPrefs].map((s) => serializeMemory(s.row));
  const selectedContacts = contactCandidates.slice(0, 2).map((s) => serializeMemory(s.row));
  const selectedFacts = factCandidates.slice(0, 3).map((s) => serializeMemory(s.row));

  const selected = [...selectedPrefs, ...selectedContacts, ...selectedFacts];

  // Add zero-storage deterministic contact behavior hint if available
  const contactHint = primaryContactEmail ? getContactBehaviorHint(primaryContactEmail) : null;
  const hintParts: string[] = [];
  if (contactHint) {
    if (contactHint.dominantLanguage) {
      hintParts.push(
        `Past replies to ${contactHint.email} were often in ${getLanguageLabel(contactHint.dominantLanguage)} (${contactHint.sentCount} past replies) — only follow this if it matches the language of the latest incoming email.`
      );
    }
    if (contactHint.commonGreeting) {
      hintParts.push(`Typical greeting with them (only use if it matches the current email's language): "${contactHint.commonGreeting}".`);
    }
    if (contactHint.typicalBrevity === 'brief') {
      hintParts.push('Your past replies to them are very brief and direct.');
    }
  }

  if (selected.length === 0 && hintParts.length === 0) {
    return { usedMemories: [], promptBlock: '' };
  }

  const sections: string[] = [];

  if (selectedPrefs.length > 0) {
    sections.push(
      [
        "User's standing writing rules (ALWAYS follow these unless the user's current instruction explicitly overrides them):",
        ...selectedPrefs.map((m) => `- ${m.content}`),
      ].join('\n')
    );
  }

  const contextLines: string[] = [
    ...hintParts.map((h) => `- [Contact habit] ${h}`),
    ...selectedContacts.map(
      (m) => `- [Contact ${m.scopeKey}${formatMonthStamp(m.updatedAt) ? ` · ${formatMonthStamp(m.updatedAt)}` : ''}] ${m.content}`
    ),
    ...selectedFacts.map(
      (m) => `- [Fact${formatMonthStamp(m.updatedAt) ? ` · ${formatMonthStamp(m.updatedAt)}` : ''}] ${m.content}`
    ),
  ];
  if (contextLines.length > 0) {
    sections.push(
      [
        'Personal email context (secondary background — ALWAYS prioritize the current email thread if anything conflicts; if two dated memories differ, trust the more recent date):',
        ...contextLines,
      ].join('\n')
    );
  }

  return {
    usedMemories: selected,
    promptBlock: `\n\n${sections.join('\n\n')}`,
  };
}

export function recallMemoriesForQuery(
  query: string,
  limit = 6
): { usedMemories: SerializedMemory[]; promptBlock: string } {
  const active = db
    .prepare(
      `SELECT * FROM memories
       WHERE status = 'active'
       ORDER BY CASE WHEN source = 'explicit' THEN 0 ELSE 1 END, updated_at DESC
       LIMIT 200`
    )
    .all() as unknown as MemoryRow[];
  if (active.length === 0) return { usedMemories: [], promptBlock: '' };

  const qLower = query.toLowerCase();
  const qToks = new Set(tokenize(query));
  const explicitPrefs: Array<{ row: MemoryRow; score: number }> = [];
  const otherMatches: Array<{ row: MemoryRow; score: number }> = [];

  for (const row of active) {
    if (row.category === 'preference' && row.source === 'explicit') {
      if (row.scope_key && !qLower.includes(row.scope_key)) continue;
      const rel = scorePreferenceRelevance(row.content, query, qToks);
      explicitPrefs.push({ row, score: 100 + rel });
      continue;
    }

    let score = 0;
    if (row.scope_key && qLower.includes(row.scope_key)) score += 90;
    const memToks = tokenize(`${row.scope_key} ${row.content}`);
    const hits = memToks.filter((t) => qToks.has(t)).length;
    if (hits > 0) score += hits * 20;
    if (score <= 0) continue;
    if (row.source === 'explicit') score += 12;
    score += autoAgeAdjustment(row);
    if (score <= 0) continue;
    otherMatches.push({ row, score });
  }

  const byScoreDesc = (a: { row: MemoryRow; score: number }, b: { row: MemoryRow; score: number }) =>
    b.score - a.score || b.row.updated_at.localeCompare(a.row.updated_at);
  explicitPrefs.sort(byScoreDesc);
  otherMatches.sort(byScoreDesc);

  const selectedPrefs = explicitPrefs.slice(0, 8).map((s) => serializeMemory(s.row));
  const selectedOthers = otherMatches.slice(0, limit).map((s) => serializeMemory(s.row));
  const selected = [...selectedPrefs, ...selectedOthers];
  if (selected.length === 0) return { usedMemories: [], promptBlock: '' };

  const sections: string[] = [];
  if (selectedPrefs.length > 0) {
    sections.push(
      [
        "User's standing preferences (always respect these):",
        ...selectedPrefs.map((m) => `- ${m.content}`),
      ].join('\n')
    );
  }
  if (selectedOthers.length > 0) {
    sections.push(
      [
        'Saved personal memories (helpful background — verify against actual emails; if two dated facts conflict, prefer the newer date):',
        ...selectedOthers.map(
          (m) =>
            `- [${m.category}${m.scopeKey ? `:${m.scopeKey}` : ''}${formatMonthStamp(m.updatedAt) ? ` · ${formatMonthStamp(m.updatedAt)}` : ''}] ${m.content}`
        ),
      ].join('\n')
    );
  }
  return {
    usedMemories: selected,
    promptBlock: `\n${sections.join('\n\n')}`,
  };
}

// ============================================================================
// High-Bar Guardrailed Auto-Extraction (with Verbatim Evidence Verification)
// ============================================================================

export function isEligibleForAutoMemory(thread: ThreadRow, messages: MessageRow[]): boolean {
  if (!thread || messages.length === 0) return false;
  if (thread.is_trashed || thread.is_spam || thread.is_archived) return false;
  if (thread.ai_category === 'digest' || extractOtpCode(thread.subject, thread.snippet)) return false;

  const latest = messages[messages.length - 1];
  if (!latest) return false;
  if (latest.list_unsubscribe) return false;
  if (!latest.is_from_me && AUTOMATED_SENDER_RE.test(latest.from_email || '')) return false;

  // Only high-signal human correspondence: priority, waiting, or emails the user replied to
  const hasMyReply = messages.some((m) => m.is_from_me === 1);
  if (!hasMyReply && thread.ai_category !== 'priority' && thread.ai_category !== 'waiting') {
    return false;
  }
  return true;
}

export function validateAndSaveExtractedMemory(
  candidate: {
    category?: string;
    scopeKey?: string;
    content?: string;
    evidenceQuote?: string;
  } | null,
  thread: ThreadRow,
  messages: MessageRow[]
): SerializedMemory | null {
  if (!candidate || !candidate.content || !candidate.evidenceQuote) return null;

  const category = candidate.category as MemoryCategory;
  if (category !== 'contact' && category !== 'preference' && category !== 'fact') return null;

  const content = String(candidate.content).trim().replace(/\s+/g, ' ');
  const quote = String(candidate.evidenceQuote).trim().replace(/\s+/g, ' ');
  if (content.length < 8 || content.length > 220) return null;
  if (quote.length < 6) return null;

  // Gate 1: Reject ephemeral details (prices, OTPs, one-off meeting times, invoice numbers)
  if (EPHEMERAL_CONTENT_RE.test(content)) return null;

  // Gate 2: Mandatory verbatim evidence verification against actual thread text (kills hallucinations)
  const corpus = normalizeText(
    `${thread.subject}\n${messages.map((m) => `${m.from_name} ${m.from_email}\n${m.body_text}`).join('\n')}`
  );
  const normQuote = normalizeText(quote);
  if (!corpus.includes(normQuote)) {
    return null;
  }

  // Gate 3: Scope key validation for contact memories
  let scopeKey = String(candidate.scopeKey || '').trim().toLowerCase();
  if (category === 'contact') {
    const nonMe = [...messages].reverse().find((m) => !m.is_from_me);
    if (!scopeKey.includes('@')) {
      scopeKey = nonMe?.from_email?.toLowerCase() || '';
    }
    if (!scopeKey.includes('@') || AUTOMATED_SENDER_RE.test(scopeKey)) return null;
  } else if (category === 'preference') {
    // Only learn user preferences from messages the user actually wrote
    const myCorpus = normalizeText(messages.filter((m) => m.is_from_me === 1).map((m) => m.body_text).join('\n'));
    if (!myCorpus || !myCorpus.includes(normQuote)) return null;
    scopeKey = '';
  }

  return saveMemoryItem({
    category,
    scopeKey,
    content,
    evidenceQuote: quote.slice(0, 200),
    sourceThreadId: thread.id,
    source: 'auto',
  });
}
