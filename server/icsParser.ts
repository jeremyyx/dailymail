export interface ParsedCalendarInvite {
  uid: string;
  summary: string;
  start: string;
  end?: string;
  location?: string;
  organizerName?: string;
  organizerEmail?: string;
  attendees: Array<{ name?: string; email: string; status?: string }>;
  description?: string;
  meetingUrl?: string;
  method?: string;
  rsvpStatus?: 'accepted' | 'tentative' | 'declined' | 'pending';
}

function unfoldIcs(raw: string): string[] {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

function unescapeIcsValue(val: string): string {
  return val
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function parseIcsDate(val: string): string {
  const clean = val.trim();
  // Format: 20261215T140000Z or 20261215T140000 or 20261215
  const m = clean.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) return clean;
  const [, y, mo, d, h, mi, s, z] = m;
  if (!h) return `${y}-${mo}-${d}`;
  return `${y}-${mo}-${d}T${h}:${mi}:${s}${z || ''}`;
}

export function extractMeetingUrl(text: string): string | undefined {
  const patterns = [
    /https?:\/\/[a-z0-9.-]*zoom\.us\/j\/[^\s<>)"']+/i,
    /https?:\/\/meet\.google\.com\/[a-z0-9-]+/i,
    /https?:\/\/teams\.microsoft\.com\/l\/meetup-join\/[^\s<>)"']+/i,
    /https?:\/\/vc\.feishu\.cn\/j\/[^\s<>)"']+/i,
    /https?:\/\/meeting\.tencent\.com\/dm\/[^\s<>)"']+/i,
    /https?:\/\/cal\.com\/[^\s<>)"']+/i,
  ];
  for (const re of patterns) {
    const match = text.match(re);
    if (match) return match[0];
  }
  return undefined;
}

export function parseIcsContent(raw: string): ParsedCalendarInvite | null {
  if (!raw || !/BEGIN:VEVENT/i.test(raw)) return null;
  const lines = unfoldIcs(raw);

  let inEvent = false;
  let method = 'REQUEST';
  let uid = '';
  let summary = '';
  let start = '';
  let end = '';
  let location = '';
  let description = '';
  let organizerName = '';
  let organizerEmail = '';
  const attendees: Array<{ name?: string; email: string; status?: string }> = [];

  for (const line of lines) {
    if (/^METHOD:/i.test(line)) {
      method = line.slice(7).trim().toUpperCase();
      continue;
    }
    if (/^BEGIN:VEVENT/i.test(line)) {
      inEvent = true;
      continue;
    }
    if (/^END:VEVENT/i.test(line)) {
      break;
    }
    if (!inEvent) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const keyPart = line.slice(0, colonIdx);
    const valPart = line.slice(colonIdx + 1);
    const [propName, ...paramParts] = keyPart.split(';');
    const prop = propName.toUpperCase();
    const params = paramParts.join(';');

    if (prop === 'UID') uid = valPart.trim();
    else if (prop === 'SUMMARY') summary = unescapeIcsValue(valPart);
    else if (prop === 'DTSTART') start = parseIcsDate(valPart);
    else if (prop === 'DTEND') end = parseIcsDate(valPart);
    else if (prop === 'LOCATION') location = unescapeIcsValue(valPart);
    else if (prop === 'DESCRIPTION') description = unescapeIcsValue(valPart);
    else if (prop === 'ORGANIZER') {
      const cnMatch = params.match(/CN="?([^";]+)"?/i);
      organizerName = cnMatch ? cnMatch[1].trim() : '';
      organizerEmail = valPart.replace(/^mailto:/i, '').trim().toLowerCase();
    } else if (prop === 'ATTENDEE') {
      const cnMatch = params.match(/CN="?([^";]+)"?/i);
      const partstatMatch = params.match(/PARTSTAT=([A-Z-]+)/i);
      const email = valPart.replace(/^mailto:/i, '').trim().toLowerCase();
      if (email) {
        attendees.push({
          name: cnMatch ? cnMatch[1].trim() : undefined,
          email,
          status: partstatMatch ? partstatMatch[1].toLowerCase() : undefined,
        });
      }
    }
  }

  if (!summary && !start) return null;
  const meetingUrl = extractMeetingUrl(`${location}\n${description}`);

  return {
    uid: uid || `ics-${Date.now()}`,
    summary: summary || 'Calendar Invitation',
    start,
    end: end || undefined,
    location: location || undefined,
    organizerName: organizerName || undefined,
    organizerEmail: organizerEmail || undefined,
    attendees: attendees.slice(0, 20),
    description: description ? description.slice(0, 800) : undefined,
    meetingUrl,
    method,
    rsvpStatus: 'pending',
  };
}

