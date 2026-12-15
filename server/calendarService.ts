import crypto from 'node:crypto';
import {
  db,
  safeJsonParse,
  serializeAttachment,
  serializeCalendarEvent,
  serializeCalendarSource,
  type AccountRow,
  type CalendarEventRow,
  type CalendarSourceRow,
  type SuggestedEvent,
  type ThreadRow,
} from './db.ts';
import { decryptSecret } from './crypto.ts';
import { buildIcsMeetingRequest, extractMeetingUrl, parseAllIcsEvents, type ParsedCalendarInvite } from './icsParser.ts';
import { refreshOAuthAccessToken } from './oauthService.ts';
import {
  createOutlookCloudCalendarEvent,
  getOutlookCloudUserId,
  listOutlookCloudCalendarEvents,
} from './outlookCloudService.ts';
import { saveAttachmentBuffer } from './mailService.ts';

export const TIINY_OUTLOOK_CLOUD_CALENDAR_MARKER = 'tiiny-cloud://outlook-calendar';

export interface FreeSlot {
  startIso: string;
  endIso: string;
  dayLabel: string;
  timeRange: string;
  durationMin: number;
}

export function normalizeIcsFeedUrl(raw: string): string {
  return raw.trim().replace(/^webcals?:\/\//i, 'https://');
}

function ensureLocalCalendarSource(): string {
  const existing = db
    .prepare("SELECT id, name FROM calendar_sources WHERE id = 'cal-local-default'")
    .get() as { id: string; name: string } | undefined;
  if (existing) {
    if (existing.name === 'Tiiny Mail Calendar') {
      db.prepare("UPDATE calendar_sources SET name = 'Daily Mail Calendar' WHERE id = 'cal-local-default'").run();
    }
    return existing.id;
  }

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO calendar_sources (id, name, provider, account_id, ics_url, is_enabled, last_synced_at, created_at)
     VALUES ('cal-local-default', 'Daily Mail Calendar', 'local', NULL, NULL, 1, ?, ?)`
  ).run(now, now);
  return 'cal-local-default';
}

export function ensureOAuthCalendarSource(
  accountId: string,
  provider: 'gmail' | 'outlook',
  email: string
): string {
  const calProvider = provider === 'gmail' ? 'google' : 'outlook';
  const existing = db
    .prepare('SELECT id FROM calendar_sources WHERE account_id = ? AND provider = ? LIMIT 1')
    .get(accountId, calProvider) as { id: string } | undefined;
  if (existing) return existing.id;

  const id = `cal-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  const label = `${provider === 'gmail' ? 'Google' : 'Outlook'} Calendar (${email})`;
  db.prepare(
    `INSERT INTO calendar_sources (id, name, provider, account_id, ics_url, is_enabled, created_at)
     VALUES (?, ?, ?, ?, NULL, 1, ?)`
  ).run(id, label, calProvider, accountId, now);
  return id;
}

export function ensureOutlookCloudCalendarSource(
  email?: string | null,
  accountId?: string | null
): string {
  const existing = db
    .prepare('SELECT id, account_id, name FROM calendar_sources WHERE ics_url = ? LIMIT 1')
    .get(TIINY_OUTLOOK_CLOUD_CALENDAR_MARKER) as
    | { id: string; account_id: string | null; name: string }
    | undefined;
  const label = email ? `Outlook Calendar (${email})` : 'Outlook Calendar (Tiiny Cloud)';
  if (existing) {
    db.prepare(
      'UPDATE calendar_sources SET name = ?, account_id = COALESCE(?, account_id), is_enabled = 1 WHERE id = ?'
    ).run(label, accountId ?? null, existing.id);
    return existing.id;
  }

  const id = `cal-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO calendar_sources (id, name, provider, account_id, ics_url, is_enabled, created_at)
     VALUES (?, ?, 'outlook', ?, ?, 1, ?)`
  ).run(id, label, accountId ?? null, TIINY_OUTLOOK_CLOUD_CALENDAR_MARKER, now);
  return id;
}

