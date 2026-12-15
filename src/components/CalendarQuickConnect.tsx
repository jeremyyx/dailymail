import React, { useEffect, useRef, useState } from 'react';
import { Calendar, Check, ExternalLink, Link2, Plus, RefreshCw, X } from 'lucide-react';
import { api } from '../api';
import type { CalendarSource, MailAccount, OAuthCapabilities } from '../types';

type FeedProviderId = 'google' | 'feishu' | 'outlook' | 'icloud';

interface FeedGuideSpec {
  id: FeedProviderId;
  label: string;
  defaultName: string;
  settingsUrl: string;
  actionLabel: string;
  placeholder: string;
  steps: string[];
  highlightField: string;
  highlightSample: string;
  urlBar: string;
  note?: string;
}

const FEED_GUIDES: FeedGuideSpec[] = [
  {
    id: 'google',
    label: 'Google Calendar',
    defaultName: 'Google Calendar',
    settingsUrl: 'https://calendar.google.com/calendar/u/0/r/settings',
    actionLabel: 'Open Google Calendar Settings',
    placeholder: 'https://calendar.google.com/calendar/ical/.../basic.ics',
    urlBar: 'calendar.google.com/calendar/u/0/r/settings',
    steps: [
      'Click your calendar under “Settings for my calendars” on the left.',
      'Scroll to “Integrate calendar” and copy “Secret address in iCal format”.',
    ],
    highlightField: 'Secret address in iCal format',
    highlightSample: 'https://calendar.google.com/calendar/ical/.../private-xxxx/basic.ics',
    note: 'Read-only private feed — no OAuth app setup required.',
  },
  {
    id: 'feishu',
    label: 'Feishu 飞书',
    defaultName: 'Feishu Calendar',
    settingsUrl: 'https://calendar.feishu.cn/',
    actionLabel: 'Open Feishu Calendar',
    placeholder: 'https://www.feishu.cn/calendar/v4/ical/...ics',
    urlBar: 'calendar.feishu.cn',
    steps: [
      'Hover over your calendar on the left sidebar → click “···” → Calendar Settings (设置).',
      'Open “Subscribe / Export” (订阅或导出) and copy the iCal URL (日历订阅链接).',
    ],
    highlightField: 'iCal 订阅链接 (Subscribe via URL)',
    highlightSample: 'https://www.feishu.cn/calendar/v4/ical/xxxx.ics',
    note: 'Works with both Feishu (飞书) and Lark international accounts.',
  },
  {
    id: 'outlook',
    label: 'Outlook',
    defaultName: 'Outlook Calendar',
    settingsUrl: 'https://outlook.live.com/calendar/0/options/calendar/SharedCalendars',
    actionLabel: 'Open Outlook Shared Calendars',
    placeholder: 'https://outlook.live.com/owa/calendar/.../calendar.ics',
    urlBar: 'outlook.live.com/calendar/0/options/calendar/SharedCalendars',
    steps: [
      'Under “Publish a calendar”, pick your calendar and select “Can view all details” (or “Can view when I’m busy”).',
      'Click Publish, then click the ICS link and choose “Copy link”.',
    ],
    highlightField: 'Published ICS link',
    highlightSample: 'https://outlook.live.com/owa/calendar/.../reachcalendar.ics',
    note: 'For Microsoft 365 work accounts, use outlook.office.com → Settings → Shared calendars.',
  },
  {
    id: 'icloud',
    label: 'iCloud',
    defaultName: 'iCloud Calendar',
    settingsUrl: 'https://www.icloud.com/calendar/',
    actionLabel: 'Open iCloud Calendar',
    placeholder: 'webcal://p123-caldav.icloud.com/published/2/...',
    urlBar: 'icloud.com/calendar',
    steps: [
      'Click the Share icon (person / broadcast icon) next to your calendar on the left.',
      'Turn on “Public Calendar” and click “Copy Link” (webcal:// is converted automatically).',
    ],
    highlightField: 'Public Calendar Link',
    highlightSample: 'webcal://p123-caldav.icloud.com/published/2/xxxx',
    note: 'Daily Mail automatically converts webcal:// links to secure https://.',
  },
];