export function parseAllIcsEvents(raw: string): ParsedCalendarInvite[] {
  if (!raw || !raw.includes('BEGIN:VEVENT')) return [];
  const unfolded = unfoldIcs(raw).join('\n');
  const methodMatch = unfolded.match(/^METHOD:(.+)$/im);
  const method = methodMatch ? methodMatch[1].trim().toUpperCase() : 'PUBLISH';
  const eventBlocks = unfolded.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/gi) || [];
  const results: ParsedCalendarInvite[] = [];

  for (const block of eventBlocks) {
    const wrapped = `BEGIN:VCALENDAR\r\nMETHOD:${method}\r\n${block}\r\nEND:VCALENDAR`;
    const parsed = parseIcsContent(wrapped);
    if (parsed) results.push(parsed);
  }
  return results;
}

export function buildIcsMeetingRequest(params: {
  uid?: string;
  summary: string;
  startIso: string;
  endIso: string;
  organizerEmail: string;
  organizerName: string;
  attendees: Array<{ name?: string; email: string }>;
  location?: string;
  description?: string;
}): string {
  const uid = params.uid || `tiiny-mtg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@tiiny.mail`;
  const fmtUtc = (iso: string) =>
    new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const stamp = fmtUtc(new Date().toISOString());
  const startFmt = fmtUtc(params.startIso);
  const endFmt = fmtUtc(params.endIso);
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Tiiny Mail//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:REQUEST',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${startFmt}`,
    `DTEND:${endFmt}`,
    `SUMMARY:${esc(params.summary)}`,
    params.location ? `LOCATION:${esc(params.location)}` : '',
    params.description ? `DESCRIPTION:${esc(params.description)}` : '',
    `ORGANIZER;CN="${params.organizerName.replace(/"/g, '')}":mailto:${params.organizerEmail}`,
    ...params.attendees.map(
      (a) =>
        `ATTENDEE;CN="${(a.name || a.email).replace(/"/g, '')}";ROLE=REQ-PARTICIPANT;RSVP=TRUE:mailto:${a.email}`
    ),
    'STATUS:CONFIRMED',
    'END:VEVENT',
    'END:VCALENDAR',
  ];

  return lines.filter(Boolean).join('\r\n');
}

export function buildIcsRsvpReply(params: {
  invite: ParsedCalendarInvite;
  attendeeEmail: string;
  attendeeName: string;
  status: 'accepted' | 'tentative' | 'declined';
}): string {
  const partstat = params.status.toUpperCase();
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const startFmt = params.invite.start.replace(/[-:]/g, '');
  const endFmt = (params.invite.end || params.invite.start).replace(/[-:]/g, '');

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Tiiny Mail//EN',
    'METHOD:REPLY',
    'BEGIN:VEVENT',
    `UID:${params.invite.uid}`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${startFmt}`,
    `DTEND:${endFmt}`,
    `SUMMARY:${params.invite.summary}`,
    params.invite.organizerEmail ? `ORGANIZER:mailto:${params.invite.organizerEmail}` : '',
    `ATTENDEE;CN="${params.attendeeName}";PARTSTAT=${partstat}:mailto:${params.attendeeEmail}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ]
    .filter(Boolean)
    .join('\r\n');
}