export function addLocalCalendarEvent(params: {
  summary: string;
  startIso: string;
  endIso: string;
  location?: string;
  meetingUrl?: string;
  sourceId?: string;
}) {
  const sourceId = params.sourceId || ensureLocalCalendarSource();
  const id = `ev-${crypto.randomUUID().slice(0, 12)}`;
  const startAt = new Date(params.startIso).toISOString();
  const endAt = new Date(params.endIso).toISOString();
  db.prepare(
    `INSERT INTO calendar_events (id, source_id, external_id, summary, start_at, end_at, location, meeting_url, is_all_day, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'confirmed')`
  ).run(
    id,
    sourceId,
    id,
    params.summary.trim() || 'Meeting',
    startAt,
    endAt,
    params.location || null,
    params.meetingUrl || extractMeetingUrl(params.location || '') || null
  );
  const row = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id) as unknown as CalendarEventRow;
  return serializeCalendarEvent(row);
}

async function getValidOAuthToken(account: AccountRow): Promise<string> {
  const secret = decryptSecret<{
    accessToken?: string;
    refreshToken?: string;
    expiresAt?: number;
  }>(account.encrypted_secret);
  if (!secret?.accessToken && !secret?.refreshToken) {
    throw new Error('No OAuth token available for this account');
  }
  const expiresAt = secret.expiresAt || 0;
  if (secret.accessToken && Date.now() < expiresAt - 90_000) {
    return secret.accessToken;
  }
  if (!secret.refreshToken) {
    if (secret.accessToken) return secret.accessToken;
    throw new Error('OAuth token expired — please reconnect account');
  }
  const provider = account.provider === 'outlook' ? 'outlook' : 'gmail';
  const refreshed = await refreshOAuthAccessToken(provider, secret.refreshToken);
  return refreshed.accessToken;
}

