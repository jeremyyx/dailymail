import crypto from 'node:crypto';
import fs from 'node:fs';
import { config } from './config.ts';
import { decryptSecret, encryptSecret } from './crypto.ts';
import { extractAttachmentDocumentText } from './documentParser.ts';
import {
  db,
  extractOtpCode,
  safeJsonParse,
  type AttachmentRow,
  type CommitmentRow,
  type MessageRow,
  type ProfileRow,
  type RuleRow,
  type SenderPreferenceRow,
  type SuggestedEvent,
  type ThreadRow,
} from './db.ts';
import type { ParsedCalendarInvite } from './icsParser.ts';
import { detectEmailLanguage, getLanguageLabel, type DetectedLanguageCode } from './language.ts';
import { computeFreeSlots } from './calendarService.ts';
import { tryAutoCollectThreadExpense } from './expenseService.ts';
import {
  isEligibleForAutoMemory,
  recallMemoriesForQuery,
  recallMemoriesForThread,
  validateAndSaveExtractedMemory,
  type SerializedMemory,
} from './memoryService.ts';
import {
  listNotificationChannels,
  notifyCustomRuleMatch,
  notifyRealtimeContractRedFlag,
  notifyRealtimeVipOrUrgentThread,
  resolveNotificationChannel,
  sendBriefNowToChannel,
  sendCustomImMessage,
  type NotificationProvider,
} from './notificationService.ts';

interface StoredAiConfigRow {
  id: string;
  base_url: string;
  encrypted_api_key: string | null;
  model: string;
  updated_at: string;
}

export interface AiModelInfo {
  id: string;
  aliases: string[];
  type?: string;
  supports_chat?: boolean;
  supports_vision?: boolean;
  context_window?: number;
  reasoning_levels?: unknown;
}

interface ConfiguredAiEndpoint {
  baseUrl: string;
  apiKey: string;
  storedModel: string;
  source: 'database' | 'env';
}

function getStoredAiRow(): StoredAiConfigRow | undefined {
  return db.prepare('SELECT * FROM ai_config WHERE id = ?').get('default') as unknown as
    | StoredAiConfigRow
    | undefined;
}

function getConfiguredAiEndpoint(): ConfiguredAiEndpoint {
  const row = getStoredAiRow();
  if (row && row.base_url) {
    const keyObj = decryptSecret<{ apiKey?: string }>(row.encrypted_api_key);
    return {
      baseUrl: row.base_url.replace(/\/+$/, ''),
      apiKey: keyObj?.apiKey ?? '',
      storedModel: (row.model || '').trim(),
      source: 'database',
    };
  }
  return {
    baseUrl: config.ai.baseUrl.replace(/\/+$/, ''),
    apiKey: config.ai.apiKey,
    storedModel: config.ai.model,
    source: 'env',
  };
}

function aiAuthHeaders(apiKey: string): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

function readBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function capabilityPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const nested = payload.capabilities;
  return nested && typeof nested === 'object' ? (nested as Record<string, unknown>) : payload;
}

