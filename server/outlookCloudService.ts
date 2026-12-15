import { config } from './config.ts';

export type OutlookCloudSurface = 'mail' | 'calendar';

export interface OutlookCloudStatus {
  connected: boolean;
  emailAddress: string | null;
  connectedAt: string | null;
  status: string | null;
  scopes: string[];
  missingScopes: string[];
}

export interface OutlookCloudMessage {
  id: string;
  thread_id: string;
  from: string;
  to?: string | string[] | null;
  cc?: string | string[] | null;
  subject: string;
  snippet: string;
  body_text?: string | null;
  body_html?: string | null;
  body?: string | { content?: string; contentType?: string } | null;
  received_at: string;
  is_read?: boolean | null;
  isRead?: boolean | null;
  flagged?: boolean | null;
  has_attachments?: boolean | null;
}

export interface OutlookCloudCalendarEvent {
  id: string;
  summary?: string | null;
  description?: string | null;
  location?: string | null;
  start?: { dateTime?: string; date?: string; timeZone?: string } | null;
  end?: { dateTime?: string; date?: string; timeZone?: string } | null;
  attendees?: Array<{ email: string; responseStatus?: string | null }> | null;
}

export function isOutlookCloudConfigured(): boolean {
  return Boolean(config.outlookCloud.apiKey && config.outlookCloud.baseUrl);
}

export function getOutlookCloudBaseUrl(): string {
  return config.outlookCloud.baseUrl;
}

export function getOutlookCloudUserId(override?: string | null): string {
  const custom = (override || '').trim();
  return custom || config.outlookCloud.userId;
}

function surfacePrefix(surface: OutlookCloudSurface): string {
  return surface === 'calendar' ? '/v2/microsoft/calendar' : '/v2/microsoft/mail';
}

function parseMicrosoftAuthorizeUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 8192) {
    throw new Error('Outlook cloud connector returned an invalid authorization URL.');
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Outlook cloud connector returned a malformed authorization URL.');
  }
  if (
    parsed.origin !== 'https://login.microsoftonline.com' ||
    parsed.username ||
    parsed.password ||
    !/^\/[^/]+\/oauth2(?:\/v2\.0)?\/authorize$/.test(parsed.pathname)
  ) {
    throw new Error('Unexpected Microsoft OAuth URL origin returned by connector service.');
  }
  return parsed.href;
}

function extractCloudErrorMessage(status: number, bodyText: string): string {
  try {
    const parsed = JSON.parse(bodyText) as { detail?: unknown; error?: unknown; message?: unknown };
    const candidate = parsed.detail ?? parsed.error ?? parsed.message;
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
    if (candidate && typeof candidate === 'object') {
      return JSON.stringify(candidate).slice(0, 220);
    }
  } catch {
    // plain text body
  }
  const clean = bodyText.trim();
  return clean ? clean.slice(0, 220) : `HTTP ${status}`;
}