export async function syncCalendarSource(sourceId: string): Promise<{ syncedCount: number }> {
  const source = db
    .prepare('SELECT * FROM calendar_sources WHERE id = ?')
    .get(sourceId) as unknown as CalendarSourceRow | undefined;
  if (!source) throw new Error('Calendar source not found');
  if (source.provider === 'local') {
    const count = (
      db.prepare('SELECT COUNT(*) as c FROM calendar_events WHERE source_id = ?').get(sourceId) as { c: number }
    ).c;
    return { syncedCount: count };
  }

  const now = new Date();
  const timeMin = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  const timeMax = new Date(now.getTime() + 21 * 24 * 3600 * 1000).toISOString();

  const eventsToStore: Array<{
    externalId: string;
    summary: string;
    startAt: string;
    endAt: string;
    location: string | null;
    meetingUrl: string | null;
    isAllDay: number;
    status: string;
  }> = [];

  try {
    if (source.provider === 'ics' && source.ics_url) {
      const fetchUrl = normalizeIcsFeedUrl(source.ics_url);
      const resp = await fetch(fetchUrl, { signal: AbortSignal.timeout(15000) });
      if (!resp.ok) throw new Error(`Calendar feed returned HTTP ${resp.status}`);
      const rawIcs = await resp.text();
      const parsed = parseAllIcsEvents(rawIcs);
      const minMs = new Date(timeMin).getTime();
      const maxMs = new Date(timeMax).getTime();

      for (const ev of parsed) {
        if (!ev.start) continue;
        const startDate = new Date(ev.start);
        if (Number.isNaN(startDate.getTime())) continue;
        const endDate = ev.end ? new Date(ev.end) : new Date(startDate.getTime() + 60 * 60 * 1000);
        if (endDate.getTime() < minMs || startDate.getTime() > maxMs) continue;
        eventsToStore.push({
          externalId: ev.uid,
          summary: ev.summary,
          startAt: startDate.toISOString(),
          endAt: endDate.toISOString(),
          location: ev.location || null,
          meetingUrl: ev.meetingUrl || null,
          isAllDay: ev.start.length <= 10 ? 1 : 0,
          status: 'confirmed',
        });
      }
    } else if (source.provider === 'google' && source.account_id) {
      const acc = db
        .prepare('SELECT * FROM accounts WHERE id = ?')
        .get(source.account_id) as unknown as AccountRow | undefined;
      if (!acc || acc.auth_type !== 'oauth2') {
        throw new Error('Google Calendar sync requires an OAuth2 Gmail account (or add a private iCal .ics URL)');
      }
      const token = await getValidOAuthToken(acc);
      const url = new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events');
      url.searchParams.set('singleEvents', 'true');
      url.searchParams.set('orderBy', 'startTime');
      url.searchParams.set('timeMin', timeMin);
      url.searchParams.set('timeMax', timeMax);
      url.searchParams.set('maxResults', '100');

      const resp = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15000),
      });
      if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`Google Calendar API error (${resp.status}): ${body.slice(0, 140)}`);
      }
      const data = (await resp.json()) as {
        items?: Array<{
          id?: string;
          summary?: string;
          status?: string;
          location?: string;
          description?: string;
          hangoutLink?: string;
          start?: { dateTime?: string; date?: string };
          end?: { dateTime?: string; date?: string };
        }>;
      };
      for (const item of data.items || []) {
        if (item.status === 'cancelled') continue;
        const startRaw = item.start?.dateTime || item.start?.date;
        const endRaw = item.end?.dateTime || item.end?.date;
        if (!startRaw || !endRaw) continue;
        eventsToStore.push({
          externalId: item.id || crypto.randomUUID(),
          summary: item.summary || 'Busy',
          startAt: new Date(startRaw).toISOString(),
          endAt: new Date(endRaw).toISOString(),
          location: item.location || null,
          meetingUrl: item.hangoutLink || extractMeetingUrl(`${item.location || ''}\n${item.description || ''}`) || null,
          isAllDay: item.start?.date ? 1 : 0,
          status: item.status || 'confirmed',
        });
      }
    } else if (
      source.provider === 'outlook' &&
      (source.ics_url === TIINY_OUTLOOK_CLOUD_CALENDAR_MARKER ||
        (source.account_id &&
          (
            db.prepare('SELECT auth_type FROM accounts WHERE id = ?').get(source.account_id) as
              | { auth_type?: string }
              | undefined
          )?.auth_type === 'tiiny_cloud'))
    ) {
      let cloudUserId: string | undefined;
      if (source.account_id) {
        const acc = db
          .prepare('SELECT encrypted_secret FROM accounts WHERE id = ?')
          .get(source.account_id) as { encrypted_secret?: string } | undefined;
        const sec = acc?.encrypted_secret ? decryptSecret<{ cloudUserId?: string }>(acc.encrypted_secret) : null;
        cloudUserId = sec?.cloudUserId;
      }
      const cloudEvents = await listOutlookCloudCalendarEvents({
        timeMin,
        timeMax,
        limit: 100,
        timeZone: 'UTC',
        userId: getOutlookCloudUserId(cloudUserId),
      });
      for (const item of cloudEvents) {
        const startRaw = item.start?.dateTime || item.start?.date;
        const endRaw = item.end?.dateTime || item.end?.date;
        if (!startRaw || !endRaw) continue;
        const normalizeIso = (raw: string, tz?: string): string => {
          if (/Z$|[+-]\d{2}:?\d{2}$/.test(raw)) return new Date(raw).toISOString();
          if (raw.length === 10) return new Date(`${raw}T00:00:00Z`).toISOString();
          return new Date(tz === 'UTC' || !tz ? `${raw}Z` : raw).toISOString();
        };
        const startIso = normalizeIso(startRaw, item.start?.timeZone);
        const endIso = normalizeIso(endRaw, item.end?.timeZone);
        if (Number.isNaN(Date.parse(startIso)) || Number.isNaN(Date.parse(endIso))) continue;
        eventsToStore.push({
          externalId: item.id || crypto.randomUUID(),
          summary: item.summary || 'Busy',
          startAt: startIso,
          endAt: endIso,
          location: item.location || null,
          meetingUrl: extractMeetingUrl(`${item.location || ''}\n${item.description || ''}`) || null,
          isAllDay: item.start?.date ? 1 : 0,
          status: 'confirmed',
        });
      }
    } else if (source.provider === 'outlook' && source.account_id) {
      const acc = db
        .prepare('SELECT * FROM accounts WHERE id = ?')
        .get(source.account_id) as unknown as AccountRow | undefined;
      if (!acc || acc.auth_type !== 'oauth2') {
        throw new Error('Outlook Calendar sync requires an OAuth2 Outlook account');
      }
      const token = await getValidOAuthToken(acc);
      const url = new URL('https://graph.microsoft.com/v1.0/me/calendarView');
      url.searchParams.set('startDateTime', timeMin);
      url.searchParams.set('endDateTime', timeMax);
      url.searchParams.set('$top', '100');

      const resp = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15000),
      });
      if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`Microsoft Graph Calendar error (${resp.status}): ${body.slice(0, 140)}`);
      }
      const data = (await resp.json()) as {
        value?: Array<{
          id?: string;
          subject?: string;
          isAllDay?: boolean;
          isCancelled?: boolean;
          location?: { displayName?: string };
          onlineMeeting?: { joinUrl?: string };
          start?: { dateTime?: string };
          end?: { dateTime?: string };
        }>;
      };
      for (const item of data.value || []) {
        if (item.isCancelled || !item.start?.dateTime || !item.end?.dateTime) continue;
        eventsToStore.push({
          externalId: item.id || crypto.randomUUID(),
          summary: item.subject || 'Busy',
          startAt: new Date(item.start.dateTime + (item.start.dateTime.endsWith('Z') ? '' : 'Z')).toISOString(),
          endAt: new Date(item.end.dateTime + (item.end.dateTime.endsWith('Z') ? '' : 'Z')).toISOString(),
          location: item.location?.displayName || null,
          meetingUrl: item.onlineMeeting?.joinUrl || null,
          isAllDay: item.isAllDay ? 1 : 0,
          status: 'confirmed',
        });
      }
    }

    // Replace events for this source cleanly
    db.prepare('DELETE FROM calendar_events WHERE source_id = ?').run(sourceId);
    const ins = db.prepare(
      `INSERT INTO calendar_events (id, source_id, external_id, summary, start_at, end_at, location, meeting_url, is_all_day, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const ev of eventsToStore) {
      ins.run(
        `ev-${crypto.randomUUID().slice(0, 12)}`,
        sourceId,
        ev.externalId,
        ev.summary,
        ev.startAt,
        ev.endAt,
        ev.location,
        ev.meetingUrl,
        ev.isAllDay,
        ev.status
      );
    }

    db.prepare('UPDATE calendar_sources SET last_synced_at = ?, last_error = NULL WHERE id = ?').run(
      new Date().toISOString(),
      sourceId
    );
    return { syncedCount: eventsToStore.length };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Calendar sync failed';
    db.prepare('UPDATE calendar_sources SET last_error = ? WHERE id = ?').run(msg, sourceId);
    throw err;
  }
}

export function getUpcomingCalendarEvents(daysAhead = 7) {
  const now = new Date();
  const startIso = new Date(now.getTime() - 2 * 3600 * 1000).toISOString();
  const endIso = new Date(now.getTime() + daysAhead * 24 * 3600 * 1000).toISOString();

  const dbEvents = db
    .prepare(
      `SELECT e.* FROM calendar_events e
       JOIN calendar_sources s ON s.id = e.source_id
       WHERE s.is_enabled = 1 AND e.end_at >= ? AND e.start_at <= ?
       ORDER BY e.start_at ASC`
    )
    .all(startIso, endIso) as unknown as CalendarEventRow[];

  const combined = dbEvents.map(serializeCalendarEvent);
  const seenKeys = new Set(combined.map((e) => `${e.summary.toLowerCase()}|${e.startAt.slice(0, 16)}`));

  // Also merge native .ics invitations received in non-declined emails
  const invRows = db
    .prepare(
      `SELECT m.id, m.calendar_invite_json FROM messages m
       JOIN threads t ON t.id = m.thread_id
       WHERE m.calendar_invite_json IS NOT NULL AND t.is_trashed = 0 AND t.is_spam = 0`
    )
    .all() as Array<{ id: string; calendar_invite_json: string }>;

  for (const row of invRows) {
    const inv = safeJsonParse<ParsedCalendarInvite | null>(row.calendar_invite_json, null);
    if (!inv || !inv.start || inv.rsvpStatus === 'declined') continue;
    const s = new Date(inv.start);
    if (Number.isNaN(s.getTime())) continue;
    const e = inv.end ? new Date(inv.end) : new Date(s.getTime() + 60 * 60 * 1000);
    if (e.toISOString() < startIso || s.toISOString() > endIso) continue;
    const key = `${inv.summary.toLowerCase()}|${s.toISOString().slice(0, 16)}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    combined.push({
      id: `mail-inv-${row.id}`,
      sourceId: 'email-ics',
      externalId: inv.uid,
      summary: inv.summary,
      startAt: s.toISOString(),
      endAt: e.toISOString(),
      location: inv.location || null,
      meetingUrl: inv.meetingUrl || null,
      isAllDay: false,
      status: inv.rsvpStatus || 'pending',
    });
  }

  combined.sort((a, b) => a.startAt.localeCompare(b.startAt));
  return combined;
}