async function fetchChatCapability(baseUrl: string, apiKey: string, id: string): Promise<Partial<AiModelInfo>> {
  try {
    const res = await fetch(`${baseUrl}/capabilities?model=${encodeURIComponent(id)}&service=chat`, {
      headers: aiAuthHeaders(apiKey),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return {};
    const data = (await res.json()) as Record<string, unknown>;
    const cap = capabilityPayload(data);
    const supportsChat =
      readBoolean(cap.supports_chat) ??
      readBoolean(data.supports_chat) ??
      readBoolean(cap.supported) ??
      readBoolean(data.supported);
    const supportsVision =
      readBoolean(cap.supports_vision) ??
      readBoolean(cap.supports_images) ??
      readBoolean(data.supports_vision) ??
      readBoolean(data.supports_images);
    const contextWindow =
      typeof cap.context_window === 'number'
        ? cap.context_window
        : typeof data.context_window === 'number'
          ? data.context_window
          : undefined;
    return {
      supports_chat: supportsChat,
      supports_vision: supportsVision,
      context_window: contextWindow,
    };
  } catch {
    return {};
  }
}

/**
 * Read the live model catalogue from the box's Tiiny gateway, enriching chat
 * capability metadata from /v1/capabilities when the catalogue omits it.
 * No model identity is cached or allowlisted: every call reflects what is
 * actually running now, so a model switch needs no rebuild or config edit.
 */
export async function listAiModels(
  input: { baseUrl?: string; apiKey?: string } = {}
): Promise<{ baseUrl: string; models: AiModelInfo[] }> {
  const configured = getConfiguredAiEndpoint();
  const baseUrl = (input.baseUrl?.trim() || configured.baseUrl).replace(/\/+$/, '');
  const apiKey = input.apiKey !== undefined ? input.apiKey.trim() : configured.apiKey;

  const res = await fetch(`${baseUrl}/models`, {
    headers: aiAuthHeaders(apiKey),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => res.statusText);
    throw new Error(`Local model discovery failed (HTTP ${res.status}): ${txt.slice(0, 160)}`);
  }
  const payload = (await res.json()) as { data?: unknown };
  const entries = Array.isArray(payload.data) ? payload.data : [];
  const models = await Promise.all(
    entries.map(async (entry): Promise<AiModelInfo | null> => {
      if (!entry || typeof entry !== 'object') return null;
      const raw = entry as Record<string, unknown>;
      const id = String(raw.id || '').trim();
      if (!id) return null;
      const aliases = Array.isArray(raw.aliases) ? raw.aliases.map((a) => String(a)) : [];
      const info: AiModelInfo = {
        id,
        aliases,
        type: typeof raw.type === 'string' ? raw.type : undefined,
        supports_chat: readBoolean(raw.supports_chat),
        supports_vision: readBoolean(raw.supports_vision) ?? readBoolean(raw.supports_images),
        context_window: typeof raw.context_window === 'number' ? raw.context_window : undefined,
        reasoning_levels: raw.reasoning_levels,
      };
      if (info.supports_chat === undefined) {
        Object.assign(info, await fetchChatCapability(baseUrl, apiKey, id));
      }
      return info;
    })
  );
  return { baseUrl, models: models.filter((m): m is AiModelInfo => Boolean(m)) };
}

let cachedDiscoveredModel: { cacheKey: string; model: string; expiresAt: number } | null = null;

export function invalidateDiscoveredModelCache(): void {
  cachedDiscoveredModel = null;
}

async function discoverChatModel(baseUrl: string, apiKey: string): Promise<string> {
  const cacheKey = `${baseUrl}|${apiKey}`;
  if (cachedDiscoveredModel && cachedDiscoveredModel.cacheKey === cacheKey && Date.now() < cachedDiscoveredModel.expiresAt) {
    return cachedDiscoveredModel.model;
  }

  // Keep per-request discovery cheap: read /models only, and inspect /capabilities
  // for at most the entries whose chat support is not advertised.
  const res = await fetch(`${baseUrl}/models`, {
    headers: aiAuthHeaders(apiKey),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => res.statusText);
    throw new Error(`Local model discovery failed (HTTP ${res.status}): ${txt.slice(0, 160)}`);
  }
  const payload = (await res.json()) as { data?: unknown };
  const entries = (Array.isArray(payload.data) ? payload.data : [])
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object')
    .map((entry) => ({
      id: String(entry.id || '').trim(),
      aliases: Array.isArray(entry.aliases) ? entry.aliases.map((a) => String(a)) : [],
      supports_chat: readBoolean(entry.supports_chat),
    }))
    .filter((entry) => entry.id);

  let chosen = '';
  const defaultEntry = entries.find((m) => m.aliases.includes('default') && m.supports_chat !== false);
  if (defaultEntry) {
    chosen = defaultEntry.id;
  } else {
    const explicit = entries.find((m) => m.supports_chat === true);
    if (explicit) {
      chosen = explicit.id;
    } else {
      for (const entry of entries) {
        if (entry.supports_chat === false) continue;
        const capability = await fetchChatCapability(baseUrl, apiKey, entry.id);
        if (capability.supports_chat === true) {
          chosen = entry.id;
          break;
        }
      }
      if (!chosen) {
        const unknown = entries.find((m) => m.supports_chat === undefined);
        if (unknown) chosen = unknown.id;
      }
    }
  }

  if (!chosen) {
    throw new Error(
      `No running chat model was discovered at ${baseUrl}. Load a chat model in Tiiny, then refresh the model list.`
    );
  }

  cachedDiscoveredModel = {
    cacheKey,
    model: chosen,
    expiresAt: Date.now() + 30_000,
  };
  return chosen;
}

/** Resolve the effective endpoint/model. An unset model means "use the live catalogue". */
export async function getRuntimeAiConfig(): Promise<{
  baseUrl: string;
  apiKey: string;
  model: string;
  source: 'database' | 'env' | 'discovery';
}> {
  const configured = getConfiguredAiEndpoint();
  if (configured.storedModel) {
    return {
      baseUrl: configured.baseUrl,
      apiKey: configured.apiKey,
      model: configured.storedModel,
      source: configured.source,
    };
  }
  const model = await discoverChatModel(configured.baseUrl, configured.apiKey);
  return {
    baseUrl: configured.baseUrl,
    apiKey: configured.apiKey,
    model,
    source: 'discovery',
  };
}

export async function getPublicAiConfig() {
  const configured = getConfiguredAiEndpoint();
  let model = configured.storedModel;
  let source: 'database' | 'env' | 'discovery' = configured.source;
  if (!model) {
    try {
      model = await discoverChatModel(configured.baseUrl, configured.apiKey);
      source = 'discovery';
    } catch {
      model = '';
    }
  }
  return {
    baseUrl: configured.baseUrl,
    model,
    provider: 'tiiny' as const,
    hasApiKey: Boolean(configured.apiKey),
    apiKeyPreview: configured.apiKey
      ? `${configured.apiKey.slice(0, 6)}****${configured.apiKey.slice(-4)}`
      : '',
    source,
  };
}

export async function saveRuntimeAiConfig(input: { baseUrl: string; apiKey?: string; model?: string }) {
  const existing = await getRuntimeAiConfig();
  const normalizedUrl = input.baseUrl.trim().replace(/\/+$/, '');
  const nextApiKey = input.apiKey !== undefined ? input.apiKey.trim() : existing.apiKey;
  // An explicit empty model keeps discovery enabled instead of pinning the model
  // that happened to be loaded while the setting was saved.
  const nextModel = input.model !== undefined ? input.model.trim() : existing.model;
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
  invalidateDiscoveredModelCache();

  return getPublicAiConfig();
}

export async function resetRuntimeAiConfig() {
  db.prepare('DELETE FROM ai_config WHERE id = ?').run('default');
  invalidateDiscoveredModelCache();
  return getPublicAiConfig();
}

export async function testAiEndpoint(input: {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}): Promise<{
  ok: boolean;
  models: string[];
  modelDetails: AiModelInfo[];
  activeModel: string;
  message: string;
}> {
  const current = getConfiguredAiEndpoint();
  const baseUrl = (input.baseUrl?.trim() || current.baseUrl).replace(/\/+$/, '');
  const apiKey = input.apiKey !== undefined ? input.apiKey.trim() : current.apiKey;

  try {
    const { models } = await listAiModels({ baseUrl, apiKey });
    const chatModels = models.filter((m) => m.supports_chat !== false);
    const activeModel = input.model?.trim() || chatModels[0]?.id || models[0]?.id || '';
    return {
      ok: true,
      models: models.map((m) => m.id),
      modelDetails: models,
      activeModel,
      message:
        models.length > 0
          ? `Connected (${models.length} model${models.length === 1 ? '' : 's'} available, ${chatModels.length} chat-capable).`
          : 'Connected to the local model gateway, but no model is currently running.',
    };
  } catch (err) {
    return {
      ok: false,
      models: [],
      modelDetails: [],
      activeModel: input.model?.trim() || '',
      message: err instanceof Error ? err.message : 'Could not reach the local model gateway',
    };
  }
}

type ChatContent =
  | string
  | Array<
      | { type: 'text'; text: string }
      | { type: 'image_url'; image_url: { url: string } }
    >;

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: ChatContent;
}

export type AiRequestPriority = 0 | 1 | 2;

export class AiBusyError extends Error {
  status: number;
  retryAfterMs: number;
  constructor(message: string, retryAfterMs = 30_000, status = 429) {
    super(message);
    this.name = 'AiBusyError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

let activeInteractiveCalls = 0;
let proactivePausedUntil = 0;
let consecutiveProactiveBusy = 0;

function isTiinyOrLocalGateway(baseUrl: string): boolean {
  return /tiiny|host\.docker\.internal|localhost|127\.0\.0\.1|\b10\.\d+\.\d+\.\d+|\b192\.168\.\d+\.\d+|\b172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+/i.test(
    baseUrl
  );
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const secs = Number(headerVal.trim());
  if (Number.isFinite(secs) && secs > 0) {
    return Math.min(Math.max(secs * 1000, 5_000), 300_000);
  }
  const parsedDate = Date.parse(headerVal);
  if (Number.isFinite(parsedDate)) {
    const delta = parsedDate - Date.now();
    if (delta > 0) return Math.min(Math.max(delta, 5_000), 300_000);
  }
  return null;
}

function recordProactiveBusy(retryAfterHeader: string | null, reason: string): number {
  consecutiveProactiveBusy = Math.min(consecutiveProactiveBusy + 1, 5);
  const backoffMs = Math.min(30_000 * Math.pow(2, consecutiveProactiveBusy - 1), 180_000);
  const waitMs = parseRetryAfterMs(retryAfterHeader) ?? backoffMs;
  proactivePausedUntil = Math.max(proactivePausedUntil, Date.now() + waitMs);
  console.warn(
    `[Proactive AI] Yielding priority=2 task (${reason}); will retry automatically in ${Math.round(waitMs / 1000)}s`
  );
  return waitMs;
}

function clearProactiveBusy(): void {
  consecutiveProactiveBusy = 0;
  proactivePausedUntil = 0;
}

export function isProactiveAiPaused(): boolean {
  return activeInteractiveCalls > 0 || Date.now() < proactivePausedUntil;
}

export interface AiChatResult {
  content: string;
  model: string;
  baseUrl: string;
  provider: 'tiiny';
}

export async function runAiChat(
  messages: ChatMessage[],
  options: {
    temperature?: number;
    maxTokens?: number;
    thinking?: boolean;
    priority?: AiRequestPriority;
    signal?: AbortSignal;
  } = {}
): Promise<AiChatResult> {
  const { temperature = 0.25, maxTokens = 900, thinking = false, priority = 0, signal: externalSignal } = options;
  const isProactive = priority === 2;

  if (isProactive) {
    if (activeInteractiveCalls > 0) {
      throw new AiBusyError('Yielding to active interactive AI request', 15_000, 429);
    }
    if (Date.now() < proactivePausedUntil) {
      throw new AiBusyError(
        'Proactive AI cooling down while device is busy',
        Math.max(5_000, proactivePausedUntil - Date.now()),
        429
      );
    }
  } else {
    activeInteractiveCalls += 1;
  }

  try {
    const aiCfg = await getRuntimeAiConfig();
    const useTiinyMeta = isTiinyOrLocalGateway(aiCfg.baseUrl);

    const sendRequest = async (modelId: string, includeGatewayMeta = useTiinyMeta) => {
      const body: Record<string, unknown> = {
        model: modelId,
        messages,
        temperature,
        max_tokens: maxTokens,
        chat_template_kwargs: {
          enable_thinking: thinking,
        },
        ...(!thinking ? { reasoning_effort: 'low' } : {}),
        ...(includeGatewayMeta
          ? {
              app_id: 'dailymail',
              task_type: isProactive ? 'background' : 'interactive',
              ...(isProactive ? { priority: 2 } : {}),
            }
          : {}),
      };
      return fetch(`${aiCfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(aiCfg.apiKey ? { Authorization: `Bearer ${aiCfg.apiKey}` } : {}),
          ...(includeGatewayMeta ? { 'X-Tiiny-App-Id': 'dailymail' } : {}),
          ...(isProactive ? { 'X-Tiiny-Priority': '2' } : {}),
        },
        body: JSON.stringify(body),
        signal: (() => {
          const timeoutSig = isProactive ? AbortSignal.timeout(45_000) : AbortSignal.timeout(90_000);
          if (externalSignal) {
            return typeof AbortSignal.any === 'function' ? AbortSignal.any([timeoutSig, externalSignal]) : externalSignal;
          }
          return timeoutSig;
        })(),
      });
    };

    let activeModel = aiCfg.model;
    let res: Response;
    try {
      res = await sendRequest(activeModel);
    } catch (fetchErr) {
      if (isProactive) {
        const msg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
        const waitMs = recordProactiveBusy(null, msg);
        throw new AiBusyError(`Proactive AI deferred: ${msg}`, waitMs, 503);
      }
      throw fetchErr;
    }

    // If a strict third-party OpenAI-compatible server rejects extra gateway metadata fields, retry once cleanly
    if (!res.ok && useTiinyMeta && (res.status === 400 || res.status === 422)) {
      const probeText = await res.clone().text().catch(() => '');
      if (/extra_forbidden|unknown field|unrecognized|priority|task_type|app_id/i.test(probeText)) {
        res = await sendRequest(activeModel, false);
      }
    }

    // Priority-2 busy / preempted handling (429 / 503 / 529 / 408 / 504)
    if (isProactive && (res.status === 429 || res.status === 503 || res.status === 529 || res.status === 408 || res.status === 504)) {
      const retryHdr = res.headers.get('retry-after');
      const errSnippet = (await res.text().catch(() => res.statusText)).slice(0, 140);
      const waitMs = recordProactiveBusy(retryHdr, `HTTP ${res.status}: ${errSnippet}`);
      throw new AiBusyError(`Gateway busy (${res.status})`, waitMs, res.status);
    }

    // Auto-heal when the Tiiny box switched its loaded model while an old model ID was pinned in DB
    if (!res.ok) {
      const errText = await res.text().catch(() => res.statusText);
      const isStaleModel =
        res.status === 404 && /model_not_found|is not loaded|does not exist|not found/i.test(errText);

      if (isStaleModel) {
        invalidateDiscoveredModelCache();
        try {
          const { models } = await listAiModels({ baseUrl: aiCfg.baseUrl, apiKey: aiCfg.apiKey });
          const liveModel = models.find((m) => m.supports_chat !== false)?.id || models[0]?.id || '';
          if (liveModel && liveModel !== activeModel) {
            console.warn(`[AI auto-heal] Model "${activeModel}" not loaded; switching to live model "${liveModel}"`);
            // Persist unpinned model in DB so future calls follow whatever model the box loads
            db.prepare(`
              INSERT INTO ai_config (id, base_url, encrypted_api_key, model, updated_at)
              VALUES ('default', ?, ?, '', ?)
              ON CONFLICT(id) DO UPDATE SET model = '', updated_at = excluded.updated_at
            `).run(
              aiCfg.baseUrl,
              aiCfg.apiKey ? encryptSecret({ apiKey: aiCfg.apiKey }) : null,
              new Date().toISOString()
            );
            activeModel = liveModel;
            res = await sendRequest(activeModel);
            if (!res.ok) {
              if (isProactive && (res.status === 429 || res.status === 503 || res.status === 529 || res.status === 408 || res.status === 504)) {
                const waitMs = recordProactiveBusy(res.headers.get('retry-after'), `HTTP ${res.status}`);
                throw new AiBusyError(`Gateway busy (${res.status})`, waitMs, res.status);
              }
              const retryErr = await res.text().catch(() => res.statusText);
              throw new Error(`Personal AI request failed (${res.status}): ${retryErr.slice(0, 200)}`);
            }
          } else {
            throw new Error(`Personal AI request failed (${res.status}): ${errText.slice(0, 200)}`);
          }
        } catch (healErr) {
          if (healErr instanceof AiBusyError) throw healErr;
          if (healErr instanceof Error && healErr.message.startsWith('Personal AI request failed')) {
            throw healErr;
          }
          throw new Error(`Personal AI request failed (${res.status}): ${errText.slice(0, 200)}`);
        }
      } else {
        throw new Error(`Personal AI request failed (${res.status}): ${errText.slice(0, 200)}`);
      }
    }

    if (isProactive) {
      clearProactiveBusy();
    }

    const data = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    let content = data.choices?.[0]?.message?.content || '';
    // Strip any stray <think>...</think> blocks if present
    content = content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    return {
      content,
      model: typeof data.model === 'string' && data.model ? data.model : activeModel,
      baseUrl: aiCfg.baseUrl,
      provider: 'tiiny',
    };
  } finally {
    if (!isProactive) {
      activeInteractiveCalls = Math.max(0, activeInteractiveCalls - 1);
    }
  }
}

async function callAi(
  messages: ChatMessage[],
  options: {
    temperature?: number;
    maxTokens?: number;
    thinking?: boolean;
    priority?: AiRequestPriority;
  } = {}
): Promise<string> {
  return (await runAiChat(messages, options)).content;
}

export function parseJsonLoose<T>(raw: string, fallback: T): T {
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

function getSentStyleExamples(accountId: string, preferredLanguage?: DetectedLanguageCode | null): {
  text: string;
  crossLanguageOnly: boolean;
} {
  const profile = getProfileRow();
  if (!profile.learn_from_sent) return { text: '', crossLanguageOnly: false };

  const sentMsgs = db
    .prepare(
      `SELECT subject, body_text FROM messages
       WHERE account_id = ? AND is_from_me = 1
       ORDER BY sent_at DESC LIMIT 12`
    )
    .all(accountId) as Array<{ subject: string; body_text: string }>;

  if (sentMsgs.length === 0) return { text: '', crossLanguageOnly: false };

  let chosen = sentMsgs.slice(0, 3);
  let crossLanguageOnly = false;
  if (preferredLanguage) {
    const sameLang = sentMsgs.filter((m) => detectEmailLanguage(m.body_text) === preferredLanguage);
    if (sameLang.length > 0) {
      chosen = sameLang.slice(0, 3);
    } else {
      chosen = sentMsgs.slice(0, 2);
      crossLanguageOnly = true;
    }
  }

  return {
    text: chosen
      .map((m, i) => `Example ${i + 1} (Subject: ${m.subject}):\n${m.body_text.slice(0, 450)}`)
      .join('\n\n'),
    crossLanguageOnly,
  };
}

function resolveAccountSignOff(accountId: string | null | undefined, profile: ProfileRow): {
  signOff: string;
  hasDedicatedSignature: boolean;
  accountEmail?: string;
} {
  if (accountId) {
    const acc = db
      .prepare('SELECT email, signature, signature_enabled FROM accounts WHERE id = ?')
      .get(accountId) as { email?: string; signature?: string; signature_enabled?: number } | undefined;
    if (acc) {
      if (acc.signature_enabled !== 0 && acc.signature?.trim()) {
        return { signOff: acc.signature.trim(), hasDedicatedSignature: true, accountEmail: acc.email };
      }
      return { signOff: profile.sign_off, hasDedicatedSignature: false, accountEmail: acc.email };
    }
  }
  return { signOff: profile.sign_off, hasDedicatedSignature: false };
}

function buildPersonaSystemBlock(
  profile: ProfileRow,
  styleExamples: string | { text: string; crossLanguageOnly: boolean },
  accountSignOff?: { signOff: string; hasDedicatedSignature: boolean; accountEmail?: string },
  requiredLanguage?: DetectedLanguageCode | null
): string {
  const styleDesc: Record<string, string> = {
    concise: 'Concise, clear, modern, zero fluff, respects the reader’s time.',
    warm: 'Warm, approachable, friendly yet clear and organized.',
    direct: 'Direct, crisp, executive-style, straight to decisions and next steps.',
    formal: 'Polite, structured, and professionally formal.',
  };

  const samplesText = typeof styleExamples === 'string' ? styleExamples : styleExamples.text;
  const crossLanguageOnly = typeof styleExamples === 'string' ? false : styleExamples.crossLanguageOnly;

  const signOffInstruction = accountSignOff?.hasDedicatedSignature
    ? `Sending mailbox (${accountSignOff.accountEmail || 'active account'}) automatically appends this signature block on send:\n${accountSignOff.signOff}\nEnd your reply naturally with a short closing line matching the email's language (e.g. "Best," in English, "Met vriendelijke groet," in Dutch) — do NOT repeat the full multi-line title/company signature block in the body.`
    : `Preferred sign-off:\n${accountSignOff?.signOff || profile.sign_off}\n(If this sign-off is in a different language than the email you are writing, adapt the closing phrase naturally to match the email's language.)`;

  const languageGuard = requiredLanguage
    ? `CRITICAL LANGUAGE RULE: The target email language is ${getLanguageLabel(requiredLanguage)}. You MUST write the entire email (greeting, body, and closing) strictly in ${getLanguageLabel(requiredLanguage)}. NEVER switch to Dutch, Chinese, or any other language just because the user's bio, sign-off, memories, or writing samples are in another language.`
    : `CRITICAL LANGUAGE RULE: Always write the entire reply (greeting, body, and closing) strictly in the exact same language as the latest incoming email (English, Dutch, German, French, Spanish, Chinese, Japanese, etc.), ignoring the language of the user's bio, sign-off, or writing samples.`;

  const sampleHeader = crossLanguageOnly
    ? `Samples of how ${profile.display_name} writes (for brevity and rhythm ONLY — IGNORE the language of these samples and strictly follow the target email language):`
    : `Samples of how ${profile.display_name} actually writes (mirror their rhythm, brevity, and greeting style — always keep the reply in the incoming email's language):`;

  return [
    `You are the personal email AI for ${profile.display_name}.`,
    `About the user: ${profile.role_bio}`,
    `Preferred writing style: ${styleDesc[profile.writing_style] || styleDesc.concise}`,
    languageGuard,
    signOffInstruction,
    profile.custom_facts ? `Personal context & facts (use only when relevant):\n${profile.custom_facts}` : '',
    samplesText ? `${sampleHeader}\n${samplesText}` : '',
    `Rules: Never use cliché filler like "I hope this email finds you well" or "I trust you are doing great". Sound like a thoughtful real person writing quickly and clearly.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

interface ExtractedCommitment {
  direction: 'made_by_me' | 'waiting_on_them';
  summary: string;
  quote?: string;
  dueDate?: string | null;
  dueLabel?: string | null;
  counterpartyName?: string;
  counterpartyEmail?: string;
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
  suggestedEvent?: {
    title: string;
    durationMin?: number;
    preferredTimeHint?: string;
    location?: string;
  } | null;
  commitments?: ExtractedCommitment[];
  extractedMemory?: {
    category?: 'contact' | 'preference' | 'fact';
    scopeKey?: string;
    content?: string;
    evidenceQuote?: string;
  } | null;
}

function persistThreadCommitments(
  thread: ThreadRow,
  messages: MessageRow[],
  rawItems: ExtractedCommitment[] | undefined
): number {
  const now = new Date().toISOString();
  const participants = safeJsonParse<Array<{ name: string; email: string }>>(thread.participants_json, []);
  const accountRow = db.prepare('SELECT email FROM accounts WHERE id = ?').get(thread.account_id) as
    | { email: string }
    | undefined;
  const myEmail = (accountRow?.email || '').toLowerCase();
  const defaultCounterparty =
    [...messages]
      .reverse()
      .find((m) => !m.is_from_me && m.from_email.toLowerCase() !== myEmail) || null;
  const fallbackName =
    defaultCounterparty?.from_name ||
    participants.find((p) => p.email.toLowerCase() !== myEmail)?.name ||
    participants[0]?.name ||
    'Counterparty';
  const fallbackEmail =
    defaultCounterparty?.from_email ||
    participants.find((p) => p.email.toLowerCase() !== myEmail)?.email ||
    participants[0]?.email ||
    '';

  const existingRows = db
    .prepare('SELECT * FROM commitments WHERE thread_id = ?')
    .all(thread.id) as unknown as CommitmentRow[];
  const closedSummaries = new Set(
    existingRows
      .filter((r) => r.status !== 'open')
      .map((r) => `${r.direction}:${r.summary.toLowerCase().trim()}`)
  );

  // Replace open AI-extracted commitments for this thread cleanly
  db.prepare("DELETE FROM commitments WHERE thread_id = ? AND status = 'open'").run(thread.id);

  const items = Array.isArray(rawItems) ? rawItems.slice(0, 3) : [];
  let savedCount = 0;

  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const direction: 'made_by_me' | 'waiting_on_them' | null =
      raw.direction === 'made_by_me' || raw.direction === 'waiting_on_them' ? raw.direction : null;
    const summary = String(raw.summary || '').trim().slice(0, 140);
    if (!direction || summary.length < 4) continue;

    const dedupeKey = `${direction}:${summary.toLowerCase()}`;
    if (closedSummaries.has(dedupeKey)) continue;

    const quote = String(raw.quote || '').trim().slice(0, 160);
    const dueDate =
      raw.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(String(raw.dueDate).trim())
        ? String(raw.dueDate).trim()
        : null;
    const dueLabel = raw.dueLabel ? String(raw.dueLabel).trim().slice(0, 48) : null;
    const cpName = String(raw.counterpartyName || fallbackName).trim().slice(0, 80);
    const cpEmail = String(raw.counterpartyEmail || fallbackEmail).trim().toLowerCase().slice(0, 120);

    // Anchor promised_at to the latest relevant message in that direction
    const anchorMsg =
      direction === 'made_by_me'
        ? [...messages].reverse().find((m) => Boolean(m.is_from_me)) || messages[messages.length - 1]
        : [...messages].reverse().find((m) => !m.is_from_me) || messages[messages.length - 1];
    const promisedAt = anchorMsg?.sent_at || thread.last_message_at || now;

    db.prepare(`
      INSERT INTO commitments (
        id, account_id, thread_id, direction, counterparty_name, counterparty_email,
        summary, quote, due_date, due_label, promised_at, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
    `).run(
      `cmt-${crypto.randomUUID().slice(0, 12)}`,
      thread.account_id,
      thread.id,
      direction,
      cpName,
      cpEmail,
      summary,
      quote,
      dueDate,
      dueLabel,
      promisedAt,
      now,
      now
    );
    savedCount++;
  }

  db.prepare('UPDATE threads SET commitments_scanned = 1 WHERE id = ?').run(thread.id);
  return savedCount;
}

function stripQuotedReplyHistory(raw: string, maxChars = 1100): string {
  if (!raw) return '';
  let text = raw.replace(/\r\n/g, '\n');
  const cutPatterns = [
    /\n-{3,}\s*Original Message\s*-{3,}[\s\S]*$/i,
    /\n_{4,}[\s\S]*$/,
    /\nOn\s+[^\n]{6,120}\s+wrote:\s*\n[\s\S]*$/i,
    /\n在\s*20\d{2}[^\n]{4,80}(?:写道|写到)[:：]\s*\n[\s\S]*$/,
    /\n发件人[:：]\s*[^\n]+\n发送时间[:：][\s\S]*$/,
    /\nFrom:\s*[^\n]+\nSent:\s*[^\n]+\nTo:\s*[\s\S]*$/i,
  ];
  for (const re of cutPatterns) {
    const idx = text.search(re);
    if (idx > 24) {
      text = text.slice(0, idx);
    }
  }
  text = text
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('>'))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return (text || raw.trim()).slice(0, maxChars);
}

function formatToHeader(m: MessageRow): string {
  if (!m.is_from_me) return '';
  const recipients = safeJsonParse<Array<{ name?: string; email?: string }>>(m.to_json, []);
  if (recipients.length === 0) return '';
  const label = recipients
    .slice(0, 2)
    .map((r) => (r.name ? `${r.name} <${r.email || ''}>` : r.email || ''))
    .filter(Boolean)
    .join(', ');
  return label ? `\nTo: ${label}` : '';
}

function buildCompactThreadDigest(messages: MessageRow[], maxTotalChars = 1200): string {
  if (messages.length === 0) return '';
  if (messages.length === 1) {
    const m = messages[0];
    return `From: ${m.from_name || m.from_email} <${m.from_email}>${m.is_from_me ? ' (USER)' : ''}${formatToHeader(m)}\nDate: ${m.sent_at}\n${stripQuotedReplyHistory(m.body_text, maxTotalChars)}`;
  }
  const latest = messages[messages.length - 1];
  const earlier = messages.slice(Math.max(0, messages.length - 4), -1);
  const latestBudget = Math.floor(maxTotalChars * 0.68);
  const perEarlierBudget = Math.max(140, Math.floor((maxTotalChars - latestBudget) / earlier.length));
  const earlierText = earlier
    .map(
      (m) =>
        `[Earlier] ${m.from_name || m.from_email}${m.is_from_me ? ' (USER)' : ''} (${m.sent_at.slice(0, 10)}): ${stripQuotedReplyHistory(m.body_text, perEarlierBudget).replace(/\s+/g, ' ')}`
    )
    .join('\n');
  const latestText = `[Latest] From: ${latest.from_name || latest.from_email} <${latest.from_email}>${latest.is_from_me ? ' (USER)' : ''}${formatToHeader(latest)}\nDate: ${latest.sent_at}\n${stripQuotedReplyHistory(latest.body_text, latestBudget)}`;
  return `${earlierText}\n${latestText}`;
}

interface CompactBatchTriageItem {
  i?: number;
  id?: string;
  cat?: TriageResult['category'];
  category?: TriageResult['category'];
  urg?: TriageResult['urgency'];
  urgency?: TriageResult['urgency'];
  reply?: boolean;
  needsReply?: boolean;
  sum?: string;
  oneLineSummary?: string;
  brief?: string[];
  actions?: Array<{ text?: string; dueDate?: string }>;
  actionItems?: Array<{ text?: string; dueDate?: string }>;
  dates?: Array<{ label?: string; date?: string; type?: string }>;
  tags?: string[];
  intentChips?: string[];
  rules?: string[];
  matchedRuleIds?: string[];
  event?: TriageResult['suggestedEvent'];
  suggestedEvent?: TriageResult['suggestedEvent'];
  cmts?: Array<{
    dir?: 'made_by_me' | 'waiting_on_them' | 'me' | 'them';
    direction?: 'made_by_me' | 'waiting_on_them';
    sum?: string;
    summary?: string;
    quote?: string;
    due?: string | null;
    dueDate?: string | null;
    dueLabel?: string | null;
    counterpartyName?: string;
    counterpartyEmail?: string;
  }>;
  commitments?: ExtractedCommitment[];
  mem?: {
    c?: 'contact' | 'preference' | 'fact';
    category?: 'contact' | 'preference' | 'fact';
    s?: string;
    scopeKey?: string;
    t?: string;
    content?: string;
    q?: string;
    evidenceQuote?: string;
  } | null;
}

function normalizeCompactTriageItem(raw: CompactBatchTriageItem): Partial<TriageResult> {
  const rawCmts = Array.isArray(raw.commitments)
    ? raw.commitments
    : Array.isArray(raw.cmts)
      ? raw.cmts.map((c) => ({
          direction:
            c.direction ||
            (c.dir === 'me' || c.dir === 'made_by_me'
              ? 'made_by_me'
              : c.dir === 'them' || c.dir === 'waiting_on_them'
                ? 'waiting_on_them'
                : ('waiting_on_them' as const)),
          summary: String(c.summary || c.sum || '').trim(),
          quote: String(c.quote || '').trim(),
          dueDate: (c.dueDate ?? c.due ?? null) || null,
          dueLabel: c.dueLabel || null,
          counterpartyName: c.counterpartyName,
          counterpartyEmail: c.counterpartyEmail,
        }))
      : undefined;

  const rawMem = raw.mem && typeof raw.mem === 'object' ? raw.mem : null;
  const extractedMemory = rawMem
    ? {
        category: rawMem.category || rawMem.c,
        scopeKey: rawMem.scopeKey ?? rawMem.s,
        content: rawMem.content || rawMem.t,
        evidenceQuote: rawMem.evidenceQuote || rawMem.q,
      }
    : null;

  return {
    category: raw.category || raw.cat,
    urgency: raw.urgency || raw.urg,
    needsReply: raw.needsReply ?? raw.reply,
    oneLineSummary: raw.oneLineSummary || raw.sum,
    brief: raw.brief,
    actionItems: (raw.actionItems || raw.actions) as TriageResult['actionItems'],
    dates: raw.dates as TriageResult['dates'],
    tags: raw.tags,
    intentChips: raw.intentChips,
    matchedRuleIds: raw.matchedRuleIds || raw.rules,
    suggestedEvent: raw.suggestedEvent ?? raw.event ?? null,
    commitments: rawCmts,
    extractedMemory,
  };
}

function resolveSenderPreference(lastMsg: MessageRow | undefined): SenderPreferenceRow | undefined {
  const senderEmail = (lastMsg?.from_email || '').toLowerCase();
  const senderDomain = senderEmail.includes('@') ? senderEmail.split('@')[1] : '';
  if (!senderEmail) return undefined;
  return db
    .prepare(
      'SELECT * FROM sender_preferences WHERE email_or_domain = ? OR email_or_domain = ? ORDER BY match_type DESC LIMIT 1'
    )
    .get(senderEmail, senderDomain) as unknown as SenderPreferenceRow | undefined;
}

function tryDeterministicFastTriage(
  thread: ThreadRow,
  messages: MessageRow[],
  activeRules: RuleRow[],
  senderPref: SenderPreferenceRow | undefined
): Partial<TriageResult> | null {
  if (messages.length !== 1) return null;
  if (senderPref?.is_vip) return null;
  // Never bypass LLM if the user defined custom non-preset rules that might match arbitrary conditions
  const hasCustomRules = activeRules.some((r) => !r.is_preset);
  if (hasCustomRules) return null;

  const msg = messages[0];
  if (!msg || msg.is_from_me) return null;
  const cleanBody = stripQuotedReplyHistory(msg.body_text, 600).replace(/\s+/g, ' ').trim();
  const hasCjk = /[\u4e00-\u9fff]/.test(`${thread.subject} ${cleanBody.slice(0, 120)}`);

  // 1. Short single-purpose 2FA / OTP verification emails
  const otpCode = extractOtpCode(thread.subject, cleanBody || thread.snippet);
  if (otpCode && cleanBody.length < 750) {
    return {
      category: 'fyi',
      urgency: 'normal',
      needsReply: false,
      oneLineSummary: hasCjk
        ? `验证码 ${otpCode} — ${msg.from_name || msg.from_email}`
        : `Verification code ${otpCode} from ${msg.from_name || msg.from_email}`,
      brief: [],
      actionItems: [],
      dates: [],
      matchedRuleIds: [],
    };
  }

  // 2. Obvious bulk marketing / automated newsletters (via List-Unsubscribe header or explicit unsubscribe footer)
  const senderSignal = `${msg.from_email} ${msg.from_name}`.toLowerCase();
  const hasUnsubscribeSignal =
    Boolean(msg.list_unsubscribe) ||
    /\b(?:unsubscribe|manage\s+(?:your\s+)?(?:email\s+)?preferences|update\s+subscription\s+preferences|opt[ -]?out)\b|取消订阅|退订/i.test(
      msg.body_text || ''
    );
  const isAutomatedNewsletterSender =
    hasUnsubscribeSignal &&
    /(?:noreply|no-reply|newsletter|smartbrief|digest|marketing|promotions|updates@|news@|substack|beehiiv|mailchimp|edm)/i.test(
      senderSignal
    );
  const looksTransactionalOrFinancial =
    /(?:invoice|receipt|bill|statement|contract|nda|msa|offer|interview|security|password|alert|发票|账单|报销|合同|面试|告警)/i.test(
      `${thread.subject} ${cleanBody.slice(0, 300)}`
    );

  if (isAutomatedNewsletterSender && !looksTransactionalOrFinancial) {
    const promoRule = activeRules.find((r) => r.id === 'rule-promo-archive');
    return {
      category: 'digest',
      urgency: 'low',
      needsReply: false,
      oneLineSummary: (cleanBody || thread.snippet || thread.subject).slice(0, 105),
      brief: [],
      actionItems: [],
      dates: [],
      matchedRuleIds: promoRule ? [promoRule.id] : [],
    };
  }

  return null;
}

function resolveExistingLabelIds(): Set<string> {
  const rows = db.prepare('SELECT id FROM labels').all() as Array<{ id: string }>;
  return new Set(rows.map((r) => r.id));
}

function filterRunnableRules(rules: RuleRow[]): RuleRow[] {
  const hasLabelRule = rules.some((r) => r.action_type === 'label');
  if (!hasLabelRule) return rules;
  const existingLabelIds = resolveExistingLabelIds();
  return rules.filter((r) => {
    if (r.action_type !== 'label') return true;
    return Boolean(r.target_label_id && existingLabelIds.has(r.target_label_id));
  });
}

function persistTriageResult(
  thread: ThreadRow,
  messages: MessageRow[],
  activeRules: RuleRow[],
  profile: ProfileRow,
  senderPref: SenderPreferenceRow | undefined,
  parsed: Partial<TriageResult>
): ThreadRow {
  const lastMsg = messages[messages.length - 1];
  const lastIsFromMe = Boolean(lastMsg?.is_from_me);

  const fallback: TriageResult = {
    category: lastIsFromMe ? 'waiting' : 'priority',
    urgency: 'normal',
    needsReply: !lastIsFromMe,
    oneLineSummary: (stripQuotedReplyHistory(lastMsg?.body_text || '', 120) || thread.snippet).replace(/\s+/g, ' ').slice(0, 100),
    brief: [],
    actionItems: [],
    dates: [],
    tags: [],
    intentChips: lastIsFromMe
      ? ['Send polite follow-up', 'Ask for status update']
      : ['Reply & confirm', 'Ask for more details', 'Decline politely'],
    matchedRuleIds: [],
  };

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
  const matchedNotifyRules: RuleRow[] = [];
  const matchedLabelIds = new Set<string>();
  const existingLabelIds = activeRules.some((r) => r.action_type === 'label') ? resolveExistingLabelIds() : null;
  let shouldStar = Boolean(thread.is_starred);
  let shouldArchive = Boolean(thread.is_archived);
  let shouldSpam = Boolean(thread.is_spam);

  for (const rid of matchedRuleIds) {
    const rule = activeRules.find((r) => r.id === rid);
    if (!rule) continue;
    if (rule.action_type === 'label') {
      if (!rule.target_label_id || !existingLabelIds?.has(rule.target_label_id)) {
        console.warn(
          `[AI Rules] Skipping Apply label rule "${rule.name}" (${rule.id}): target label ${rule.target_label_id || '(none)'} is unavailable.`
        );
        continue;
      }
      matchedLabelIds.add(rule.target_label_id);
      matchedRules.push({ ruleId: rule.id, ruleName: rule.name, action: rule.action_type });
      continue;
    }
    matchedRules.push({ ruleId: rule.id, ruleName: rule.name, action: rule.action_type });
    if (rule.action_type === 'star') shouldStar = true;
    if (rule.action_type === 'archive') shouldArchive = true;
    if (rule.action_type === 'categorize' && rule.target_category && ['priority', 'waiting', 'fyi', 'digest'].includes(rule.target_category)) {
      category = rule.target_category as TriageResult['category'];
    }
    if (rule.action_type === 'highlight') urgency = 'high';
    if (rule.action_type === 'notify') matchedNotifyRules.push(rule);
  }

  // Apply deterministic sender guardrails (VIP / Always-Category / Mute) — always override LLM variance
  if (senderPref && !lastIsFromMe) {
    if (senderPref.is_vip) {
      category = 'priority';
      urgency = 'high';
      shouldStar = true;
      matchedRules.push({ ruleId: senderPref.id, ruleName: `VIP sender (${senderPref.email_or_domain})`, action: 'star' });
    }
    if (senderPref.forced_category === 'spam') {
      shouldSpam = true;
    } else if (
      senderPref.forced_category &&
      ['priority', 'waiting', 'fyi', 'digest'].includes(senderPref.forced_category)
    ) {
      category = senderPref.forced_category as TriageResult['category'];
      matchedRules.push({
        ruleId: senderPref.id,
        ruleName: `Always ${senderPref.forced_category} (${senderPref.email_or_domain})`,
        action: 'categorize',
      });
    }
    if (senderPref.is_muted) {
      shouldArchive = true;
    }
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

  const oneLineSummary = String(parsed.oneLineSummary || brief[0] || fallback.oneLineSummary).trim().slice(0, 150);

  // Build Instant Event suggestion when scheduling/meeting intent is present (and no .ics invite already exists)
  const existingSuggested = safeJsonParse<SuggestedEvent | null>(thread.ai_suggested_event_json, null);
  const hasNativeIcs = messages.some((m) => Boolean(m.calendar_invite_json));
  let suggestedEvent: SuggestedEvent | null = existingSuggested?.createdEventId ? existingSuggested : null;

  if (!suggestedEvent && !hasNativeIcs && !shouldSpam && !shouldArchive && category !== 'digest') {
    const rawEv = parsed.suggestedEvent && typeof parsed.suggestedEvent === 'object' ? parsed.suggestedEvent : null;
    const looksLikeScheduling =
      Boolean(rawEv?.title) ||
      (/\b(meet|meeting|call|sync up|catch up|schedule a|availability|coffee|demo|kickoff|times? work|grab time)\b|约时间|约个|开个会|碰一下|有空聊|方便聊|约会议/i.test(
        `${thread.subject}\n${lastMsg?.body_text?.slice(0, 1200) || ''}`
      ) &&
        needsReply);

    if (looksLikeScheduling) {
      const durationMin = Math.max(15, Math.min(180, Number(rawEv?.durationMin) || 30));
      const accRow = db.prepare('SELECT email FROM accounts WHERE id = ?').get(thread.account_id) as
        | { email: string }
        | undefined;
      const myEmail = (accRow?.email || '').toLowerCase();
      const participants = safeJsonParse<Array<{ name: string; email: string }>>(thread.participants_json, []);
      const attendees = participants
        .filter((p) => p.email && p.email.toLowerCase() !== myEmail)
        .slice(0, 6);

      let proposedSlots: SuggestedEvent['proposedSlots'] = [];
      try {
        const avail = computeFreeSlots({ daysAhead: 7, durationMin });
        proposedSlots = avail.freeSlots.slice(0, 3).map((slot) => {
          const start = new Date(slot.startIso);
          const end = new Date(Math.min(new Date(slot.endIso).getTime(), start.getTime() + durationMin * 60000));
          return {
            startIso: start.toISOString(),
            endIso: end.toISOString(),
            dayLabel: slot.dayLabel,
            timeRange: `${start.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })} – ${end.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`,
          };
        });
      } catch {
        // fallback empty slots
      }

      const cleanTitle = (
        rawEv?.title ||
        thread.subject.replace(/^(re|fwd?):\s*/i, '').trim() ||
        'Quick sync'
      ).slice(0, 80);

      if (proposedSlots.length > 0) {
        suggestedEvent = {
          title: cleanTitle,
          durationMin,
          location: rawEv?.location ? String(rawEv.location).trim().slice(0, 120) : null,
          preferredTimeHint: rawEv?.preferredTimeHint ? String(rawEv.preferredTimeHint).trim().slice(0, 80) : null,
          attendees,
          proposedSlots,
        };
      }
    }
  }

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
        ai_suggested_event_json = ?,
        is_starred = ?,
        is_archived = ?,
        is_spam = ?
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
    suggestedEvent ? JSON.stringify(suggestedEvent) : null,
    shouldStar ? 1 : 0,
    shouldArchive ? 1 : 0,
    shouldSpam ? 1 : 0,
    thread.id
  );

  if (matchedLabelIds.size > 0) {
    const nowIso = new Date().toISOString();
    const checkLabelStmt = db.prepare('SELECT 1 FROM labels WHERE id = ?');
    const insertThreadLabelStmt = db.prepare(
      'INSERT OR IGNORE INTO thread_labels (thread_id, label_id, created_at) VALUES (?, ?, ?)'
    );
    for (const labelId of matchedLabelIds) {
      if (!checkLabelStmt.get(labelId)) continue;
      insertThreadLabelStmt.run(thread.id, labelId, nowIso);
    }
  }

  if (!shouldSpam && !shouldArchive && category !== 'digest') {
    persistThreadCommitments(thread, messages, parsed.commitments);
  } else {
    db.prepare('UPDATE threads SET commitments_scanned = 1 WHERE id = ?').run(thread.id);
  }

  // Lightweight zero-extra-call auto-memory extraction (strictly guardrailed by verbatim evidence check)
  if (profile.auto_memory_enabled !== 0 && parsed.extractedMemory) {
    const effectiveThread: ThreadRow = {
      ...thread,
      ai_category: category,
      is_archived: shouldArchive ? 1 : 0,
      is_spam: shouldSpam ? 1 : 0,
    };
    if (isEligibleForAutoMemory(effectiveThread, messages)) {
      validateAndSaveExtractedMemory(parsed.extractedMemory, effectiveThread, messages);
    }
  }
  db.prepare('UPDATE threads SET memory_scanned = 1 WHERE id = ?').run(thread.id);

  if (!shouldSpam) {
    if (!shouldArchive) {
      void (async () => {
        const alreadyNotified = new Set<string>();
        for (const nRule of matchedNotifyRules) {
          const ids = await notifyCustomRuleMatch({
            ruleId: nRule.id,
            ruleName: nRule.name,
            notifyChannelId: nRule.notify_channel_id || null,
            threadId: thread.id,
          });
          for (const id of ids) alreadyNotified.add(id);
        }
        await notifyRealtimeVipOrUrgentThread(thread.id, alreadyNotified);
      })();
    }
    scheduleBackgroundEnrichment({
      threadId: thread.id,
      subject: thread.subject,
      category,
      shouldArchive,
      autoAnalyzeAttachments: profile.auto_analyze_attachments !== 0,
      autoCollectExpenses: profile.auto_collect_expenses !== 0,
    });
  }

  return db.prepare('SELECT * FROM threads WHERE id = ?').get(thread.id) as unknown as ThreadRow;
}

export async function triageThread(
  threadId: string,
  options: { priority?: AiRequestPriority; allowFastPath?: boolean } = {}
): Promise<ThreadRow> {
  const priority = options.priority ?? 0;
  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(threadId) as ThreadRow | undefined;
  if (!thread) throw new Error('Thread not found');

  const messages = db
    .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY sent_at ASC')
    .all(threadId) as unknown as MessageRow[];

  const activeRules = filterRunnableRules(
    db.prepare('SELECT * FROM rules WHERE enabled = 1 ORDER BY created_at ASC').all() as unknown as RuleRow[]
  );

  const profile = getProfileRow();
  const lastMsg = messages[messages.length - 1];
  const lastIsFromMe = Boolean(lastMsg?.is_from_me);
  const senderPref = resolveSenderPreference(lastMsg);

  if (options.allowFastPath) {
    const fast = tryDeterministicFastTriage(thread, messages, activeRules, senderPref);
    if (fast) {
      return persistTriageResult(thread, messages, activeRules, profile, senderPref, fast);
    }
  }

  const langRule =
    profile.summary_language === 'zh'
      ? 'Write sum, brief, and actions in concise Chinese.'
      : profile.summary_language === 'en'
        ? 'Write sum, brief, and actions in concise English.'
        : 'Write sum, brief, and actions strictly in the EXACT same language as the email itself (e.g., English for English, Dutch for Dutch, German for German, French for French, Chinese for Chinese).';

  const threadText = buildCompactThreadDigest(messages, 1800);
  const rulesBlock =
    activeRules.length > 0
      ? activeRules.map((r) => `- id="${r.id}" | "${r.instruction}"`).join('\n')
      : '(none)';
  const todayStr = new Date().toISOString().slice(0, 10);

  const prompt = `Today=${todayStr}. Triage this email thread into compact JSON. ${langRule}
Subject: ${thread.subject}
LatestByUser: ${lastIsFromMe ? 'YES' : 'NO'}
Thread:
${threadText}

ActiveRules:
${rulesBlock}

Categories:
- "priority": Real person email needing attention, reply, or decision.
- "waiting": Latest message sent by USER awaiting reply.
- "fyi": Informational notice/update/alert needing no reply.
- "digest": Newsletters, receipts, bills, promos, automated digests.

Return ONLY valid JSON (OMIT optional keys brief/actions/dates/rules/event/cmts/mem when empty!):
- cmts: ALWAYS extract concrete unfulfilled promises in human emails (never newsletters/promos/OTPs): dir="made_by_me" when USER promised to send/deliver something, or dir="waiting_on_them" when the other person promised to send/sign/stamp/return something to USER (e.g. "will return signed NDA Monday" / "周五前盖章回传").
- mem (OMIT for 90%+ of emails): ONLY if a real human email clearly states a durable sender role/company from their signature or a lasting project/user fact (NEVER prices, OTPs, meeting times, promos, or transient updates), include {"c":"contact"|"fact","s":"sender email or empty","t":"<=80 char durable fact","q":"exact verbatim substring copied from email"}.
{"cat":"priority"|"waiting"|"fyi"|"digest","urg":"high"|"normal"|"low","reply":true|false,"sum":"1 crisp sentence <=100 chars","brief":["optional 2 short bullets if multi-message or detailed"],"actions":[{"text":"task","dueDate":"Dec 12"}],"dates":[{"label":"milestone","date":"Dec 12","type":"deadline"|"event"|"bill"}],"rules":["matching rule id"],"event":{"title":"meeting title","durationMin":30,"preferredTimeHint":"Thu 2pm"},"cmts":[{"dir":"made_by_me"|"waiting_on_them","sum":"5-12 word unfulfilled promise","quote":"<=70 chars","due":"YYYY-MM-DD"}],"mem":{"c":"contact","s":"sender@example.com","t":"durable role/company","q":"exact verbatim quote"}}`;

  const raw = await callAi(
    [
      {
        role: 'system',
        content: 'Email triage engine. Output strict compact JSON only. Omit empty arrays and null fields.',
      },
      { role: 'user', content: prompt },
    ],
    { temperature: 0.12, maxTokens: 650, thinking: false, priority }
  );

  const rawObj = parseJsonLoose<CompactBatchTriageItem>(raw, {});
  return persistTriageResult(thread, messages, activeRules, profile, senderPref, normalizeCompactTriageItem(rawObj));
}

async function triageThreadsMicroBatch(
  threadIds: string[],
  options: { priority: AiRequestPriority; onEachCompleted?: () => void }
): Promise<void> {
  if (threadIds.length === 0) return;
  if (threadIds.length === 1) {
    await triageThread(threadIds[0], { priority: options.priority, allowFastPath: true });
    options.onEachCompleted?.();
    return;
  }

  const activeRules = filterRunnableRules(
    db.prepare('SELECT * FROM rules WHERE enabled = 1 ORDER BY created_at ASC').all() as unknown as RuleRow[]
  );
  const profile = getProfileRow();

  const prepared: Array<{
    thread: ThreadRow;
    messages: MessageRow[];
    senderPref: SenderPreferenceRow | undefined;
    lastIsFromMe: boolean;
    digestText: string;
  }> = [];

  for (const tid of threadIds) {
    const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(tid) as ThreadRow | undefined;
    if (!thread) {
      options.onEachCompleted?.();
      continue;
    }
    const messages = db
      .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY sent_at ASC')
      .all(tid) as unknown as MessageRow[];
    const lastMsg = messages[messages.length - 1];
    const senderPref = resolveSenderPreference(lastMsg);

    const fast = tryDeterministicFastTriage(thread, messages, activeRules, senderPref);
    if (fast) {
      persistTriageResult(thread, messages, activeRules, profile, senderPref, fast);
      options.onEachCompleted?.();
      continue;
    }

    prepared.push({
      thread,
      messages,
      senderPref,
      lastIsFromMe: Boolean(lastMsg?.is_from_me),
      digestText: buildCompactThreadDigest(messages, prepared.length >= 6 ? 680 : 880),
    });
  }

  if (prepared.length === 0) return;
  if (prepared.length === 1) {
    await triageThread(prepared[0].thread.id, { priority: options.priority });
    options.onEachCompleted?.();
    return;
  }

  const langRule =
    profile.summary_language === 'zh'
      ? 'Write sum, brief, actions in Chinese.'
      : profile.summary_language === 'en'
        ? 'Write sum, brief, actions in English.'
        : 'Strictly match each email’s exact language (e.g., English for English, Dutch for Dutch, German for German, French for French, Chinese for Chinese).';

  const rulesBlock =
    activeRules.length > 0
      ? activeRules.map((r) => `- id="${r.id}" | "${r.instruction}"`).join('\n')
      : '(none)';
  const todayStr = new Date().toISOString().slice(0, 10);

  const itemsBlock = prepared
    .map(
      (item, idx) =>
        `=== EMAIL i=${idx} ===\nSubject: ${item.thread.subject}\nLatestByUser: ${item.lastIsFromMe ? 'YES' : 'NO'}\n${item.digestText}`
    )
    .join('\n\n');

  const prompt = `Today=${todayStr}. Triage ALL ${prepared.length} emails below and return ONLY a JSON array of ${prepared.length} objects (i=0..${prepared.length - 1}). ${langRule}

ActiveRules:
${rulesBlock}

Categories: "priority" (human mail needing attention/reply), "waiting" (latest sent by USER awaiting reply), "fyi" (info/notice needing no reply), "digest" (newsletters, receipts, bills, promos).
Commitment rule (cmts): ALWAYS extract concrete unfulfilled promises in human emails (never newsletters/promos/OTPs): use dir="made_by_me" when USER promised to send/do something, and dir="waiting_on_them" when the other person promised to send/sign/stamp/return something to USER (e.g. "will return signed NDA by Monday" / "周五前盖章回传").
Memory rule (mem — OMIT for 90%+ of emails): ONLY if a human email explicitly states a durable sender role/company in signature or a lasting project fact (NEVER prices, dates, promos, OTPs), add "mem":{"c":"contact"|"fact","s":"sender email or empty","t":"<=80 char fact","q":"exact verbatim substring from email"}.

Schema per item (OMIT brief, actions, dates, rules, event, cmts, mem whenever empty/null to stay fast!):
{"i":0,"cat":"priority"|"waiting"|"fyi"|"digest","urg":"high"|"normal"|"low","reply":true|false,"sum":"1 crisp sentence <=95 chars","brief":["optional max 2 short bullets ONLY for complex/multi-message threads"],"actions":[{"text":"task","dueDate":"Dec 12"}],"dates":[{"label":"event/deadline","date":"Dec 12","type":"deadline"|"event"|"bill"}],"rules":["matching rule id"],"event":{"title":"meeting title","durationMin":30},"cmts":[{"dir":"made_by_me"|"waiting_on_them","sum":"unfulfilled human promise","due":"YYYY-MM-DD"}]}

${itemsBlock}`;

  const raw = await callAi(
    [
      {
        role: 'system',
        content:
          'Fast multi-email triage engine. Output strict valid JSON array `[...]` only. Omit empty optional keys.',
      },
      { role: 'user', content: prompt },
    ],
    {
      temperature: 0.1,
      maxTokens: Math.min(1800, 260 * prepared.length),
      thinking: false,
      priority: options.priority,
    }
  );

  const parsedArr = parseJsonLoose<CompactBatchTriageItem[] | { items?: CompactBatchTriageItem[] }>(raw, []);
  const list: CompactBatchTriageItem[] = Array.isArray(parsedArr)
    ? parsedArr
    : Array.isArray(parsedArr?.items)
      ? parsedArr.items
      : [];

  const byIndex = new Map<number, CompactBatchTriageItem>();
  list.forEach((entry, pos) => {
    if (!entry || typeof entry !== 'object') return;
    const idx = typeof entry.i === 'number' && entry.i >= 0 && entry.i < prepared.length ? entry.i : pos;
    if (!byIndex.has(idx) && idx < prepared.length) {
      byIndex.set(idx, entry);
    }
  });

  for (let idx = 0; idx < prepared.length; idx++) {
    const item = prepared[idx];
    const matched = byIndex.get(idx);
    if (matched && (matched.cat || matched.category || matched.sum || matched.oneLineSummary)) {
      persistTriageResult(
        item.thread,
        item.messages,
        activeRules,
        profile,
        item.senderPref,
        normalizeCompactTriageItem(matched)
      );
      options.onEachCompleted?.();
    } else {
      // Seamless single-thread fallback if batch omitted an item
      await triageThread(item.thread.id, { priority: options.priority });
      options.onEachCompleted?.();
    }
  }
}

const enrichmentQueue: Array<{
  threadId: string;
  subject: string;
  category: string;
  shouldArchive: boolean;
  autoAnalyzeAttachments: boolean;
  autoCollectExpenses: boolean;
  attempts?: number;
}> = [];
let enrichmentWorkerBusy = false;

function scheduleBackgroundEnrichment(task: (typeof enrichmentQueue)[number]) {
  if (enrichmentQueue.some((t) => t.threadId === task.threadId)) return;
  enrichmentQueue.push({ ...task, attempts: task.attempts ?? 0 });
  kickBackgroundEnrichment();
}

export function kickBackgroundEnrichment(): void {
  if (enrichmentWorkerBusy || enrichmentQueue.length === 0) return;
  if (isProactiveAiPaused()) return;
  enrichmentWorkerBusy = true;
  void (async () => {
    try {
      while (enrichmentQueue.length > 0) {
        if (isProactiveAiPaused()) break;
        // Yield GPU bandwidth while an active Organize batch is running
        while (Array.from(organizeJobs.values()).some((j) => j.running)) {
          await new Promise((r) => setTimeout(r, 400));
        }
        if (isProactiveAiPaused()) break;
        const job = enrichmentQueue.shift()!;
        try {
          if (job.autoAnalyzeAttachments && !job.shouldArchive) {
            const unanalyzedAtts = db
              .prepare(
                `SELECT id, content_type, filename, size FROM attachments
                 WHERE thread_id = ? AND is_inline = 0 AND ai_summary IS NULL AND size <= 5242880
                 ORDER BY created_at ASC LIMIT 2`
              )
              .all(job.threadId) as Array<{ id: string; content_type: string; filename: string; size: number }>;

            for (const att of unanalyzedAtts) {
              const isAnalyzable =
                /pdf|image\/(png|jpeg|jpg|webp)|text\/(plain|csv|markdown)|wordprocessingml|spreadsheetml/i.test(
                  att.content_type
                ) || /\.(pdf|docx|xlsx|png|jpe?g|webp|txt|csv|md)$/i.test(att.filename);
              if (
                isAnalyzable &&
                (job.category === 'priority' ||
                  /invoice|receipt|bill|contract|quote|folio|发票|合同|报价/i.test(`${job.subject} ${att.filename}`))
              ) {
                await analyzeAttachment(att.id, false, { priority: 2 });
              }
            }
          }

          if (job.autoCollectExpenses) {
            await tryAutoCollectThreadExpense(job.threadId, true, 2);
          }
        } catch (err) {
          if (err instanceof AiBusyError) {
            // Re-queue cleanly so the periodic retry scheduler picks it up once the box is free
            const nextAttempts = (job.attempts || 0) + 1;
            if (nextAttempts <= 10) {
              enrichmentQueue.unshift({ ...job, attempts: nextAttempts });
            }
            break;
          }
          // non-fatal background enrichment error
        }
      }
    } finally {
      enrichmentWorkerBusy = false;
    }
  })();
}

export async function generateDraftForThread(
  threadId: string,
  options: {
    intent?: string;
    shorthand?: string;
    tone?: 'shorter' | 'warmer' | 'more_formal' | 'direct';
    existingDraft?: string;
  } = {}
): Promise<{ draft: string; usedMemories: SerializedMemory[] }> {
  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(threadId) as ThreadRow | undefined;
  if (!thread) throw new Error('Thread not found');

  const messages = db
    .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY sent_at ASC')
    .all(threadId) as unknown as MessageRow[];

  const profile = getProfileRow();
  const latestIncoming = [...messages].reverse().find((m) => !m.is_from_me) || messages[messages.length - 1];
  const latestTextForLang = latestIncoming
    ? `${stripQuotedReplyHistory(latestIncoming.body_text || '', 1200)}\n${thread.subject || ''}`
    : thread.subject || '';
  const detectedThreadLang = detectEmailLanguage(latestTextForLang);
  const detectedDraftLang = options.existingDraft ? detectEmailLanguage(options.existingDraft) : null;
  const targetLang = options.existingDraft && options.tone ? (detectedDraftLang || detectedThreadLang) : detectedThreadLang;

  const styleExamples = getSentStyleExamples(thread.account_id, targetLang);
  const accountSignOff = resolveAccountSignOff(thread.account_id, profile);
  const { usedMemories, promptBlock: memoryBlock } = recallMemoriesForThread(thread, messages, 5);
  const systemPrompt = `${buildPersonaSystemBlock(profile, styleExamples, accountSignOff, targetLang)}${memoryBlock}`;

  const threadText = messages
    .map(
      (m) =>
        `From: ${m.from_name} <${m.from_email}> ${m.is_from_me ? '(ME)' : ''}\nDate: ${m.sent_at}\n${m.body_text.slice(0, 1800)}`
    )
    .join('\n\n---\n\n');

  const lastIsFromMe = Boolean(messages[messages.length - 1]?.is_from_me);

  const taskLanguageNote = targetLang
    ? `STRICT LANGUAGE REQUIREMENT: Write the entire reply (greeting, body, and sign-off) in ${getLanguageLabel(targetLang)} to match the latest incoming email — ignore the language of the user's profile, memories, or past sent examples unless the user's shorthand instruction explicitly requests a different language. Use natural plain email prose — do NOT use raw Markdown syntax like **bold** asterisks or # headings.`
    : 'STRICT LANGUAGE REQUIREMENT: Write the entire reply (greeting, body, and sign-off) strictly in the exact same language as the latest incoming message in the thread (any language: English, Dutch, German, French, Spanish, Chinese, etc.), ignoring the language of the user’s profile or writing samples unless the user’s shorthand instruction explicitly requests another language. Use natural plain email prose — do NOT use raw Markdown syntax like **bold** asterisks or # headings.';

  const looksLikeScheduling =
    /\b(meet|meeting|call|chat|schedule|available|availability|slot|calendar|sync up|catch up|coffee|demo|kickoff|times? work)\b|约时间|约个|会议|有空|方便|聊聊|日程|几点/i.test(
      `${thread.subject}\n${threadText}\n${options.shorthand || ''}\n${options.intent || ''}`
    );
  let calendarBlock = '';
  if (looksLikeScheduling) {
    try {
      const avail = computeFreeSlots({ daysAhead: 5, durationMin: 30 });
      if (avail.summaryText) {
        calendarBlock = `\n\nUser's REAL calendar free windows (already checked for conflicts — propose 2–3 specific concrete times from these windows instead of vague placeholders):\n${avail.summaryText}`;
      }
    } catch {
      // ignore calendar read errors
    }
  }

  let taskPrompt = '';
  if (options.existingDraft && options.tone) {
    const toneInstructions: Record<string, string> = {
      shorter: 'Make this reply noticeably shorter and tighter while keeping every key fact.',
      warmer: 'Make this reply warmer, friendlier, and more personable while staying natural.',
      more_formal: 'Make this reply more polished and professionally formal.',
      direct: 'Make this reply crisp, direct, and action-oriented with zero filler.',
    };
    taskPrompt = `Rewrite the user's current reply draft for the thread below.\nInstruction: ${toneInstructions[options.tone]}\n${taskLanguageNote}\n\nCurrent draft:\n${options.existingDraft}\n\nEmail thread for context:\nSubject: ${thread.subject}\n${threadText}\n\nReturn ONLY the rewritten email body (no subject line, no quotes, no commentary).`;
  } else if (options.shorthand) {
    taskPrompt = `Expand the user's brief shorthand instruction into a complete, natural email reply. ${taskLanguageNote}${calendarBlock}\n\nUser's shorthand instruction: "${options.shorthand}"\n\nEmail thread:\nSubject: ${thread.subject}\n${threadText}\n\nReturn ONLY the ready-to-send email body (no subject line, no meta explanation).`;
  } else if (options.intent) {
    taskPrompt = `Draft a reply to this thread following this chosen intent: "${options.intent}". ${taskLanguageNote}${calendarBlock}\n\nEmail thread:\nSubject: ${thread.subject}\n${threadText}\n\nReturn ONLY the ready-to-send email body (no subject line, no meta explanation).`;
  } else if (lastIsFromMe) {
    taskPrompt = `The user sent the last message in this thread and hasn't heard back yet. Write a brief, polite, low-pressure follow-up email. ${taskLanguageNote}${calendarBlock}\n\nEmail thread:\nSubject: ${thread.subject}\n${threadText}\n\nReturn ONLY the ready-to-send email body (no subject line, no meta explanation).`;
  } else {
    taskPrompt = `Proactively draft a thoughtful, ready-to-send reply on behalf of ${profile.display_name} addressing every question or request in the latest email. ${taskLanguageNote}${calendarBlock} If a concrete detail isn't certain, leave a clean bracketed placeholder like [confirm/adjust] only when truly necessary.\n\nEmail thread:\nSubject: ${thread.subject}\n${threadText}\n\nReturn ONLY the ready-to-send email body (no subject line, no meta explanation).`;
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

  return { draft: cleaned, usedMemories };
}

export async function composeNewEmailWithAi(params: {
  accountId: string;
  to: string;
  subject: string;
  instruction: string;
}): Promise<{ subject: string; body: string; usedMemories: SerializedMemory[] }> {
  const profile = getProfileRow();
  const composeLang = detectEmailLanguage(`${params.subject}\n${params.instruction}`);
  const styleExamples = getSentStyleExamples(params.accountId, composeLang);
  const accountSignOff = resolveAccountSignOff(params.accountId, profile);
  const { usedMemories, promptBlock: memoryBlock } = recallMemoriesForQuery(
    `${params.to} ${params.subject} ${params.instruction}`,
    4
  );
  const systemPrompt = `${buildPersonaSystemBlock(profile, styleExamples, accountSignOff, composeLang)}${memoryBlock}`;

  const looksLikeScheduling =
    /\b(meet|meeting|call|chat|schedule|available|availability|slot|calendar|sync|coffee|demo|kickoff)\b|约时间|约个|会议|有空|方便|聊聊|日程/i.test(
      `${params.subject}\n${params.instruction}`
    );
  let calendarBlock = '';
  if (looksLikeScheduling) {
    try {
      const avail = computeFreeSlots({ daysAhead: 5, durationMin: 30 });
      if (avail.summaryText) {
        calendarBlock = `\nUser's REAL calendar free windows (propose 2–3 concrete conflict-free times from here):\n${avail.summaryText}`;
      }
    } catch {
      // ignore
    }
  }

  const raw = await callAi(
    [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: `Draft a new email based on the user's shorthand notes.\nRecipient: ${params.to || '(not specified yet)'}\nSubject hint: ${params.subject || '(suggest a crisp subject)'}\nNotes: ${params.instruction}${calendarBlock}\n\nReturn ONLY valid JSON: {"subject": "...", "body": "..."}`,
      },
    ],
    { temperature: 0.45, maxTokens: 600, thinking: false }
  );

  const parsed = parseJsonLoose<{ subject?: string; body?: string }>(raw, {});
  return {
    subject: parsed.subject?.trim() || params.subject || 'Quick note',
    body: parsed.body?.trim() || raw,
    usedMemories,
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

export async function organizeAccountThreads(
  accountId: string,
  forceAll = false,
  options: { proactive?: boolean } = {}
): Promise<OrganizeJobState> {
  const existing = organizeJobs.get(accountId);
  if (existing?.running) return existing;

  const isProactive = options.proactive ?? true;
  if (isProactive && isProactiveAiPaused()) {
    return {
      accountId,
      running: false,
      total: 0,
      completed: 0,
      currentSubject: '',
    };
  }

  const query = forceAll
    ? 'SELECT id, subject FROM threads WHERE account_id = ? AND is_archived = 0 AND is_trashed = 0 AND is_spam = 0 AND snoozed_until IS NULL AND is_sent_only = 0 ORDER BY last_message_at DESC'
    : 'SELECT id, subject FROM threads WHERE account_id = ? AND is_archived = 0 AND is_trashed = 0 AND is_spam = 0 AND snoozed_until IS NULL AND is_sent_only = 0 AND ai_triaged = 0 ORDER BY last_message_at DESC';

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

  // Pass 0 (0ms): Instantly classify obvious 2FA codes & automated newsletters before touching the GPU,
  // so progress ticks immediately and 100% of LLM batch slots go to real human threads.
  const activeRulesForFastPass = filterRunnableRules(
    db.prepare('SELECT * FROM rules WHERE enabled = 1 ORDER BY created_at ASC').all() as unknown as RuleRow[]
  );
  const profileForFastPass = getProfileRow();
  const llmTargets: Array<{ id: string; subject: string }> = [];

  for (const t of targets) {
    const threadRow = db.prepare('SELECT * FROM threads WHERE id = ?').get(t.id) as ThreadRow | undefined;
    if (!threadRow) {
      state.completed = Math.min(state.total, state.completed + 1);
      continue;
    }
    const msgs = db
      .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY sent_at ASC')
      .all(t.id) as unknown as MessageRow[];
    const senderPref = resolveSenderPreference(msgs[msgs.length - 1]);
    const fast = tryDeterministicFastTriage(threadRow, msgs, activeRulesForFastPass, senderPref);
    if (fast) {
      persistTriageResult(threadRow, msgs, activeRulesForFastPass, profileForFastPass, senderPref, fast);
      state.completed = Math.min(state.total, state.completed + 1);
    } else {
      llmTargets.push(t);
    }
  }

  if (llmTargets.length === 0) {
    refreshRuleMatchCounts();
    db.prepare('DELETE FROM briefings WHERE account_id = ?').run(accountId);
    state.running = false;
    state.currentSubject = '';
    return state;
  }

  // Serial edge-optimized batching:
  // The local Tiiny engine executes requests strictly one-by-one serially with ~13s base overhead per call.
  // - Chunk 0 packs 4 newest human emails (~16s) so Onboarding reaches "Ready to dive in" after 1 serial call.
  // - Subsequent chunks pack 6 emails per serial call (~19s each): amortizes per-call overhead 6x while keeping
  //   each call short enough to yield quickly if the user triggers an interactive ⌘K / Draft request.
  const chunks: Array<Array<{ id: string; subject: string }>> = [];
  if (llmTargets.length <= 4) {
    chunks.push(llmTargets);
  } else {
    chunks.push(llmTargets.slice(0, 4));
    for (let offset = 4; offset < llmTargets.length; offset += 6) {
      chunks.push(llmTargets.slice(offset, offset + 6));
    }
  }

  let failureCount = 0;
  let deferredByBusy = false;
  let lastErrorMsg = '';
  try {
    for (let idx = 0; idx < chunks.length; idx++) {
      const group = chunks[idx];
      // Once the newest batch is ready (or in proactive mode), yield the serial edge engine immediately
      // whenever an interactive user request (⌘K / Draft / Agent) is waiting.
      const runAsBackground = isProactive || (!forceAll && idx > 0 && state.completed >= 8);
      if ((runAsBackground && isProactiveAiPaused()) || (idx > 0 && activeInteractiveCalls > 0)) {
        deferredByBusy = true;
        break;
      }
      const chunkPriority: AiRequestPriority = runAsBackground ? 2 : 0;
      state.currentSubject = group[0]?.subject || '';
      try {
        await triageThreadsMicroBatch(
          group.map((g) => g.id),
          {
            priority: chunkPriority,
            onEachCompleted: () => {
              state.completed = Math.min(state.total, state.completed + 1);
            },
          }
        );
      } catch (err) {
        if (err instanceof AiBusyError) {
          deferredByBusy = true;
          break;
        }
        failureCount += group.length;
        lastErrorMsg = err instanceof Error ? err.message : String(err);
        console.error(`[AI micro-batch triage error]`, lastErrorMsg);
        state.completed = Math.min(state.total, state.completed + group.length);
      }
    }
    if (!deferredByBusy && failureCount > 0 && failureCount >= llmTargets.length) {
      state.error = lastErrorMsg.includes('DEVICE_NOT_SELECTED')
        ? 'Personal AI device is not connected. Reconnect your device and click Organize again.'
        : `Personal AI is temporarily unavailable (${lastErrorMsg.slice(0, 90)})`;
    }
    refreshRuleMatchCounts();
    // Invalidate briefing so Today regenerates cleanly with fresh data
    db.prepare('DELETE FROM briefings WHERE account_id = ?').run(accountId);
  } catch (err) {
    if (!(err instanceof AiBusyError)) {
      state.error = err instanceof Error ? err.message : String(err);
    }
  } finally {
    state.running = false;
    state.currentSubject = '';
  }

  return state;
}

/**
 * Periodic retry worker for deferred priority=2 proactive AI tasks
 * (untriaged threads, background attachment summaries, and auto-collected receipts).
 */
export async function processPendingProactiveAi(): Promise<void> {
  if (isProactiveAiPaused()) return;
  kickBackgroundEnrichment();

  const profile = getProfileRow();
  if (!profile?.auto_triage_enabled) return;

  const accountsWithUntriaged = db
    .prepare(
      `SELECT DISTINCT t.account_id
       FROM threads t
       JOIN accounts a ON a.id = t.account_id
       WHERE a.is_active = 1
         AND a.provider != 'demo'
         AND t.ai_triaged = 0
         AND t.is_archived = 0
         AND t.is_trashed = 0
         AND t.is_spam = 0
         AND t.snoozed_until IS NULL
       LIMIT 3`
    )
    .all() as Array<{ account_id: string }>;

  for (const row of accountsWithUntriaged) {
    if (isProactiveAiPaused()) break;
    await organizeAccountThreads(row.account_id, false, { proactive: true });
  }

  // Gently backfill Commitment Radar on already-triaged Priority/Waiting threads (priority=2)
  if (!isProactiveAiPaused()) {
    const accountsWithUnscanned = db
      .prepare(
        `SELECT DISTINCT t.account_id
         FROM threads t
         JOIN accounts a ON a.id = t.account_id
         WHERE a.is_active = 1
           AND a.provider != 'demo'
           AND t.ai_triaged = 1
           AND t.commitments_scanned = 0
           AND t.ai_category IN ('priority', 'waiting')
           AND t.is_archived = 0
           AND t.is_trashed = 0
           AND t.is_spam = 0
         LIMIT 2`
      )
      .all() as Array<{ account_id: string }>;

    for (const row of accountsWithUnscanned) {
      if (isProactiveAiPaused()) break;
      await scanAccountCommitments(row.account_id, { priority: 2, limit: 4 });
    }
  }
}

export async function extractCommitmentsForThread(
  threadId: string,
  options: { priority?: AiRequestPriority } = {}
): Promise<number> {
  const priority = options.priority ?? 2;
  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(threadId) as ThreadRow | undefined;
  if (!thread) return 0;

  const messages = db
    .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY sent_at ASC')
    .all(threadId) as unknown as MessageRow[];
  if (messages.length === 0) {
    db.prepare('UPDATE threads SET commitments_scanned = 1 WHERE id = ?').run(threadId);
    return 0;
  }

  const profile = getProfileRow();
  const langRule =
    profile.summary_language === 'zh'
      ? 'Write summary in concise Chinese.'
      : profile.summary_language === 'en'
        ? 'Write summary in concise English.'
        : 'Write summary in the SAME language as the email.';

  const threadText = messages
    .map(
      (m) =>
        `From: ${m.from_name} <${m.from_email}> ${m.is_from_me ? '(USER)' : ''}\nDate: ${m.sent_at}\n${m.body_text.slice(0, 1600)}`
    )
    .join('\n\n---\n\n');
  const todayStr = new Date().toISOString().slice(0, 10);

  const raw = await callAi(
    [
      {
        role: 'system',
        content:
          'You are a precision Commitment & Follow-up Radar for busy professionals. Extract ONLY concrete, still-unfulfilled promises or deliverables. Never extract newsletters, receipts, promotions, or completed items. Output strict JSON only.',
      },
      {
        role: 'user',
        content: `Today is ${todayStr}. ${langRule}
Subject: ${thread.subject}

Thread:
${threadText}

Return ONLY valid JSON:
{
  "commitments": [
    {
      "direction": "made_by_me" | "waiting_on_them",
      "summary": "Crisp 5-14 word deliverable (e.g. 'Send updated Q1 pricing deck' or 'Sign and return MSA contract')",
      "quote": "Short verbatim excerpt <= 85 chars",
      "dueDate": "YYYY-MM-DD resolved from Today=${todayStr}, or null",
      "dueLabel": "Short human due hint like 'Thu, Dec 10' or 'End of week' or null",
      "counterpartyName": "Other person's name",
      "counterpartyEmail": "Other person's email"
    }
  ]
}
If there are no open unfulfilled commitments, return {"commitments": []}.`,
      },
    ],
    { temperature: 0.1, maxTokens: 1200, thinking: false, priority }
  );

  const parsed = parseJsonLoose<{ commitments?: ExtractedCommitment[] }>(raw, { commitments: [] });
  return persistThreadCommitments(thread, messages, parsed.commitments);
}

export async function scanAccountCommitments(
  accountId: string,
  options: { priority?: AiRequestPriority; limit?: number; rescan?: boolean } = {}
): Promise<{ scanned: number; found: number }> {
  const priority = options.priority ?? 2;
  const limit = Math.max(1, Math.min(options.limit ?? 15, 30));
  const rescan = Boolean(options.rescan);

  const whereAccount = accountId === 'all' ? '' : 'AND account_id = ?';
  const whereScanned = rescan ? '' : 'AND commitments_scanned = 0';
  const sql = `
    SELECT id FROM threads
    WHERE is_archived = 0 AND is_trashed = 0 AND is_spam = 0
      AND ai_category IN ('priority', 'waiting')
      ${whereAccount}
      ${whereScanned}
    ORDER BY last_message_at DESC
    LIMIT ?
  `;
  const rows = (
    accountId === 'all'
      ? db.prepare(sql).all(limit)
      : db.prepare(sql).all(accountId, limit)
  ) as Array<{ id: string }>;

  let scanned = 0;
  let found = 0;
  for (const r of rows) {
    if (priority === 2 && isProactiveAiPaused()) break;
    try {
      const n = await extractCommitmentsForThread(r.id, { priority });
      scanned++;
      found += n;
    } catch (err) {
      if (err instanceof AiBusyError) break;
      console.warn(`[Commitment scan error for ${r.id}]`, err instanceof Error ? err.message : err);
    }
  }
  return { scanned, found };
}

export async function generateCommitmentFollowUpDraft(
  commitmentId: string,
  style: 'gentle' | 'direct' = 'gentle'
): Promise<{ threadId: string; draft: string }> {
  const row = db.prepare('SELECT * FROM commitments WHERE id = ?').get(commitmentId) as unknown as
    | CommitmentRow
    | undefined;
  if (!row) throw new Error('Commitment not found');

  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(row.thread_id) as ThreadRow | undefined;
  if (!thread) throw new Error('Thread not found');

  const messages = db
    .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY sent_at ASC')
    .all(thread.id) as unknown as MessageRow[];

  const profile = getProfileRow();
  const latestMsg = messages[messages.length - 1];
  const followUpLang = detectEmailLanguage(`${stripQuotedReplyHistory(latestMsg?.body_text || '', 1200)}\n${thread.subject || ''}`);
  const styleExamples = getSentStyleExamples(thread.account_id, followUpLang);
  const accountSignOff = resolveAccountSignOff(thread.account_id, profile);
  const systemPrompt = buildPersonaSystemBlock(profile, styleExamples, accountSignOff, followUpLang);

  const threadText = messages
    .slice(-4)
    .map(
      (m) =>
        `From: ${m.from_name} <${m.from_email}> ${m.is_from_me ? '(USER)' : ''}\nDate: ${m.sent_at}\n${m.body_text.slice(0, 1400)}`
    )
    .join('\n\n---\n\n');

  const isWaiting = row.direction === 'waiting_on_them';
  const instruction = isWaiting
    ? style === 'direct'
      ? `Write a crisp, polite, executive follow-up nudging ${row.counterparty_name || 'them'} on their commitment: "${row.summary}"${row.due_label ? ` (originally targeted for ${row.due_label})` : ''}. Ask clearly for a quick ETA or next step. Keep under 70 words and strictly match the email thread's language. Never use passive-aggressive phrases like "Per my last email" or "Just circling back again".`
      : `Write a warm, effortless, modern business "Gentle Nudge" following up with ${row.counterparty_name || 'them'} on: "${row.summary}"${row.due_label ? ` (${row.due_label})` : ''}. Make it easy for them to reply (offer to help or clarify if anything is blocking them). Keep it under 75 words and strictly match the exact language of the email thread (English, Dutch, German, French, Chinese, etc.). Never use robotic clichés like "I hope this email finds you well" or "Per my last email".`
    : `Write a proactive, concise follow-through reply to ${row.counterparty_name || 'them'} fulfilling or updating them on the promise I made: "${row.summary}"${row.due_label ? ` (due ${row.due_label})` : ''}. Leave a clear bracketed placeholder only if a file/number still needs to be pasted. Keep under 85 words and strictly match the exact language of the email thread.`;

  const draft = await callAi(
    [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: `Subject: ${thread.subject}

Commitment context:
- Type: ${isWaiting ? 'Waiting on them' : 'Promise I made'}
- Deliverable: ${row.summary}
${row.quote ? `- Original quote: "${row.quote}"` : ''}
${row.due_date ? `- Due date: ${row.due_date}` : ''}

Recent thread messages:
${threadText}

Instruction: ${instruction}

Output ONLY the email body ready to send (including greeting and sign-off). No subject line or commentary.`,
      },
    ],
    { temperature: 0.35, maxTokens: 420, thinking: false, priority: 0 }
  );

  const cleanDraft = draft.trim();
  db.prepare('UPDATE threads SET ai_draft = ? WHERE id = ?').run(cleanDraft, thread.id);
  return { threadId: thread.id, draft: cleanDraft };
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

export async function getOrGenerateBriefing(accountId: string, _forceRefresh = false): Promise<BriefingData> {
  const isAllAccounts = accountId === 'all';
  // Always compute Today briefing live from SQLite (< 3ms) so "All inboxes" and every
  // sub-account stay 100% in sync with zero stale cache drift and zero wasted edge-LLM calls.
  const threads = (
    isAllAccounts
      ? db
          .prepare(
            `SELECT t.* FROM threads t
             JOIN accounts a ON a.id = t.account_id
             WHERE a.is_active = 1 AND t.is_archived = 0 AND t.is_trashed = 0 AND t.is_spam = 0 AND t.snoozed_until IS NULL AND t.is_sent_only = 0
             ORDER BY t.last_message_at DESC LIMIT 300`
          )
          .all()
      : db
          .prepare(
            `SELECT * FROM threads
             WHERE account_id = ? AND is_archived = 0 AND is_trashed = 0 AND is_spam = 0 AND snoozed_until IS NULL AND is_sent_only = 0
             ORDER BY last_message_at DESC LIMIT 150`
          )
          .all(accountId)
  ) as unknown as ThreadRow[];

  const profile = getProfileRow();
  const account = isAllAccounts
    ? undefined
    : (db.prepare('SELECT name FROM accounts WHERE id = ?').get(accountId) as { name?: string } | undefined);
  const rawName =
    profile.display_name && profile.display_name !== 'Me'
      ? profile.display_name
      : account?.name || 'there';
  const rawFirst = rawName.trim().split(' ')[0] || 'there';
  const firstName = rawFirst === 'there' ? 'there' : rawFirst.charAt(0).toUpperCase() + rawFirst.slice(1);
  const hour = new Date().getHours();
  const greeting =
    hour < 12 ? `Good morning, ${firstName}` : hour < 18 ? `Good afternoon, ${firstName}` : `Good evening, ${firstName}`;

  const latestMsgStmt = db.prepare(
    'SELECT is_from_me, from_name, from_email FROM messages WHERE thread_id = ? ORDER BY sent_at DESC LIMIT 1'
  );
  const getLatestMsg = (threadId: string) =>
    latestMsgStmt.get(threadId) as { is_from_me?: number; from_name?: string; from_email?: string } | undefined;

  const triagedThreads = threads.filter((t) => Boolean(t.ai_triaged));
  const priorityThreads = triagedThreads.filter((t) => t.ai_category === 'priority');
  // "Awaiting reply" = emails awaiting YOUR reply (first shown when they arrive, and automatically
  // removed the moment you reply — either from Daily Mail or synced from another mail client).
  const awaitingMyReplyThreads = triagedThreads.filter((t) => {
    if (!t.ai_needs_reply || t.ai_category === 'digest') return false;
    const lastMsg = getLatestMsg(t.id);
    if (lastMsg && lastMsg.is_from_me === 1) return false;
    return true;
  });
  const fyiThreads = triagedThreads.filter((t) => t.ai_category === 'fyi');
  const digestThreads = triagedThreads.filter((t) => t.ai_category === 'digest');
  const draftsReady = threads.filter((t) => Boolean(t.ai_draft)).length;

  const sortedAttention = [...priorityThreads].sort((a, b) => {
    const rank = { high: 0, normal: 1, low: 2 };
    const rDiff = (rank[a.ai_urgency as 'high' | 'normal' | 'low'] ?? 1) - (rank[b.ai_urgency as 'high' | 'normal' | 'low'] ?? 1);
    if (rDiff !== 0) return rDiff;
    return b.last_message_at.localeCompare(a.last_message_at);
  });

  const cleanAiSummaryText = (text: string): string =>
    (text || '')
      .replace(/[，,。;；\s]*(?:无需回复|无需操作|无需处理|仅供参考|no action (?:needed|required)|no reply (?:needed|required))[。.!！\s]*$/i, '')
      .trim();

  const isLikelyPastDate = (label: string): boolean => {
    const s = (label || '').trim();
    if (!s) return false;
    const now = new Date();
    const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    // Match YYYY-MM-DD
    const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    if (iso) {
      const dt = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])).getTime();
      return dt < todayMidnight;
    }
    // Match "Nov 30", "Dec 6", etc.
    const md = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2})(?:,?\s*(\d{4}))?/i.exec(s);
    if (md) {
      const months: Record<string, number> = {
        jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
        jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
      };
      const mIdx = months[md[1].slice(0, 3).toLowerCase()];
      const day = Number(md[2]);
      let year = md[3] ? Number(md[3]) : now.getFullYear();
      if (!md[3] && mIdx === 0 && now.getMonth() === 11) year += 1;
      const dt = new Date(year, mIdx, day).getTime();
      return dt < todayMidnight;
    }
    return false;
  };

  const attentionItems = sortedAttention.slice(0, 20).map((t) => {
    const participants = safeJsonParse<Array<{ name: string; email: string }>>(t.participants_json, []);
    const sender = participants[0]?.name || participants[0]?.email || 'Sender';
    const dates = safeJsonParse<Array<{ label: string; date: string }>>(t.ai_dates_json, []);
    return {
      threadId: t.id,
      subject: t.subject,
      sender,
      summary: cleanAiSummaryText(t.ai_summary || t.snippet),
      urgency: (t.ai_urgency as 'high' | 'normal' | 'low') || 'normal',
      hasDraft: Boolean(t.ai_draft),
      reason: dates[0] ? `${dates[0].label} (${dates[0].date})` : t.ai_needs_reply ? 'Reply requested' : 'Needs review',
    };
  });

  const upcomingDates: BriefingData['upcomingDates'] = [];
  for (const t of threads) {
    // Never extract calendar/deadline noise from promotional/newsletter digests
    if (t.ai_category === 'digest') continue;
    const dates = safeJsonParse<Array<{ label: string; date: string; type?: string }>>(t.ai_dates_json, []);
    for (const d of dates) {
      if (isLikelyPastDate(d.date)) continue;
      upcomingDates.push({
        threadId: t.id,
        subject: t.subject,
        label: d.label,
        date: d.date,
        type: d.type || 'event',
      });
    }
    // Also surface native .ics calendar invitations
    const invMsgs = db
      .prepare('SELECT calendar_invite_json FROM messages WHERE thread_id = ? AND calendar_invite_json IS NOT NULL')
      .all(t.id) as Array<{ calendar_invite_json: string }>;
    for (const im of invMsgs) {
      const inv = safeJsonParse<ParsedCalendarInvite | null>(im.calendar_invite_json, null);
      if (inv && inv.summary && inv.start && !isLikelyPastDate(inv.start.slice(0, 10))) {
        upcomingDates.push({
          threadId: t.id,
          subject: t.subject,
          label: inv.summary,
          date: inv.start.slice(0, 16).replace('T', ' '),
          type: 'event',
        });
      }
    }
  }

  const waitingItems = awaitingMyReplyThreads
    .sort((a, b) => b.last_message_at.localeCompare(a.last_message_at))
    .slice(0, 8)
    .map((t) => {
      const lastMsg = getLatestMsg(t.id);
      const participants = safeJsonParse<Array<{ name: string; email: string }>>(t.participants_json, []);
      const sender =
        lastMsg?.from_name ||
        lastMsg?.from_email ||
        participants[0]?.name ||
        participants[0]?.email ||
        'Sender';
      const waitingDays = Math.max(1, Math.round((Date.now() - new Date(t.last_message_at).getTime()) / (24 * 3600 * 1000)));
      return {
        threadId: t.id,
        subject: t.subject,
        recipient: sender,
        waitingDays,
        summary: cleanAiSummaryText(t.ai_summary || t.snippet),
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

  const headline =
    attentionItems.length > 0
      ? `You have ${attentionItems.length} priority thread${attentionItems.length === 1 ? '' : 's'} to review today and ${digestThreads.length} quiet digest items ready to clear.`
      : 'Your inbox is calm — nothing urgent needs your attention right now.';

  const briefing: BriefingData = {
    generatedAt: new Date().toISOString(),
    greeting,
    headline,
    attentionItems,
    upcomingDates: upcomingDates.slice(0, 12),
    waitingItems: waitingItems.slice(0, 8),
    digestSummary,
    digestThreadIds: digestThreads.map((t) => t.id),
    counts: {
      priority: priorityThreads.length,
      waiting: awaitingMyReplyThreads.length,
      fyi: fyiThreads.length,
      digest: digestThreads.length,
      draftsReady,
    },
  };

  return briefing;
}

export interface AskInboxAction {
  type: 'send_message' | 'send_brief' | 'create_rule' | 'setup_channel';
  ok: boolean;
  provider?: NotificationProvider | null;
  channelName?: string | null;
  ruleId?: string;
  ruleName?: string;
  instruction?: string;
  messagePreview?: string;
  error?: string;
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
  action?: AskInboxAction | null;
}

const IM_ACTION_HINT_RE =
  /(飞书|feishu|lark|slack|teams|telegram|\btg\b|电报|机器人|群里|通知我|提醒我|发给我|推送给我|发到|推到|跟我说|告诉我|whenever|when i receive|auto.?notify|notify me|ping me|send\b.{0,40}\b(feishu|slack|teams|telegram)|收到.{0,30}(发|通知|提醒|告诉))/i;

function inferProviderFromText(text: string): NotificationProvider | null {
  const s = text.toLowerCase();
  if (/飞书|feishu|lark/.test(s)) return 'feishu';
  if (/slack/.test(s)) return 'slack';
  if (/teams/.test(s)) return 'teams';
  if (/telegram|\btg\b|电报/.test(s)) return 'telegram';
  return null;
}

async function maybeExecuteAskImAction(
  question: string,
  candidates: Array<{
    refIndex: number;
    threadId: string;
    subject: string;
    fromName: string;
    sentAt: string;
    body: string;
  }>
): Promise<AskInboxResult | null> {
  if (!IM_ACTION_HINT_RE.test(question)) return null;

  const isZh = /[\u4e00-\u9fff]/.test(question);
  const channels = listNotificationChannels();
  const enabledChannels = channels.filter((c) => c.enabled);
  const channelSummary =
    enabledChannels.length > 0
      ? enabledChannels.map((c) => `- id=${c.id} | name="${c.name}" | provider=${c.provider}`).join('\n')
      : '(none connected yet)';

  const topEmails = candidates
    .slice(0, 6)
    .map((c) => `[${c.refIndex}] ${c.fromName} (${c.sentAt.slice(0, 10)}): ${c.subject} — ${c.body.replace(/\s+/g, ' ').slice(0, 220)}`)
    .join('\n');

  const raw = await callAi(
    [
      {
        role: 'system',
        content: `You are Daily Mail's local AI action router. Decide whether the user wants to:
1) "send_message" — send a message RIGHT NOW to Slack / Teams / Telegram / Feishu (e.g. "通过飞书跟我说hello", "send the latest quote summary to Slack", "把王总的邮件总结发到飞书").
2) "send_brief" — send today's Morning/Evening Brief RIGHT NOW to an IM channel (e.g. "把今天晨报发到飞书", "send my daily brief to Telegram").
3) "create_notify_rule" — create an ongoing automatic rule so FUTURE incoming emails matching a condition trigger an IM notification (e.g. "收到来自Sarah的需求就发飞书告诉我", "whenever an invoice from AWS arrives, notify me on Slack", "以后收到老板或紧急合同邮件就飞书提醒我").
4) "answer_only" — user is ONLY asking a question about past emails (e.g. "飞书给我发了什么邮件？", "did Slack send me a receipt?"), NOT asking to send a message or create an automation rule.

Return ONLY valid JSON:
{
  "intent": "send_message" | "send_brief" | "create_notify_rule" | "answer_only",
  "provider": "feishu" | "slack" | "teams" | "telegram" | null,
  "channelId": "exact channel id from Connected Channels or null",
  "title": "short card title for send_message",
  "message": "exact message text to send for send_message (can be a brief greeting like 'hello' OR a concise summary grounded in Recent Emails)",
  "briefKind": "morning" | "evening",
  "ruleName": "short rule name for create_notify_rule (e.g. 'Sarah 需求 → 飞书提醒')",
  "ruleInstruction": "clear matching condition for create_notify_rule describing who/what incoming emails should trigger this IM notification",
  "citedRefs": [1]
}`,
      },
      {
        role: 'user',
        content: `User request: ${question}\n\nConnected IM Channels:\n${channelSummary}\n\nRecent Emails (only use if user asked to summarize/forward email content):\n${topEmails || '(none)'}`,
      },
    ],
    { temperature: 0.1, maxTokens: 1400, thinking: false, priority: 0 }
  );

  const plan = parseJsonLoose<{
    intent?: string;
    provider?: string | null;
    channelId?: string | null;
    title?: string;
    message?: string;
    briefKind?: 'morning' | 'evening';
    ruleName?: string;
    ruleInstruction?: string;
    citedRefs?: number[];
  }>(raw, { intent: 'answer_only' });

  const intent = plan.intent || 'answer_only';
  if (intent === 'answer_only') return null;

  const validProviders: NotificationProvider[] = ['feishu', 'slack', 'teams', 'telegram'];
  const requestedProvider: NotificationProvider | null =
    (plan.provider && validProviders.includes(plan.provider as NotificationProvider)
      ? (plan.provider as NotificationProvider)
      : null) || inferProviderFromText(question);

  const matchedChannel = resolveNotificationChannel({
    channelId: plan.channelId || null,
    provider: requestedProvider,
  });

  const citations = (Array.isArray(plan.citedRefs) ? plan.citedRefs : [])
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

  const providerLabel = (p: NotificationProvider | null | undefined) => {
    if (p === 'feishu') return isZh ? '飞书' : 'Feishu';
    if (p === 'slack') return 'Slack';
    if (p === 'teams') return 'Microsoft Teams';
    if (p === 'telegram') return 'Telegram';
    return isZh ? 'IM 通道' : 'IM channel';
  };

  // Action 1: Instant IM Message
  if (intent === 'send_message') {
    if (!matchedChannel) {
      const pName = providerLabel(requestedProvider);
      return {
        answer: isZh
          ? `还没有连接可用的 **${pName}** 推送通道。点击下方按钮前往 **Settings → Autopilot push**，20 秒配置好 Webhook 后就能直接在这里让我发消息了。`
          : `No active **${pName}** channel is connected yet. Click below to connect it in **Settings → Autopilot push**, then I can send messages directly from Ask AI.`,
        citations: [],
        action: {
          type: 'setup_channel',
          ok: false,
          provider: requestedProvider,
          error: isZh ? `未配置 ${pName} 通道` : `${pName} channel not connected`,
        },
      };
    }

    const msgText = (plan.message || 'Hello from Daily Mail!').trim();
    const lines = msgText
      .split(/\n+/)
      .map((l) => l.replace(/^[-•*]\s*/, '').trim())
      .filter(Boolean);
    const title = (plan.title || (isZh ? 'Daily Mail · 快捷消息' : 'Daily Mail · Quick Message')).trim();
    const sent = await sendCustomImMessage({
      channelId: matchedChannel.id,
      title,
      lines: lines.length > 0 ? lines : [msgText],
    });

    if (!sent.ok) {
      return {
        answer: isZh
          ? `尝试通过 **${matchedChannel.name}** 发送消息失败：${sent.error || '请检查 Webhook 配置'}`
          : `Could not deliver to **${matchedChannel.name}**: ${sent.error || 'Please check your webhook configuration.'}`,
        citations,
        action: {
          type: 'send_message',
          ok: false,
          provider: matchedChannel.provider,
          channelName: matchedChannel.name,
          messagePreview: msgText,
          error: sent.error,
        },
      };
    }

    return {
      answer: isZh
        ? `已通过 **${matchedChannel.name}** 发出：\n> ${msgText}`
        : `Sent to **${matchedChannel.name}**:\n> ${msgText}`,
      citations,
      action: {
        type: 'send_message',
        ok: true,
        provider: matchedChannel.provider,
        channelName: matchedChannel.name,
        messagePreview: msgText,
      },
    };
  }

  // Action 2: Send Daily Brief Now
  if (intent === 'send_brief') {
    if (!matchedChannel) {
      const pName = providerLabel(requestedProvider);
      return {
        answer: isZh
          ? `还没有连接可用的 **${pName}** 推送通道。先在 Settings 中添加通道即可一键发送简报。`
          : `No active **${pName}** channel is connected yet. Add one in Settings to send briefs on demand.`,
        citations: [],
        action: {
          type: 'setup_channel',
          ok: false,
          provider: requestedProvider,
          error: isZh ? `未配置 ${pName} 通道` : `${pName} channel not connected`,
        },
      };
    }

    const kind = plan.briefKind === 'evening' ? 'evening' : 'morning';
    const sent = await sendBriefNowToChannel(matchedChannel.id, kind);
    return {
      answer: sent.ok
        ? isZh
          ? `已将最新的 **${kind === 'evening' ? '晚间复盘' : '今日晨报'}** 发送至 **${matchedChannel.name}**。`
          : `Delivered your live **${kind === 'evening' ? 'Evening Wrap-up' : 'Morning Brief'}** to **${matchedChannel.name}**.`
        : isZh
          ? `发送简报至 **${matchedChannel.name}** 失败：${sent.error}`
          : `Failed to send brief to **${matchedChannel.name}**: ${sent.error}`,
      citations: [],
      action: {
        type: 'send_brief',
        ok: sent.ok,
        provider: matchedChannel.provider,
        channelName: matchedChannel.name,
        error: sent.error,
      },
    };
  }

  // Action 3: Create Natural-Language IM Notification Rule
  if (intent === 'create_notify_rule') {
    const ruleName = (
      plan.ruleName ||
      (isZh ? `自定义提醒 → ${providerLabel(requestedProvider)}` : `Custom alert → ${providerLabel(requestedProvider)}`)
    )
      .trim()
      .slice(0, 80);
    const ruleInstruction = (plan.ruleInstruction || question).trim().slice(0, 400);
    const id = `rule-${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO rules (id, name, instruction, action_type, target_category, notify_channel_id, enabled, is_preset, matched_count, created_at)
       VALUES (?, ?, ?, 'notify', NULL, ?, 1, 0, 0, ?)`
    ).run(id, ruleName, ruleInstruction, matchedChannel ? matchedChannel.id : null, now);

    const missingChannel = !matchedChannel;
    const pName = matchedChannel ? matchedChannel.name : providerLabel(requestedProvider);

    return {
      answer: missingChannel
        ? isZh
          ? `已为你创建自动提醒规则 **「${ruleName}」**！\n\n不过当前尚未连接 **${pName}** 通道——点击下方按钮配置好 Webhook 后，以后只要收到符合条件的邮件，Daily Mail 就会自动推送到你的 ${pName}。`
          : `Created automation rule **“${ruleName}”**!\n\nYou haven’t connected **${pName}** yet — connect it in Settings below so matching incoming emails automatically alert you there.`
        : isZh
          ? `已创建并启用自动提醒规则 **「${ruleName}」**！\n\n以后只要收到符合条件的新邮件，本地 AI 整理后会自动通过 **${matchedChannel.name}** 推送通知你。`
          : `Created and activated automation rule **“${ruleName}”**!\n\nWhenever a matching email arrives, Daily Mail will automatically push an alert to **${matchedChannel.name}**.`,
      citations: [],
      action: {
        type: 'create_rule',
        ok: true,
        provider: matchedChannel?.provider || requestedProvider,
        channelName: matchedChannel?.name || null,
        ruleId: id,
        ruleName,
        instruction: ruleInstruction,
        error: missingChannel ? (isZh ? `待连接 ${pName} 通道` : `Connect ${pName} in Settings to start delivering`) : undefined,
      },
    };
  }

  return null;
}

export async function askInbox(accountId: string, question: string): Promise<AskInboxResult> {
  const isAllAccounts = accountId === 'all';
  // 1. Try FTS5 match on meaningful words (preserving Unicode / Chinese tokens too)
  const stopWords = new Set([
    'what', 'when', 'where', 'have', 'about', 'from', 'with', 'that', 'this', 'your', 'does', 'need',
    'email', 'emails', 'inbox', 'show', 'tell', 'find', 'summarize', 'summary', 'much', 'many',
  ]);
  const tokens = question
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !stopWords.has(w));

  let matchedThreadIds: string[] = [];
  if (tokens.length > 0) {
    const ftsTokens = tokens.filter((t) => /^[a-z0-9]+$/.test(t) && t.length >= 3).slice(0, 6);
    if (ftsTokens.length > 0) {
      const ftsQuery = ftsTokens.map((t) => `${t}*`).join(' OR ');
      try {
        const rows = isAllAccounts
          ? (db
              .prepare(
                `SELECT DISTINCT m.thread_id FROM messages_fts m
                 JOIN threads t ON t.id = m.thread_id
                 WHERE t.is_trashed = 0 AND t.is_spam = 0 AND messages_fts MATCH ?
                 LIMIT 12`
              )
              .all(ftsQuery) as Array<{ thread_id: string }>)
          : (db
              .prepare(
                `SELECT DISTINCT m.thread_id FROM messages_fts m
                 JOIN threads t ON t.id = m.thread_id
                 WHERE m.account_id = ? AND t.is_trashed = 0 AND t.is_spam = 0 AND messages_fts MATCH ?
                 LIMIT 12`
              )
              .all(accountId, ftsQuery) as Array<{ thread_id: string }>);
        matchedThreadIds = rows.map((r) => r.thread_id);
      } catch {
        matchedThreadIds = [];
      }
    }

    // Fallback LIKE match for non-ASCII (e.g. Chinese) queries
    if (matchedThreadIds.length === 0) {
      const likeTerm = `%${tokens[0]}%`;
      const rows = isAllAccounts
        ? (db
            .prepare(
              `SELECT id FROM threads
               WHERE is_trashed = 0 AND is_spam = 0 AND (subject LIKE ? OR snippet LIKE ? OR ai_summary LIKE ?)
               ORDER BY last_message_at DESC LIMIT 10`
            )
            .all(likeTerm, likeTerm, likeTerm) as Array<{ id: string }>)
        : (db
            .prepare(
              `SELECT id FROM threads
               WHERE account_id = ? AND is_trashed = 0 AND is_spam = 0 AND (subject LIKE ? OR snippet LIKE ? OR ai_summary LIKE ?)
               ORDER BY last_message_at DESC LIMIT 10`
            )
            .all(accountId, likeTerm, likeTerm, likeTerm) as Array<{ id: string }>);
      matchedThreadIds = rows.map((r) => r.id);
    }
  }

  // Always include recent non-trashed/non-spam threads as broader context
  const recentRows = isAllAccounts
    ? (db
        .prepare('SELECT id FROM threads WHERE is_trashed = 0 AND is_spam = 0 ORDER BY last_message_at DESC LIMIT 18')
        .all() as Array<{ id: string }>)
    : (db
        .prepare('SELECT id FROM threads WHERE account_id = ? AND is_trashed = 0 AND is_spam = 0 ORDER BY last_message_at DESC LIMIT 18')
        .all(accountId) as Array<{ id: string }>);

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
    const allMsgs = db
      .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY sent_at ASC')
      .all(tid) as unknown as MessageRow[];
    if (allMsgs.length === 0) continue;

    // Keep the thread root (first message) plus the 4 most recent messages so original context is never lost
    const pickedMsgs =
      allMsgs.length <= 5 ? allMsgs : [allMsgs[0], ...allMsgs.slice(-4)];
    const latest = allMsgs[allMsgs.length - 1];

    // Also include any attachment filenames / AI summaries attached to this thread
    const attRows = db
      .prepare('SELECT filename, ai_summary FROM attachments WHERE thread_id = ? AND is_inline = 0')
      .all(tid) as Array<{ filename: string; ai_summary: string | null }>;
    const attContext =
      attRows.length > 0
        ? `\nAttachments:\n${attRows.map((a) => (a.ai_summary ? `- ${a.filename}: ${a.ai_summary.slice(0, 1200)}` : `- ${a.filename}`)).join('\n')}`
        : '';

    candidates.push({
      refIndex: candidates.length + 1,
      threadId: tid,
      subject: latest.subject,
      fromName: allMsgs[0].from_name || allMsgs[0].from_email,
      sentAt: latest.sent_at,
      body:
        pickedMsgs
          .map((m) => `${m.from_name} (${m.sent_at.slice(0, 10)}): ${m.body_text.slice(0, 750)}`)
          .join('\n') + attContext,
    });
  }

  // Check if the user is asking Ask AI to send an IM message, send a brief, or create a notification automation rule
  const actionResult = await maybeExecuteAskImAction(question, candidates);
  if (actionResult) {
    return actionResult;
  }

  if (candidates.length === 0) {
    return {
      answer: 'There are no emails in this mailbox yet. Connect an email account to ask questions.',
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

async function readAttachmentTextForAi(
  att: AttachmentRow,
  priority: AiRequestPriority = 0
): Promise<{
  text: string;
  parseMethod: string;
  ocrEngine?: string;
}> {
  const aiCfg = await getRuntimeAiConfig();
  const extracted = await extractAttachmentDocumentText({
    storagePath: att.storage_path,
    filename: att.filename,
    contentType: att.content_type,
    gateway: { baseUrl: aiCfg.baseUrl, apiKey: aiCfg.apiKey },
  });

  if (extracted.method === 'vision-needed') {
    const pages =
      extracted.scannedPages && extracted.scannedPages.length > 0
        ? extracted.scannedPages
        : [
            {
              mime: att.content_type.startsWith('image/') ? att.content_type : 'image/png',
              data: fs.readFileSync(att.storage_path),
            },
          ];

    const transcriptions: string[] = [];
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      const dataUri = `data:${p.mime};base64,${p.data.toString('base64')}`;
      const part = await callAi(
        [
          {
            role: 'system',
            content:
              'You are a precise local OCR & document reader. Transcribe ALL visible text, tables, line items, prices, taxes/VAT, dates, invoice numbers, and clauses faithfully with zero omissions.',
          },
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: `Transcribe all text and numbers from ${att.filename}${pages.length > 1 ? ` (page ${i + 1})` : ''}:`,
              },
              { type: 'image_url', image_url: { url: dataUri } },
            ],
          },
        ],
        { temperature: 0.1, maxTokens: 900, thinking: false, priority }
      );
      if (part.trim()) transcriptions.push(part.trim());
    }
    return {
      text: transcriptions.join('\n\n'),
      parseMethod: extracted.scannedPages ? 'pdf-vision' : 'image-vision',
    };
  }

  return {
    text: extracted.text,
    parseMethod: extracted.method,
    ocrEngine: extracted.ocrEngine,
  };
}

export async function analyzeAttachment(
  attachmentId: string,
  forceRefresh = false,
  options: { priority?: AiRequestPriority } = {}
): Promise<string> {
  const priority = options.priority ?? 0;
  const att = db.prepare('SELECT * FROM attachments WHERE id = ?').get(attachmentId) as unknown as
    | AttachmentRow
    | undefined;
  if (!att) throw new Error('Attachment not found');
  if (att.ai_summary && !forceRefresh) return att.ai_summary;
  if (!fs.existsSync(att.storage_path)) {
    throw new Error('Attachment file is missing on disk.');
  }

  const profile = getProfileRow();
  const langHint =
    profile.summary_language === 'zh'
      ? 'Respond in concise Chinese.'
      : profile.summary_language === 'en'
        ? 'Respond in concise English.'
        : 'Respond in the same language as the document.';

  const doc = await readAttachmentTextForAi(att, priority);
  let summary = '';

  if (!doc.text || doc.text.length < 10) {
    summary = `Attachment "${att.filename}" (${Math.round(att.size / 1024)} KB) — binary file ready for download.`;
  } else {
    const methodBadge =
      doc.parseMethod === 'pdf-ocr' || doc.parseMethod === 'image-ocr'
        ? `Parsed locally via ${doc.ocrEngine || 'Tiiny OCR'}`
        : doc.parseMethod === 'docx'
          ? 'Parsed locally from Word (.docx)'
          : doc.parseMethod === 'xlsx'
            ? 'Parsed locally from Excel (.xlsx)'
            : doc.parseMethod.includes('vision')
              ? 'Parsed locally via Vision'
              : 'Parsed locally';

    summary = await callAi(
      [
        {
          role: 'system',
          content: `You are a Personal AI email assistant summarizing a document attachment for a busy professional (${methodBadge}). Provide 2-3 concise bullet points covering key numbers, totals/taxes, deadlines, risks, or required actions. ${langHint}`,
        },
        {
          role: 'user',
          content: `Filename: ${att.filename}\n\nExtracted document content:\n${doc.text.slice(0, 14000)}`,
        },
      ],
      { temperature: 0.2, maxTokens: 380, thinking: false, priority }
    );
  }

  const finalSummary = summary.trim();
  db.prepare('UPDATE attachments SET ai_summary = ? WHERE id = ?').run(finalSummary, att.id);
  return finalSummary;
}

export interface ContractRedFlagReport {
  attachmentId: string;
  filename: string;
  documentType: string;
  overallRisk: 'high' | 'medium' | 'low';
  parseMethod: string;
  executiveSummary: string;
  keyTerms: Array<{ label: string; value: string }>;
  redFlags: Array<{
    severity: 'high' | 'medium' | 'low';
    clause: string;
    excerpt: string;
    risk: string;
    suggestion: string;
  }>;
  analyzedAt: string;
}

export async function analyzeContractRedFlags(
  attachmentId: string,
  forceRefresh = false
): Promise<ContractRedFlagReport> {
  const att = db
    .prepare('SELECT * FROM attachments WHERE id = ?')
    .get(attachmentId) as unknown as (AttachmentRow & { red_flags_json?: string | null }) | undefined;
  if (!att) throw new Error('Attachment not found');
  if (!fs.existsSync(att.storage_path)) throw new Error('Attachment file is missing on disk.');

  if (att.red_flags_json && !forceRefresh) {
    const cached = safeJsonParse<ContractRedFlagReport | null>(att.red_flags_json, null);
    if (cached && cached.attachmentId === att.id) return cached;
  }

  const doc = await readAttachmentTextForAi(att, 0);
  if (!doc.text || doc.text.length < 25) {
    throw new Error('Could not extract enough readable text from this file for red-flag review.');
  }

  const profile = getProfileRow();
  const langHint =
    profile.summary_language === 'zh'
      ? 'Write executiveSummary, keyTerms, risk, and suggestion in concise Chinese.'
      : profile.summary_language === 'en'
        ? 'Write executiveSummary, keyTerms, risk, and suggestion in concise English.'
        : 'Respond in the SAME language as the document.';

  const raw = await callAi(
    [
      {
        role: 'system',
        content: `You are a sharp commercial counsel & deal-desk reviewer running 100% locally. Inspect contracts (NDA, MSA, SOW, Retainer) and pricing quotes for commercial red flags: auto-renewal traps, automatic price escalators, uncapped/asymmetric liability or indemnity, unfavorable payment terms (Net 60/90, upfront non-refundable), broad IP assignment, exclusivity/non-compete, hidden fees, or short termination windows. ${langHint} Return ONLY strict valid JSON.`,
      },
      {
        role: 'user',
        content: `Filename: ${att.filename}
Document text:
${doc.text.slice(0, 16000)}

Return ONLY valid JSON:
{
  "documentType": "e.g. Enterprise Retainer / MSA / NDA / Pricing Quote",
  "overallRisk": "high" | "medium" | "low",
  "executiveSummary": "1-2 crisp sentences summarizing commercial posture & headline risk",
  "keyTerms": [
    {"label": "Total Value", "value": "..."},
    {"label": "Payment Terms", "value": "..."},
    {"label": "Term & Renewal", "value": "..."},
    {"label": "Liability Cap", "value": "..."}
  ],
  "redFlags": [
    {
      "severity": "high" | "medium" | "low",
      "clause": "Short clause name (e.g. Section 4 — Auto-Renewal & 10% Escalator)",
      "excerpt": "Short verbatim excerpt <= 120 chars from the document",
      "risk": "Why this hurts the signer in 1 clear sentence",
      "suggestion": "Concrete counter-language or redline to ask for"
    }
  ]
}`,
      },
    ],
    { temperature: 0.15, maxTokens: 2400, thinking: false, priority: 0 }
  );

  const parsed = parseJsonLoose<Partial<ContractRedFlagReport>>(raw, {});
  const validRisk = (v: unknown): 'high' | 'medium' | 'low' =>
    v === 'high' || v === 'medium' || v === 'low' ? v : 'medium';

  const report: ContractRedFlagReport = {
    attachmentId: att.id,
    filename: att.filename,
    documentType: String(parsed.documentType || 'Commercial Document').trim().slice(0, 80),
    overallRisk: validRisk(parsed.overallRisk),
    parseMethod: doc.ocrEngine ? `${doc.parseMethod} (${doc.ocrEngine})` : doc.parseMethod,
    executiveSummary: String(
      parsed.executiveSummary || 'Reviewed key commercial terms and obligations.'
    )
      .trim()
      .slice(0, 320),
    keyTerms: Array.isArray(parsed.keyTerms)
      ? parsed.keyTerms
          .slice(0, 6)
          .filter((k) => k && k.label && k.value)
          .map((k) => ({ label: String(k.label).slice(0, 40), value: String(k.value).slice(0, 120) }))
      : [],
    redFlags: Array.isArray(parsed.redFlags)
      ? parsed.redFlags.slice(0, 8).map((rf) => ({
          severity: validRisk(rf.severity),
          clause: String(rf.clause || 'Clause').slice(0, 90),
          excerpt: String(rf.excerpt || '').slice(0, 160),
          risk: String(rf.risk || '').slice(0, 220),
          suggestion: String(rf.suggestion || '').slice(0, 220),
        }))
      : [],
    analyzedAt: new Date().toISOString(),
  };

  db.prepare('UPDATE attachments SET red_flags_json = ? WHERE id = ?').run(JSON.stringify(report), att.id);

  if (report.overallRisk === 'high') {
    const tRow = att.thread_id
      ? (db.prepare('SELECT subject FROM threads WHERE id = ?').get(att.thread_id) as { subject: string } | undefined)
      : undefined;
    void notifyRealtimeContractRedFlag({
      attachmentId: att.id,
      filename: att.filename,
      threadSubject: tRow?.subject || att.filename,
      docType: report.documentType,
      overallRisk: report.overallRisk,
      summary: report.executiveSummary,
      flags: report.redFlags.map((rf) => ({
        severity: rf.severity,
        title: rf.clause,
        recommendation: rf.suggestion,
      })),
    });
  }

  return report;
}

export interface AttachmentDiffReport {
  baseAttachmentId: string;
  baseFilename: string;
  compareAttachmentId: string;
  compareFilename: string;
  overallImpact: 'favorable' | 'neutral' | 'riskier';
  summary: string;
  changes: Array<{
    section: string;
    severity: 'high' | 'medium' | 'low';
    before: string;
    after: string;
    impact: string;
  }>;
}

export async function diffAttachmentsWithAi(
  baseAttachmentId: string,
  compareAttachmentId: string
): Promise<AttachmentDiffReport> {
  const baseAtt = db.prepare('SELECT * FROM attachments WHERE id = ?').get(baseAttachmentId) as unknown as
    | AttachmentRow
    | undefined;
  const cmpAtt = db.prepare('SELECT * FROM attachments WHERE id = ?').get(compareAttachmentId) as unknown as
    | AttachmentRow
    | undefined;
  if (!baseAtt || !cmpAtt) throw new Error('Both attachments must exist to compare.');
  if (!fs.existsSync(baseAtt.storage_path) || !fs.existsSync(cmpAtt.storage_path)) {
    throw new Error('One of the attachment files is missing on disk.');
  }

  const [baseDoc, cmpDoc] = await Promise.all([
    readAttachmentTextForAi(baseAtt, 0),
    readAttachmentTextForAi(cmpAtt, 0),
  ]);

  const profile = getProfileRow();
  const langHint =
    profile.summary_language === 'zh'
      ? 'Respond in concise Chinese.'
      : profile.summary_language === 'en'
        ? 'Respond in concise English.'
        : 'Respond in the SAME language as the documents.';

  const raw = await callAi(
    [
      {
        role: 'system',
        content: `You are a meticulous contract & pricing quote version-diff reviewer. Compare Document A (earlier/base) vs Document B (revised/comparison) and pinpoint EVERY material difference in pricing, quantities, payment terms, dates, liability caps, renewal clauses, or obligations. ${langHint} Return ONLY strict valid JSON.`,
      },
      {
        role: 'user',
        content: `Document A (Base — ${baseAtt.filename}):
${baseDoc.text.slice(0, 9000)}

---

Document B (Revised — ${cmpAtt.filename}):
${cmpDoc.text.slice(0, 9000)}

Return ONLY valid JSON:
{
  "overallImpact": "favorable" | "neutral" | "riskier",
  "summary": "1-2 sentences summarizing the net commercial/legal changes",
  "changes": [
    {
      "section": "Clause or line item name",
      "severity": "high" | "medium" | "low",
      "before": "Value or wording in Document A",
      "after": "Value or wording in Document B",
      "impact": "Plain-English explanation of what this change means"
    }
  ]
}`,
      },
    ],
    { temperature: 0.1, maxTokens: 2400, thinking: false, priority: 0 }
  );

  const parsed = parseJsonLoose<Partial<AttachmentDiffReport>>(raw, {});
  const validImpact = (v: unknown): 'favorable' | 'neutral' | 'riskier' =>
    v === 'favorable' || v === 'neutral' || v === 'riskier' ? v : 'neutral';
  const validSev = (v: unknown): 'high' | 'medium' | 'low' =>
    v === 'high' || v === 'medium' || v === 'low' ? v : 'medium';

  return {
    baseAttachmentId: baseAtt.id,
    baseFilename: baseAtt.filename,
    compareAttachmentId: cmpAtt.id,
    compareFilename: cmpAtt.filename,
    overallImpact: validImpact(parsed.overallImpact),
    summary: String(parsed.summary || 'Compared both versions.').trim().slice(0, 320),
    changes: Array.isArray(parsed.changes)
      ? parsed.changes.slice(0, 12).map((c) => ({
          section: String(c.section || 'Change').slice(0, 90),
          severity: validSev(c.severity),
          before: String(c.before || '—').slice(0, 200),
          after: String(c.after || '—').slice(0, 200),
          impact: String(c.impact || '').slice(0, 220),
        }))
      : [],
  };
}

export interface StructuredExpenseExtraction {
  isReimbursable: boolean;
  merchant: string;
  category: 'Flight' | 'Hotel' | 'Transit' | 'Software / SaaS' | 'Dining' | 'Other';
  amount: number;
  netAmount: number;
  taxAmount: number;
  taxRate: string | null;
  currency: string;
  expenseDate: string;
  invoiceNumber: string | null;
  notes: string;
}

export async function extractStructuredExpenseWithAi(params: {
  fromName: string;
  fromEmail: string;
  subject: string;
  bodyText: string;
  sentAt: string;
  attachmentFilename?: string | null;
  attachmentSummary?: string | null;
  priority?: AiRequestPriority;
}): Promise<StructuredExpenseExtraction | null> {
  const prompt = `Extract structured business expense & international Tax/VAT details from this email and its analyzed attachment.
Return ONLY valid JSON:
{
  "isReimbursable": true or false (false if this is a promotional offer, marketing coupon, or newsletter rather than a real paid receipt/invoice),
  "merchant": "clean vendor name",
  "category": "Flight" | "Hotel" | "Transit" | "Software / SaaS" | "Dining" | "Other",
  "amount": number (exact grand total paid including tax/VAT, e.g. 2180.00),
  "netAmount": number (pre-tax subtotal; if tax is 0 or not listed, equal to amount),
  "taxAmount": number (explicit VAT / Sales Tax / GST / IVA / 税额 amount, or 0 if not listed),
  "taxRate": "string like 'VAT 20%' or 'Sales Tax 8.875%' or 'GST 10%' or null",
  "currency": "USD" | "EUR" | "GBP" | "CAD" | "AUD" | "CHF" | "CNY" | "HKD" | "JPY" | "SGD",
  "expenseDate": "YYYY-MM-DD",
  "invoiceNumber": "string or null",
  "notes": "short 6-14 word summary of trip/item (same language as email/receipt, plain text)"
}

From: ${params.fromName} <${params.fromEmail}>
Date: ${params.sentAt.slice(0, 10)}
Subject: ${params.subject}
Email Body:
${params.bodyText.slice(0, 1800)}
${params.attachmentFilename ? `\nAttachment (${params.attachmentFilename}) AI Extraction:\n${params.attachmentSummary || '(no summary)'}` : ''}`;

  try {
    const raw = await callAi(
      [
        {
          role: 'system',
          content:
            'You are a meticulous international Finance & Tax/VAT AI assistant. Extract exact invoice totals, pre-tax subtotals, VAT/Sales Tax/GST splits, currencies, dates, and invoice numbers with zero hallucination. Reject promotional coupons as isReimbursable: false. Return ONLY valid JSON.',
        },
        { role: 'user', content: prompt },
      ],
      { temperature: 0.1, maxTokens: 380, thinking: false, priority: params.priority ?? 0 }
    );
    const parsed = parseJsonLoose<Partial<StructuredExpenseExtraction>>(raw, {});
    if (parsed.isReimbursable === false) {
      return {
        isReimbursable: false,
        merchant: '',
        category: 'Other',
        amount: 0,
        netAmount: 0,
        taxAmount: 0,
        taxRate: null,
        currency: 'USD',
        expenseDate: params.sentAt.slice(0, 10),
        invoiceNumber: null,
        notes: '',
      };
    }
    const validCategories = ['Flight', 'Hotel', 'Transit', 'Software / SaaS', 'Dining', 'Other'] as const;
    const cat = validCategories.includes(parsed.category as (typeof validCategories)[number])
      ? (parsed.category as StructuredExpenseExtraction['category'])
      : 'Other';
    const amt = Number(parsed.amount);
    if (!Number.isFinite(amt) || amt <= 0) return null;
    const roundedTotal = Math.round(amt * 100) / 100;
    const rawTax = Number(parsed.taxAmount);
    const taxAmount = Number.isFinite(rawTax) && rawTax >= 0 && rawTax < roundedTotal ? Math.round(rawTax * 100) / 100 : 0;
    const rawNet = Number(parsed.netAmount);
    const netAmount =
      Number.isFinite(rawNet) && rawNet > 0 && rawNet <= roundedTotal
        ? Math.round(rawNet * 100) / 100
        : Math.round((roundedTotal - taxAmount) * 100) / 100;
    return {
      isReimbursable: true,
      merchant: String(parsed.merchant || params.fromName || 'Vendor').trim(),
      category: cat,
      amount: roundedTotal,
      netAmount,
      taxAmount,
      taxRate: parsed.taxRate ? String(parsed.taxRate).trim().slice(0, 32) : null,
      currency: String(parsed.currency || 'USD').toUpperCase().slice(0, 6),
      expenseDate:
        parsed.expenseDate && /^\d{4}-\d{2}-\d{2}$/.test(parsed.expenseDate)
          ? parsed.expenseDate
          : params.sentAt.slice(0, 10),
      invoiceNumber: parsed.invoiceNumber ? String(parsed.invoiceNumber).trim() : null,
      notes: String(parsed.notes || '').trim().slice(0, 140),
    };
  } catch (err) {
    if (err instanceof AiBusyError) throw err;
    return null;
  }
}
