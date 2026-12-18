import React, { useEffect, useState } from 'react';
import {
  Archive,
  ArrowRight,
  Bell,
  Check,
  Clock,
  FileText,
  Layers,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { api } from '../api';
import type {
  MailAccount,
  OrganizeStatus,
  PersonalProfile,
  ThreadCounts,
} from '../types';
import { BrandMark } from './BrandMark';

export type OnboardingFocusId = 'noise' | 'commitments' | 'expenses' | 'im';

interface Props {
  account: MailAccount;
  profile: PersonalProfile | null;
  counts: ThreadCounts;
  syncing: boolean;
  organizeStatus: OrganizeStatus | null;
  expenseCount: number;
  commitmentCount: number;
  initialFocus: OnboardingFocusId[];
  onFinish: (opts: {
    summaryLanguage: 'auto' | 'en' | 'zh';
    autoSyncIntervalSec: number;
    focus: OnboardingFocusId[];
  }) => Promise<void> | void;
  onSkip: () => void;
}

const FOCUS_OPTIONS: Array<{
  id: OnboardingFocusId;
  title: string;
  desc: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'noise',
    title: 'Clear newsletter noise',
    desc: 'Fold digests & bulk-archive promotions in one click',
    icon: <Archive size={14} />,
  },
  {
    id: 'commitments',
    title: 'Track follow-ups',
    desc: 'Surface promises you made and replies you are waiting on',
    icon: <Clock size={14} />,
  },
  {
    id: 'expenses',
    title: 'Collect invoices & receipts',
    desc: 'Extract amounts, tax, and PDFs automatically for finance',
    icon: <FileText size={14} />,
  },
  {
    id: 'im',
    title: 'Push VIP alerts to IM',
    desc: 'Forward urgent emails to Slack, Feishu, Teams, or Telegram',
    icon: <Bell size={14} />,
  },
];