export function computeFreeSlots(options?: {
  daysAhead?: number;
  durationMin?: number;
  workStartHour?: number;
  workEndHour?: number;
}): {
  busyEvents: ReturnType<typeof getUpcomingCalendarEvents>;
  freeSlots: FreeSlot[];
  summaryText: string;
} {
  const daysAhead = Math.min(Math.max(options?.daysAhead ?? 5, 1), 14);
  const durationMin = Math.min(Math.max(options?.durationMin ?? 30, 15), 180);
  const workStartHour = options?.workStartHour ?? 9;
  const workEndHour = options?.workEndHour ?? 18;

  const busyEvents = getUpcomingCalendarEvents(daysAhead + 1);
  const busyIntervals = busyEvents
    .filter((e) => !e.isAllDay)
    .map((e) => ({
      start: new Date(e.startAt).getTime(),
      end: new Date(e.endAt).getTime(),
    }))
    .filter((b) => !Number.isNaN(b.start) && !Number.isNaN(b.end) && b.end > b.start)
    .sort((a, b) => a.start - b.start);

  const now = new Date();
  const freeSlots: FreeSlot[] = [];
  const minWindowMs = durationMin * 60 * 1000;

  let checkedDays = 0;
  let offset = 0;
  while (checkedDays < daysAhead && offset < 14) {
    const day = new Date(now);
    day.setDate(now.getDate() + offset);
    offset++;

    const dow = day.getDay();
    if (dow === 0 || dow === 6) continue; // skip weekends for default business availability

    const workStart = new Date(day);
    workStart.setHours(workStartHour, 0, 0, 0);
    const workEnd = new Date(day);
    workEnd.setHours(workEndHour, 0, 0, 0);

    // If today, start from next 30-min boundary at least 30 min from now
    let cursor = workStart.getTime();
    if (day.toDateString() === now.toDateString()) {
      const nextHalf = Math.ceil((now.getTime() + 30 * 60 * 1000) / (30 * 60 * 1000)) * (30 * 60 * 1000);
      cursor = Math.max(cursor, nextHalf);
    }
    if (cursor + minWindowMs > workEnd.getTime()) continue;

    checkedDays++;
    const dayEnd = workEnd.getTime();
    const dayLabel = day.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

    const overlapping = busyIntervals.filter((b) => b.end > cursor && b.start < dayEnd);
    for (const b of overlapping) {
      if (b.start - cursor >= minWindowMs) {
        const sDate = new Date(cursor);
        const eDate = new Date(b.start);
        freeSlots.push({
          startIso: sDate.toISOString(),
          endIso: eDate.toISOString(),
          dayLabel,
          timeRange: `${sDate.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })} – ${eDate.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`,
          durationMin: Math.round((b.start - cursor) / 60000),
        });
      }
      cursor = Math.max(cursor, b.end);
    }

    if (dayEnd - cursor >= minWindowMs) {
      const sDate = new Date(cursor);
      const eDate = new Date(dayEnd);
      freeSlots.push({
        startIso: sDate.toISOString(),
        endIso: eDate.toISOString(),
        dayLabel,
        timeRange: `${sDate.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })} – ${eDate.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`,
        durationMin: Math.round((dayEnd - cursor) / 60000),
      });
    }
  }

  // Group concisely for AI prompt injection
  const byDay = new Map<string, string[]>();
  for (const slot of freeSlots.slice(0, 12)) {
    const arr = byDay.get(slot.dayLabel) || [];
    arr.push(slot.timeRange);
    byDay.set(slot.dayLabel, arr);
  }
  const summaryText = Array.from(byDay.entries())
    .map(([d, ranges]) => `- ${d}: ${ranges.join(', ')}`)
    .join('\n');

  return { busyEvents, freeSlots: freeSlots.slice(0, 16), summaryText };
}