function openSideWindow(url: string) {
  window.open(url, '_blank', 'noopener,noreferrer');
}

interface Props {
  accounts: MailAccount[];
  calendarSources: CalendarSource[];
  oauth: OAuthCapabilities | null;
  onJumpToOAuthConfig: (provider: 'gmail' | 'outlook') => void;
  onCalendarUpdated: () => void;
  onToast: (msg: string) => void;
}

export function CalendarQuickConnect({
  accounts,
  calendarSources,
  oauth,
  onJumpToOAuthConfig,
  onCalendarUpdated,
  onToast,
}: Props) {
  const [selectedGuide, setSelectedGuide] = useState<FeedProviderId | null>(null);
  const [calName, setCalName] = useState('');
  const [calUrl, setCalUrl] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [startingOAuth, setStartingOAuth] = useState<'gmail' | 'outlook' | null>(null);
  const [pollingOutlookCal, setPollingOutlookCal] = useState(false);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const outlookCalPollRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      outlookCalPollRef.current?.abort();
    };
  }, []);

  const activeGuide = FEED_GUIDES.find((g) => g.id === selectedGuide) || null;
  const isOutlookCloudReady = Boolean(oauth?.details.outlook.cloudConfigured);
  const hasOutlookCalendarSource = calendarSources.some((s) => s.provider === 'outlook');

  const oauthAccounts = accounts.filter(
    (a) => a.authType === 'oauth2' && (a.provider === 'gmail' || a.provider === 'outlook')
  );
  const unlinkedOAuthAccounts = oauthAccounts.filter(
    (a) =>
      !calendarSources.some(
        (s) => s.accountId === a.id && (s.provider === 'google' || s.provider === 'outlook')
      )
  );
  const linkedOAuthAccounts = oauthAccounts.filter((a) =>
    calendarSources.some(
      (s) => s.accountId === a.id && (s.provider === 'google' || s.provider === 'outlook')
    )
  );

  const handleSelectGuide = (guide: FeedGuideSpec) => {
    if (selectedGuide === guide.id) {
      setSelectedGuide(null);
      return;
    }
    setSelectedGuide(guide.id);
    if (!calName.trim() || FEED_GUIDES.some((g) => g.defaultName === calName.trim())) {
      setCalName(guide.defaultName);
    }
    setTimeout(() => urlInputRef.current?.focus(), 60);
  };

  const handleConnectFeed = async () => {
    const trimmed = calUrl.trim();
    if (!trimmed) return;
    setConnecting(true);
    try {
      const res = await api.addCalendarSource({
        name: calName.trim() || activeGuide?.defaultName || 'Work Calendar',
        provider: 'ics',
        icsUrl: trimmed,
      });
      setCalName('');
      setCalUrl('');
      setSelectedGuide(null);
      onCalendarUpdated();
      onToast(
        res.syncError
          ? `Added calendar (${res.syncError})`
          : `Connected calendar · ${res.syncedCount} upcoming event${res.syncedCount === 1 ? '' : 's'}`
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not add calendar');
    } finally {
      setConnecting(false);
    }
  };

  const handleOutlookCloudCalendarConnect = async () => {
    outlookCalPollRef.current?.abort();
    setPollingOutlookCal(true);
    const popup = window.open('about:blank', '_blank');
    try {
      const { url } = await api.getOutlookCloudAuthUrl('calendar');
      if (popup && !popup.closed) popup.location.href = url;
      else window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      try {
        popup?.close();
      } catch {
        // ignore
      }
      setPollingOutlookCal(false);
      onToast(err instanceof Error ? err.message : 'Could not start Outlook Calendar sign-in');
      return;
    }

    const controller = new AbortController();
    outlookCalPollRef.current = controller;
    const deadline = Date.now() + 180_000;
    try {
      while (!controller.signal.aborted && Date.now() < deadline) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 1500);
          controller.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(t);
              resolve();
            },
            { once: true }
          );
        });
        if (controller.signal.aborted) break;
        try {
          const status = await api.getOutlookCloudStatus('calendar');
          if (status.connected) {
            onCalendarUpdated();
            onToast(
              status.syncError
                ? `Outlook Calendar connected (${status.syncError})`
                : `Connected Outlook Calendar · ${status.syncedCount || 0} upcoming event${status.syncedCount === 1 ? '' : 's'}`
            );
            break;
          }
        } catch {
          // keep polling
        }
      }
    } finally {
      setPollingOutlookCal(false);
      if (outlookCalPollRef.current === controller) outlookCalPollRef.current = null;
    }
  };

  const handleOAuthCalendarConnect = async (provider: 'gmail' | 'outlook') => {
    if (provider === 'outlook' && isOutlookCloudReady) {
      await handleOutlookCloudCalendarConnect();
      return;
    }
    const configured = provider === 'gmail' ? Boolean(oauth?.gmail) : Boolean(oauth?.outlook);
    if (!configured) {
      onJumpToOAuthConfig(provider);
      return;
    }
    setStartingOAuth(provider);
    try {
      const { url } = await api.startOAuth(provider);
      window.location.href = url;
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not start 1-click sign-in');
      setStartingOAuth(null);
    }
  };

  return (
    <div
      style={{
        padding: '12px 16px 2px 16px',
        borderTop: '1px solid var(--border-subtle)',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      {/* 1-Click OAuth Auto-Calendar Strip */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <span style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>
            1-Click OAuth Calendar (auto-syncs with mail)
          </span>
          {linkedOAuthAccounts.length > 0 && (
            <span className="pill pill-green" style={{ height: 20, fontSize: 11 }}>
              <Check size={10} strokeWidth={2.5} /> Auto-linked
            </span>
          )}
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {unlinkedOAuthAccounts.map((a) => (
            <button
              key={a.id}
              type="button"
              className="btn btn-solid btn-xs"
              onClick={async () => {
                try {
                  const res = await api.addCalendarSource({
                    name: `${a.provider === 'gmail' ? 'Google' : 'Outlook'} Calendar (${a.email})`,
                    provider: a.provider === 'gmail' ? 'google' : 'outlook',
                    accountId: a.id,
                  });
                  onCalendarUpdated();
                  onToast(res.syncError || `Synced ${res.syncedCount} events from ${a.email}`);
                } catch (err) {
                  onToast(err instanceof Error ? err.message : 'Calendar link failed');
                }
              }}
            >
              <Plus size={11} />
              <span>
                Link {a.provider === 'gmail' ? 'Google' : 'Outlook'} Calendar ({a.email})
              </span>
            </button>
          ))}

          {!oauthAccounts.some((a) => a.provider === 'gmail') && (
            <button
              type="button"
              className="btn btn-outline btn-xs"
              disabled={startingOAuth === 'gmail'}
              onClick={() => void handleOAuthCalendarConnect('gmail')}
            >
              <Calendar size={12} />
              <span>
                {oauth?.gmail
                  ? startingOAuth === 'gmail'
                    ? 'Redirecting…'
                    : '1-Click Google Calendar (OAuth)'
                  : 'Set up 1-Click Google OAuth'}
              </span>
            </button>
          )}

          {!hasOutlookCalendarSource && !oauthAccounts.some((a) => a.provider === 'outlook') && (
            <button
              type="button"
              className={`btn btn-xs ${isOutlookCloudReady ? 'btn-solid' : 'btn-outline'}`}
              disabled={startingOAuth === 'outlook' || pollingOutlookCal}
              onClick={() => void handleOAuthCalendarConnect('outlook')}
            >
              {pollingOutlookCal ? <RefreshCw size={12} className="spin" /> : <Calendar size={12} />}
              <span>
                {pollingOutlookCal
                  ? 'Waiting for Microsoft sign-in…'
                  : isOutlookCloudReady
                    ? '1-Click Outlook Calendar (Tiiny Cloud)'
                    : oauth?.outlook
                      ? startingOAuth === 'outlook'
                        ? 'Redirecting…'
                        : '1-Click Outlook Calendar (OAuth)'
                      : 'Set up 1-Click Outlook OAuth'}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Guided iCal (.ics / webcal://) Quick Connect */}
      <div
        style={{
          paddingTop: 10,
          borderTop: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <span style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>
            Quick connect via private iCal link (no OAuth needed)
          </span>
          <span style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)', fontSize: 11 }}>
            Pick a provider for 1-click jump &amp; guide
          </span>
        </div>

        {/* 4 Quick Provider Selector Chips */}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {FEED_GUIDES.map((g) => {
            const isSelected = selectedGuide === g.id;
            return (
              <button
                key={g.id}
                type="button"
                className={`btn btn-xs ${isSelected ? 'btn-solid' : 'btn-outline'}`}
                onClick={() => handleSelectGuide(g)}
                style={{ height: 28, padding: '0 10px' }}
              >
                <Link2 size={11} />
                <span>{g.label}</span>
              </button>
            );
          })}
        </div>

        {/* Inline Visual Setup Guide Card */}
        {activeGuide && (
          <div
            style={{
              background: 'var(--fill-control-surface)',
              border: '1px solid var(--border-default)',
              borderRadius: 'var(--radius-12)',
              padding: '12px 14px',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ font: 'var(--Body2)', fontWeight: 600, color: 'var(--text-primary)' }}>
                {activeGuide.label} · 10-second setup
              </div>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 22, height: 22 }}
                onClick={() => setSelectedGuide(null)}
                aria-label="Close guide"
              >
                <X size={13} />
              </button>
            </div>

            {/* Steps */}
            <ol
              style={{
                margin: 0,
                paddingLeft: 18,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                font: 'var(--Label-regular)',
                color: 'var(--text-secondary)',
              }}
            >
              {activeGuide.steps.map((s, idx) => (
                <li key={idx}>{s}</li>
              ))}
            </ol>

            {/* Mini Browser Preview highlighting what to copy */}
            <div
              style={{
                background: 'var(--fill-bg)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-10)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '5px 10px',
                  borderBottom: '1px solid var(--border-subtle)',
                  fontSize: 10,
                  color: 'var(--text-tertiary)',
                  fontFamily: 'var(--font-family-code)',
                }}
              >
                <span style={{ width: 6, height: 6, borderRadius: 99, background: 'var(--border-default)' }} />
                <span style={{ width: 6, height: 6, borderRadius: 99, background: 'var(--border-default)' }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {activeGuide.urlBar}
                </span>
              </div>
              <div style={{ padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-primary)' }}>
                  {activeGuide.highlightField}
                </div>
                <div
                  style={{
                    border: '1.5px solid var(--state-info)',
                    background: 'var(--blue-05)',
                    borderRadius: 6,
                    padding: '5px 8px',
                    fontFamily: 'var(--font-family-code)',
                    fontSize: 10.5,
                    color: 'var(--text-primary)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {activeGuide.highlightSample}
                </div>
              </div>
            </div>

            {/* High-contrast Open Side-Window CTA */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-solid btn-xs"
                style={{ height: 30, padding: '0 12px' }}
                onClick={() => openSideWindow(activeGuide.settingsUrl)}
              >
                <span>{activeGuide.actionLabel}</span>
                <ExternalLink size={12} />
              </button>
              {activeGuide.note && (
                <span style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)', fontSize: 11 }}>
                  {activeGuide.note}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Paste & Connect Row */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input
            className="input input-compact"
            style={{ width: 150 }}
            placeholder="Calendar name"
            value={calName}
            onChange={(e) => setCalName(e.target.value)}
          />
          <input
            ref={urlInputRef}
            className="input input-compact"
            style={{ flex: 1, minWidth: 200 }}
            placeholder={activeGuide?.placeholder || 'Paste https://...ics or webcal://... link'}
            value={calUrl}
            onChange={(e) => setCalUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && calUrl.trim() && !connecting) {
                e.preventDefault();
                void handleConnectFeed();
              }
            }}
          />
          <button
            type="button"
            className="btn btn-solid btn-xs"
            style={{ height: 32 }}
            disabled={!calUrl.trim() || connecting}
            onClick={() => void handleConnectFeed()}
          >
            {connecting ? <RefreshCw size={12} className="spin" /> : null}
            <span>{connecting ? 'Syncing…' : 'Connect feed'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