export const FirstSyncOnboarding: React.FC<Props> = ({
  account,
  profile,
  counts,
  syncing,
  organizeStatus,
  expenseCount,
  commitmentCount,
  initialFocus,
  onFinish,
  onSkip,
}) => {
  const initialInterval = profile?.autoSyncIntervalSec ?? 90;
  const [summaryLanguage, setSummaryLanguage] = useState<'auto' | 'en' | 'zh'>(
    profile?.summaryLanguage || 'auto'
  );
  const [autoFetchEnabled, setAutoFetchEnabled] = useState<boolean>(initialInterval > 0);
  const [autoFetchInterval, setAutoFetchInterval] = useState<60 | 90 | 300>(
    initialInterval === 60 || initialInterval === 300 ? initialInterval : 90
  );
  const [selectedFocus, setSelectedFocus] = useState<OnboardingFocusId[]>(
    initialFocus.length > 0 ? initialFocus : ['noise', 'commitments']
  );
  const [submitting, setSubmitting] = useState(false);
  const [minWaitPassed, setMinWaitPassed] = useState(false);

  useEffect(() => {
    if (profile?.summaryLanguage) {
      setSummaryLanguage(profile.summaryLanguage);
    }
  }, [profile?.summaryLanguage]);

  useEffect(() => {
    if (profile?.autoSyncIntervalSec !== undefined) {
      setAutoFetchEnabled(profile.autoSyncIntervalSec > 0);
      if (profile.autoSyncIntervalSec === 60 || profile.autoSyncIntervalSec === 90 || profile.autoSyncIntervalSec === 300) {
        setAutoFetchInterval(profile.autoSyncIntervalSec);
      }
    }
  }, [profile?.autoSyncIntervalSec]);

  // Unlock primary CTA quickly even if a huge mailbox is still triaging in background
  useEffect(() => {
    const t = setTimeout(() => setMinWaitPassed(true), 4500);
    return () => clearTimeout(t);
  }, []);

  // Trigger fast local heuristic invoice scan & interactive micro-batch triage if untriaged threads remain idle
  useEffect(() => {
    if (counts.all > 0 && expenseCount === 0) {
      void api.scanExpenses(account.id, false).catch(() => {});
    }
    if (counts.untriaged > 0 && !syncing && !organizeStatus?.running && !organizeStatus?.error) {
      void api.organizeAccount(account.id, false).catch(() => {});
    }
  }, [account.id, counts.all, counts.untriaged, expenseCount, syncing, organizeStatus?.running, organizeStatus?.error]);

  const toggleFocus = (id: OnboardingFocusId) => {
    setSelectedFocus((prev) =>
      prev.includes(id)
        ? prev.length > 1
          ? prev.filter((x) => x !== id)
          : prev
        : [...prev, id]
    );
  };

  const totalThreads = counts.all;
  const triagedThreads = Math.max(0, totalThreads - counts.untriaged);
  const isOrganizing = Boolean(organizeStatus?.running);

  // Count how many threads are sorted overall (accurate even across batches)
  const displayRatio =
    totalThreads > 0
      ? Math.min(1, triagedThreads / totalThreads)
      : syncing
        ? 0.15
        : 1;

  const firstBatchReady = totalThreads > 0 && triagedThreads >= Math.min(8, totalThreads);
  const enoughReady = firstBatchReady || (!syncing && !isOrganizing) || minWaitPassed;

  const syncDone = totalThreads > 0 || !syncing;
  const triageDone = totalThreads > 0 && counts.untriaged === 0 && !isOrganizing;
  const activelySorting = !triageDone && (isOrganizing || syncing || counts.untriaged > 0);

  const handleContinue = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onFinish({
        summaryLanguage,
        autoSyncIntervalSec: autoFetchEnabled ? autoFetchInterval : 0,
        focus: selectedFocus,
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="app-shell"
      style={{
        padding: 12,
        minHeight: '100vh',
      }}
    >
      <div
        className="workspace"
        style={{
          overflowY: 'auto',
          padding: '28px 24px 40px 24px',
        }}
      >
        <div
          style={{
            maxWidth: 560,
            width: '100%',
            margin: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 22,
          }}
        >
          {/* Top Bar: Brand + Quiet Skip */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <BrandMark size="sm" />
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              style={{ color: 'var(--text-tertiary)' }}
              onClick={onSkip}
            >
              Skip setup
            </button>
          </div>

          {/* Headline */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <h1
              style={{
                fontSize: 22,
                lineHeight: '28px',
                fontWeight: 650,
                letterSpacing: '-0.026em',
                color: 'var(--text-primary)',
                margin: 0,
              }}
            >
              {triageDone
                ? 'Your local inbox is ready'
                : firstBatchReady
                  ? 'Ready to dive in'
                  : 'Organizing your inbox locally'}
            </h1>
            <p
              style={{
                font: 'var(--Body2)',
                color: 'var(--text-secondary)',
                margin: 0,
              }}
            >
              Connected <strong style={{ fontWeight: 560, color: 'var(--text-primary)' }}>{account.email}</strong> · Everything runs on your local Tiiny engine.
            </p>
          </div>

          {/* Stage Card 1: Live Local Sync & Triage Progress Ledger */}
          <section
            aria-label="Local sync progress"
            style={{
              background: 'var(--fill-bg)',
              border: '1px solid var(--border-default)',
              borderRadius: 'var(--radius-12)',
              padding: '15px 16px',
              display: 'flex',
              flexDirection: 'column',
              gap: 13,
            }}
          >
            {/* Step 1: Encrypted IMAP/OAuth Fetch */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                <span
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 99,
                    background: syncDone ? 'var(--green-10)' : 'var(--fill-hover)',
                    color: syncDone ? 'var(--state-success)' : 'var(--text-secondary)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  {syncDone ? (
                    <Check size={12} strokeWidth={2.5} />
                  ) : (
                    <RefreshCw size={11.5} className="spin" />
                  )}
                </span>
                <span style={{ fontSize: 13.5, fontWeight: 540, color: 'var(--text-primary)' }}>
                  {totalThreads > 0
                    ? `Fetched ${totalThreads} recent conversations`
                    : syncing
                      ? 'Fetching recent conversations…'
                      : 'Mailbox connected'}
                </span>
              </div>
              <span
                style={{
                  fontSize: 11.5,
                  color: 'var(--text-tertiary)',
                  whiteSpace: 'nowrap',
                }}
              >
                Encrypted locally
              </span>
            </div>

            {/* Step 2: Local Model Categorization & Extraction */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 9,
                paddingTop: 11,
                borderTop: '1px solid var(--border-subtle)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                  <span
                    style={{
                      width: 20,
                      height: 20,
                      borderRadius: 99,
                      background: triageDone || firstBatchReady ? 'var(--green-10)' : 'var(--blue-10)',
                      color: triageDone || firstBatchReady ? 'var(--state-success)' : 'var(--blue)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {triageDone ? (
                      <Check size={12} strokeWidth={2.5} />
                    ) : activelySorting ? (
                      <RefreshCw size={11.5} className="spin" />
                    ) : (
                      <Layers size={11.5} />
                    )}
                  </span>
                  <span style={{ fontSize: 13.5, fontWeight: 540, color: 'var(--text-primary)' }}>
                    {triageDone
                      ? 'Local categorization complete'
                      : firstBatchReady && counts.untriaged > 0
                        ? `Newest ${triagedThreads} ready — sorting older ${counts.untriaged} in background`
                        : totalThreads > 0
                          ? `Sorting newest conversations (${triagedThreads} / ${totalThreads})…`
                          : 'Waiting for first batch…'}
                  </span>
                </div>
                {totalThreads > 0 && (
                  <span
                    className="tabular-nums"
                    style={{ fontSize: 12, color: 'var(--text-tertiary)', flexShrink: 0 }}
                  >
                    {triagedThreads}/{totalThreads}
                  </span>
                )}
              </div>

              {/* Crisp 3px Progress Track */}
              <div
                style={{
                  height: 3,
                  width: '100%',
                  borderRadius: 99,
                  background: 'var(--border-default)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    height: '100%',
                    width: `${Math.max(8, Math.round(displayRatio * 100))}%`,
                    background: triageDone || firstBatchReady ? 'var(--state-success)' : 'var(--blue)',
                    borderRadius: 99,
                    transition: 'width 280ms var(--ease-out), background-color 200ms ease',
                  }}
                />
              </div>

              {isOrganizing && organizeStatus?.currentSubject && (
                <div
                  style={{
                    fontSize: 12,
                    color: 'var(--text-tertiary)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Reading: {organizeStatus.currentSubject}
                </div>
              )}

              {/* Live Findings Strip (Tabular monochrome counters) */}
              {totalThreads > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingTop: 2 }}>
                  <span
                    className="tabular-nums"
                    style={{
                      fontSize: 12,
                      padding: '3px 9px',
                      borderRadius: 'var(--radius-6)',
                      background: 'var(--fill-container)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <strong style={{ fontWeight: 620 }}>{counts.priority}</strong> Priority
                  </span>
                  <span
                    className="tabular-nums"
                    style={{
                      fontSize: 12,
                      padding: '3px 9px',
                      borderRadius: 'var(--radius-6)',
                      background: 'var(--fill-container)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <strong style={{ fontWeight: 620, color: 'var(--text-primary)' }}>{counts.digest}</strong> Digests
                  </span>
                  <span
                    className="tabular-nums"
                    style={{
                      fontSize: 12,
                      padding: '3px 9px',
                      borderRadius: 'var(--radius-6)',
                      background: 'var(--fill-container)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <strong style={{ fontWeight: 620, color: 'var(--text-primary)' }}>{counts.fyi}</strong> FYI
                  </span>
                  {expenseCount > 0 && (
                    <span
                      className="tabular-nums"
                      style={{
                        fontSize: 12,
                        padding: '3px 9px',
                        borderRadius: 'var(--radius-6)',
                        background: 'var(--fill-container)',
                        border: '1px solid var(--border-subtle)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <strong style={{ fontWeight: 620, color: 'var(--text-primary)' }}>{expenseCount}</strong> Invoices
                    </span>
                  )}
                  {commitmentCount > 0 && (
                    <span
                      className="tabular-nums"
                      style={{
                        fontSize: 12,
                        padding: '3px 9px',
                        borderRadius: 'var(--radius-6)',
                        background: 'var(--fill-container)',
                        border: '1px solid var(--border-subtle)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <strong style={{ fontWeight: 620, color: 'var(--text-primary)' }}>{commitmentCount}</strong> Follow-ups
                    </span>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* Stage Card 2: Parallel 2-Click Personalization */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Question 1: Language */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                  Summary &amp; draft language
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 1 }}>
                  Used for inbox briefs and reply drafts
                </div>
              </div>

              <div className="segment-control">
                {(
                  [
                    { id: 'auto', label: 'Match email' },
                    { id: 'en', label: 'English' },
                    { id: 'zh', label: '中文' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`segment-item ${summaryLanguage === opt.id ? 'selected' : ''}`}
                    onClick={() => setSummaryLanguage(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Question 2: Periodic Background Auto-Fetch (checked by default, user in control) */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
                padding: '11px 13px',
                borderRadius: 'var(--radius-10)',
                border: autoFetchEnabled
                  ? '1px solid var(--border-default)'
                  : '1px solid var(--border-subtle)',
                background: 'var(--fill-bg)',
              }}
            >
              <button
                type="button"
                role="checkbox"
                aria-checked={autoFetchEnabled}
                onClick={() => setAutoFetchEnabled((v) => !v)}
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  background: 'transparent',
                  border: 'none',
                  padding: 0,
                  textAlign: 'left',
                  cursor: 'pointer',
                  flex: '1 1 240px',
                  minWidth: 0,
                }}
              >
                <span
                  style={{
                    width: 17,
                    height: 17,
                    marginTop: 1,
                    borderRadius: 5,
                    border: autoFetchEnabled ? 'none' : '1.5px solid var(--border-strong, var(--border-default))',
                    background: autoFetchEnabled ? 'var(--blue)' : 'var(--fill-container)',
                    color: 'var(--icon-primary-inverse)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    transition: 'background-color 140ms ease, border-color 140ms ease',
                  }}
                >
                  {autoFetchEnabled && <Check size={11.5} strokeWidth={2.8} />}
                </span>
                <span style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                  <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                    Auto-fetch new emails
                  </span>
                  <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                    {autoFetchEnabled
                      ? `Checks automatically every ${autoFetchInterval === 60 ? '1 min' : autoFetchInterval === 300 ? '5 min' : '90s'} · Turn off anytime in Settings`
                      : 'Manual only — emails fetch only when you click Sync'}
                  </span>
                </span>
              </button>

              {autoFetchEnabled ? (
                <div className="segment-control" aria-label="Auto-fetch frequency">
                  {(
                    [
                      { v: 60 as const, label: '1m' },
                      { v: 90 as const, label: '90s' },
                      { v: 300 as const, label: '5m' },
                    ]
                  ).map((opt) => (
                    <button
                      key={opt.v}
                      type="button"
                      className={`segment-item ${autoFetchInterval === opt.v ? 'selected' : ''}`}
                      onClick={() => setAutoFetchInterval(opt.v)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              ) : (
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 520,
                    color: 'var(--text-tertiary)',
                    padding: '4px 9px',
                    borderRadius: 'var(--radius-6)',
                    background: 'var(--fill-container)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  Manual only
                </span>
              )}
            </div>

            {/* Question 3: Primary Workflows */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                  What should Daily Mail prioritize for you?
                </span>
                <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>Select any</span>
              </div>

              <div className="onboarding-focus-grid">
                {FOCUS_OPTIONS.map((item) => {
                  const active = selectedFocus.includes(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => toggleFocus(item.id)}
                      style={{
                        textAlign: 'left',
                        padding: '11px 13px',
                        borderRadius: 'var(--radius-10)',
                        border: active
                          ? '1px solid var(--blue)'
                          : '1px solid var(--border-default)',
                        background: active ? 'var(--blue-05)' : 'var(--fill-container)',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        transition: 'border-color 140ms ease, background-color 140ms ease',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 7,
                            fontSize: 13,
                            fontWeight: 600,
                            color: 'var(--text-primary)',
                          }}
                        >
                          <span style={{ color: active ? 'var(--blue)' : 'var(--icon-secondary)', display: 'inline-flex' }}>
                            {item.icon}
                          </span>
                          <span>{item.title}</span>
                        </span>
                        <span
                          style={{
                            width: 16,
                            height: 16,
                            borderRadius: 99,
                            border: active ? 'none' : '1px solid var(--border-default)',
                            background: active ? 'var(--blue)' : 'transparent',
                            color: 'var(--icon-primary-inverse)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                          }}
                        >
                          {active && <Check size={10} strokeWidth={2.8} />}
                        </span>
                      </div>
                      <div style={{ fontSize: 12, lineHeight: '16.5px', color: 'var(--text-secondary)' }}>
                        {item.desc}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Footer CTA + Background reassurance */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 2 }}>
            <button
              type="button"
              className="btn btn-solid btn-lg"
              style={{ width: '100%', height: 42, justifyContent: 'center', gap: 8 }}
              disabled={submitting}
              onClick={() => void handleContinue()}
            >
              <span>
                {submitting
                  ? 'Opening inbox…'
                  : enoughReady
                    ? 'Enter Daily Mail'
                    : 'Enter Daily Mail (finishing in background)'}
              </span>
              <ArrowRight size={15} />
            </button>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                fontSize: 11.5,
                color: 'var(--text-tertiary)',
                textAlign: 'center',
              }}
            >
              <ShieldCheck size={13} style={{ color: 'var(--state-success)', flexShrink: 0 }} />
              <span>
                {isOrganizing || counts.untriaged > 0
                  ? 'Remaining emails continue sorting quietly at background priority · Never sends without your click'
                  : '100% local on Tiiny · Read-only sync by default · Never sends without your click'}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