export function listCalendarSources() {
  ensureLocalCalendarSource();
  const rows = db
    .prepare('SELECT * FROM calendar_sources ORDER BY created_at ASC')
    .all() as unknown as CalendarSourceRow[];
  return rows.map(serializeCalendarSource);
}

/**
 * Superhuman Go-style Instant Event creator:
 * Writes directly to Google Calendar / Outlook Calendar when the account has OAuth write scope;
 * gracefully falls back to Daily Mail local calendar + downloadable/attachable .ics invite.
 */
export async function createInstantCalendarEvent(params: {
  threadId?: string | null;
  accountId: string;
  title: string;
  startIso: string;
  endIso: string;
  location?: string | null;
  description?: string | null;
  attendees?: Array<{ name?: string; email: string }>;
}) {
  const account = db
    .prepare('SELECT * FROM accounts WHERE id = ?')
    .get(params.accountId) as unknown as AccountRow | undefined;
  if (!account) throw new Error('Account not found');

  const title = params.title.trim() || 'Meeting';
  const startIso = new Date(params.startIso).toISOString();
  const endIso = new Date(params.endIso).toISOString();
  const attendees = (params.attendees || []).filter((a) => a.email && a.email.includes('@'));

  let createdProvider: 'google' | 'outlook' | 'local' = 'local';
  let externalEventId: string | null = null;
  let fallbackReason: string | null = null;

  if (account.auth_type === 'oauth2' && account.provider === 'gmail') {
    try {
      const token = await getValidOAuthToken(account);
      const resp = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          summary: title,
          location: params.location || undefined,
          description: params.description || undefined,
          start: { dateTime: startIso },
          end: { dateTime: endIso },
          attendees: attendees.map((a) => ({ email: a.email, displayName: a.name || undefined })),
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { id?: string; hangoutLink?: string };
        externalEventId = data.id || `gcal-${crypto.randomUUID().slice(0, 8)}`;
        createdProvider = 'google';
        const srcId = ensureOAuthCalendarSource(account.id, 'gmail', account.email);
        addLocalCalendarEvent({
          summary: title,
          startIso,
          endIso,
          location: params.location || undefined,
          meetingUrl: data.hangoutLink || undefined,
          sourceId: srcId,
        });
      } else if (resp.status === 403 || resp.status === 401) {
        fallbackReason = 'Saved locally + .ics ready (reconnect Google OAuth to enable direct calendar write)';
      } else {
        fallbackReason = `Saved locally + .ics ready (Google Calendar returned HTTP ${resp.status})`;
      }
    } catch {
      fallbackReason = 'Saved locally + .ics ready (Google Calendar unreachable)';
    }
  } else if (account.auth_type === 'tiiny_cloud' && account.provider === 'outlook') {
    try {
      const sec = decryptSecret<{ cloudUserId?: string }>(account.encrypted_secret);
      const created = await createOutlookCloudCalendarEvent({
        summary: title,
        description: params.description || undefined,
        startIso,
        endIso,
        attendees: attendees.map((a) => ({ email: a.email })),
        timeZone: 'UTC',
        userId: getOutlookCloudUserId(sec?.cloudUserId),
      });
      externalEventId = created.eventId || `mscal-${crypto.randomUUID().slice(0, 8)}`;
      createdProvider = 'outlook';
      const srcId = ensureOutlookCloudCalendarSource(account.email, account.id);
      addLocalCalendarEvent({
        summary: title,
        startIso,
        endIso,
        location: params.location || undefined,
        sourceId: srcId,
      });
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 400 || status === 401 || status === 403 || status === 404) {
        fallbackReason =
          'Saved locally + .ics ready (connect Outlook Calendar in Settings for direct cloud calendar write)';
      } else {
        fallbackReason = 'Saved locally + .ics ready (Outlook Calendar temporarily unreachable)';
      }
    }
  } else if (account.auth_type === 'oauth2' && account.provider === 'outlook') {
    try {
      const token = await getValidOAuthToken(account);
      const resp = await fetch('https://graph.microsoft.com/v1.0/me/events', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          subject: title,
          body: params.description ? { contentType: 'Text', content: params.description } : undefined,
          location: params.location ? { displayName: params.location } : undefined,
          start: { dateTime: startIso, timeZone: 'UTC' },
          end: { dateTime: endIso, timeZone: 'UTC' },
          attendees: attendees.map((a) => ({
            emailAddress: { address: a.email, name: a.name || a.email },
            type: 'required',
          })),
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { id?: string; onlineMeeting?: { joinUrl?: string } };
        externalEventId = data.id || `mscal-${crypto.randomUUID().slice(0, 8)}`;
        createdProvider = 'outlook';
        const srcId = ensureOAuthCalendarSource(account.id, 'outlook', account.email);
        addLocalCalendarEvent({
          summary: title,
          startIso,
          endIso,
          location: params.location || undefined,
          meetingUrl: data.onlineMeeting?.joinUrl || undefined,
          sourceId: srcId,
        });
      } else if (resp.status === 403 || resp.status === 401) {
        fallbackReason = 'Saved locally + .ics ready (reconnect Outlook OAuth for direct calendar write)';
      }
    } catch {
      fallbackReason = 'Saved locally + .ics ready';
    }
  }

  let localEvent = null;
  let icsAttachment = null;
  if (createdProvider === 'local') {
    localEvent = addLocalCalendarEvent({
      summary: title,
      startIso,
      endIso,
      location: params.location || undefined,
    });
    externalEventId = localEvent.id;

    const icsContent = buildIcsMeetingRequest({
      summary: title,
      startIso,
      endIso,
      organizerEmail: account.email,
      organizerName: account.name || account.email,
      attendees,
      location: params.location || undefined,
      description: params.description || undefined,
    });
    const savedAtt = saveAttachmentBuffer({
      accountId: account.id,
      filename: 'invite.ics',
      contentType: 'text/calendar; charset=utf-8; method=REQUEST',
      content: Buffer.from(icsContent, 'utf8'),
    });
    icsAttachment = serializeAttachment(savedAtt);
  }

  let updatedSuggested: SuggestedEvent | null = null;
  if (params.threadId) {
    const tRow = db.prepare('SELECT ai_suggested_event_json FROM threads WHERE id = ?').get(params.threadId) as
      | Pick<ThreadRow, 'ai_suggested_event_json'>
      | undefined;
    const prev = safeJsonParse<SuggestedEvent | null>(tRow?.ai_suggested_event_json || null, null);
    updatedSuggested = {
      title,
      durationMin: Math.max(15, Math.round((new Date(endIso).getTime() - new Date(startIso).getTime()) / 60000)),
      location: params.location || prev?.location || null,
      preferredTimeHint: prev?.preferredTimeHint || null,
      attendees: attendees.length > 0 ? attendees : prev?.attendees || [],
      proposedSlots: prev?.proposedSlots || [],
      createdEventId: externalEventId,
      createdProvider,
      createdStartIso: startIso,
      createdAt: new Date().toISOString(),
    };
    db.prepare('UPDATE threads SET ai_suggested_event_json = ? WHERE id = ?').run(
      JSON.stringify(updatedSuggested),
      params.threadId
    );
  }

  return {
    ok: true,
    provider: createdProvider,
    eventId: externalEventId,
    fallbackReason,
    attachment: icsAttachment,
    suggestedEvent: updatedSuggested,
    freeSlots: computeFreeSlots({ daysAhead: 5, durationMin: 30 }).freeSlots,
  };
}