async function cloudRequest<T>(
  pathWithQuery: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: unknown;
    userId?: string | null;
    timeoutMs?: number;
  } = {}
): Promise<T> {
  if (!isOutlookCloudConfigured()) {
    throw new Error(
      'Tiiny Outlook Connector is not configured. Inject OUTLOOK_CLOUD_BASE_URL and OUTLOOK_CLOUD_API_KEY at startup.'
    );
  }

  const method = options.method || 'GET';
  const url = `${config.outlookCloud.baseUrl}${pathWithQuery}`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${config.outlookCloud.apiKey}`,
    'x-user-id': getOutlookCloudUserId(options.userId),
  };
  let payload: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(options.body);
  }

  const maxAttempts = method === 'GET' ? 2 : 1;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const resp = await fetch(url, {
        method,
        headers,
        body: payload,
        redirect: 'error',
        signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
      });
      const text = await resp.text();
      if (!resp.ok) {
        const errMsg = extractCloudErrorMessage(resp.status, text);
        const err = new Error(`Tiiny Outlook Connector error (${resp.status}): ${errMsg}`) as Error & {
          status?: number;
        };
        err.status = resp.status;
        throw err;
      }
      if (!text.trim()) {
        return {} as T;
      }
      return JSON.parse(text) as T;
    } catch (err) {
      lastError = err;
      const status = (err as { status?: number })?.status;
      // Retry only on transient transport/TLS errors for idempotent GETs
      if (attempt < maxAttempts && !status) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
      throw err;
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Tiiny Outlook Connector request failed');
}

export async function getOutlookCloudAuthUrl(
  surface: OutlookCloudSurface,
  prompt = 'select_account',
  userId?: string | null
): Promise<string> {
  const qs = prompt ? `?prompt=${encodeURIComponent(prompt)}` : '';
  const data = await cloudRequest<{ url?: string }>(`${surfacePrefix(surface)}/auth-url${qs}`, {
    method: 'GET',
    userId,
    timeoutMs: 20_000,
  });
  return parseMicrosoftAuthorizeUrl(data.url);
}

export async function getOutlookCloudStatus(
  surface: OutlookCloudSurface,
  userId?: string | null
): Promise<OutlookCloudStatus> {
  const data = await cloudRequest<{
    connected?: boolean;
    email_address?: string | null;
    connected_at?: string | null;
    status?: string | null;
    scopes?: string[];
    missing_scopes?: string[];
  }>(`${surfacePrefix(surface)}/status`, {
    method: 'GET',
    userId,
    timeoutMs: 15_000,
  });

  const connected =
    typeof data.connected === 'boolean'
      ? data.connected
      : data.status === 'connected';

  return {
    connected,
    emailAddress: data.email_address ? String(data.email_address).trim().toLowerCase() : null,
    connectedAt: data.connected_at || null,
    status: data.status || (connected ? 'connected' : 'disconnected'),
    scopes: Array.isArray(data.scopes) ? data.scopes : [],
    missingScopes: Array.isArray(data.missing_scopes) ? data.missing_scopes : [],
  };
}

export async function disconnectOutlookCloud(
  surface: OutlookCloudSurface,
  userId?: string | null
): Promise<boolean> {
  const data = await cloudRequest<{ success?: boolean }>(`${surfacePrefix(surface)}/connection`, {
    method: 'DELETE',
    userId,
    timeoutMs: 25_000,
  });
  return data.success !== false;
}

export async function listOutlookCloudMessages(params: {
  limit?: number;
  sinceDays?: number;
  query?: string;
  userId?: string | null;
}): Promise<OutlookCloudMessage[]> {
  const qs = new URLSearchParams();
  if (params.limit) qs.set('limit', String(Math.max(1, Math.min(params.limit, 100))));
  if (params.sinceDays) qs.set('since_days', String(Math.max(1, Math.min(params.sinceDays, 365))));
  if (params.query && params.query.trim()) qs.set('query', params.query.trim());
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const data = await cloudRequest<{ messages?: OutlookCloudMessage[] }>(
    `/v2/microsoft/mail/messages${suffix}`,
    {
      method: 'GET',
      userId: params.userId,
      timeoutMs: 30_000,
    }
  );
  return Array.isArray(data.messages) ? data.messages : [];
}

export async function sendOutlookCloudMessage(params: {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  bodyText?: string | null;
  bodyHtml?: string | null;
  attachments?: Array<{ filename: string; mime_type: string; content_base64: string }>;
  userId?: string | null;
}): Promise<{ success: boolean; messageId: string; threadId?: string | null }> {
  const payload: Record<string, unknown> = {
    to: params.to,
    subject: params.subject,
    body_text: params.bodyText ?? null,
    body_html: params.bodyHtml ?? null,
  };
  if (params.cc && params.cc.length > 0) payload.cc = params.cc;
  if (params.bcc && params.bcc.length > 0) payload.bcc = params.bcc;
  if (params.attachments && params.attachments.length > 0) payload.attachments = params.attachments;

  const data = await cloudRequest<{
    success?: boolean;
    message_id?: string;
    thread_id?: string | null;
  }>('/v2/microsoft/mail/send', {
    method: 'POST',
    body: payload,
    userId: params.userId,
    timeoutMs: 30_000,
  });

  if (data.success === false) {
    throw new Error('Outlook cloud connector rejected the send request.');
  }

  return {
    success: true,
    messageId: data.message_id || '',
    threadId: data.thread_id ?? null,
  };
}

export async function trashOutlookCloudMessage(messageId: string, userId?: string | null): Promise<void> {
  await cloudRequest('/v2/microsoft/mail/messages/trash', {
    method: 'POST',
    body: { message_id: messageId },
    userId,
    timeoutMs: 20_000,
  });
}

export async function archiveOutlookCloudMessage(messageId: string, userId?: string | null): Promise<void> {
  await cloudRequest('/v2/microsoft/mail/messages/archive', {
    method: 'POST',
    body: { message_id: messageId },
    userId,
    timeoutMs: 20_000,
  });
}

export async function markOutlookCloudMessage(
  messageId: string,
  flags: { read?: boolean; flagged?: boolean },
  userId?: string | null
): Promise<void> {
  const body: Record<string, unknown> = { message_id: messageId };
  if (flags.read !== undefined) body.read = flags.read;
  if (flags.flagged !== undefined) body.flagged = flags.flagged;
  await cloudRequest('/v2/microsoft/mail/messages/mark', {
    method: 'POST',
    body,
    userId,
    timeoutMs: 20_000,
  });
}

export async function listOutlookCloudCalendarEvents(params: {
  timeMin: string;
  timeMax: string;
  limit?: number;
  timeZone?: string;
  userId?: string | null;
}): Promise<OutlookCloudCalendarEvent[]> {
  const qs = new URLSearchParams({
    time_min: params.timeMin,
    time_max: params.timeMax,
    limit: String(Math.max(1, Math.min(params.limit || 100, 100))),
  });
  if (params.timeZone) qs.set('time_zone', params.timeZone);
  const data = await cloudRequest<{ events?: OutlookCloudCalendarEvent[] }>(
    `/v2/microsoft/calendar/events?${qs.toString()}`,
    {
      method: 'GET',
      userId: params.userId,
      timeoutMs: 25_000,
    }
  );
  return Array.isArray(data.events) ? data.events : [];
}

export async function createOutlookCloudCalendarEvent(params: {
  summary: string;
  description?: string | null;
  startIso: string;
  endIso: string;
  attendees?: Array<{ email: string }>;
  timeZone?: string;
  userId?: string | null;
}): Promise<{ eventId: string }> {
  const tz = params.timeZone || 'UTC';
  const body: Record<string, unknown> = {
    summary: params.summary,
    start: { dateTime: params.startIso, timeZone: tz },
    end: { dateTime: params.endIso, timeZone: tz },
    timeZone: tz,
  };
  if (params.description) body.description = params.description;
  if (params.attendees && params.attendees.length > 0) {
    body.attendees = params.attendees.map((a) => ({ email: a.email }));
  }

  const data = await cloudRequest<{ id?: string; event_id?: string; success?: boolean }>(
    '/v2/microsoft/calendar/events',
    {
      method: 'POST',
      body,
      userId: params.userId,
      timeoutMs: 25_000,
    }
  );
  return { eventId: data.event_id || data.id || '' };
}
