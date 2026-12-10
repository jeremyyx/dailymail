import React, { useMemo, useState } from 'react';
import {
  Check,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import type { CommitmentItem, CommitmentRadarData } from '../types';

interface Props {
  data: CommitmentRadarData | null;
  scanning: boolean;
  onScan: () => void;
  onOpenThread: (threadId: string) => void;
  onMarkDone: (item: CommitmentItem) => void;
  onDismiss: (item: CommitmentItem) => void;
  onNudge: (item: CommitmentItem) => Promise<void>;
}

type FilterTab = 'all' | 'made_by_me' | 'waiting_on_them';

function formatDueText(item: CommitmentItem): { text: string; urgent: boolean } | null {
  if (item.isOverdue) {
    return { text: `${item.daysOverdue}d overdue`, urgent: true };
  }
  if (item.isDueToday) {
    return { text: 'Due today', urgent: true };
  }
  if (item.dueLabel) {
    return { text: item.dueLabel, urgent: false };
  }
  if (item.dueDate) {
    return { text: `Due ${item.dueDate.slice(5)}`, urgent: false };
  }
  if (item.direction === 'waiting_on_them' && item.waitingDays > 0) {
    return { text: `${item.waitingDays}d waiting`, urgent: false };
  }
  return null;
}

export const CommitmentRadar: React.FC<Props> = ({
  data,
  scanning,
  onScan,
  onOpenThread,
  onMarkDone,
  onDismiss,
  onNudge,
}) => {
  const [tab, setTab] = useState<FilterTab>('all');
  const [nudgingId, setNudgingId] = useState<string | null>(null);

  const madeByMe = data?.madeByMe || [];
  const waitingOnThem = data?.waitingOnThem || [];
  const overdueCount = data?.overdueCount || 0;
  const totalCount = madeByMe.length + waitingOnThem.length;

  const visibleItems = useMemo(() => {
    const merged =
      tab === 'made_by_me'
        ? madeByMe
        : tab === 'waiting_on_them'
          ? waitingOnThem
          : [...madeByMe, ...waitingOnThem].sort((a, b) => {
              if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
              if (a.isDueToday !== b.isDueToday) return a.isDueToday ? -1 : 1;
              return (b.daysOverdue || 0) - (a.daysOverdue || 0);
            });
    return merged.slice(0, 6);
  }, [tab, madeByMe, waitingOnThem]);

  const handleNudgeClick = async (item: CommitmentItem, e: React.MouseEvent) => {
    e.stopPropagation();
    if (nudgingId) return;
    setNudgingId(item.id);
    try {
      await onNudge(item);
    } finally {
      setNudgingId(null);
    }
  };

  return (
    <section
      aria-label="Follow-ups and commitments"
      style={{
        borderTop: '1px solid var(--border-subtle)',
        borderBottom: '1px solid var(--border-subtle)',
        padding: '14px 0',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}
    >
      {/* Compact Editorial Section Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <h2
              style={{
                fontSize: 12,
                lineHeight: '16px',
                fontWeight: 620,
                letterSpacing: '0.04em',
                textTransform: 'uppercase',
                color: 'var(--text-tertiary)',
                margin: 0,
              }}
            >
              Follow-ups
            </h2>
            {overdueCount > 0 && (
              <span
                className="tabular-nums"
                style={{
                  fontSize: 12,
                  fontWeight: 560,
                  color: 'var(--state-error)',
                }}
              >
                {overdueCount} overdue
              </span>
            )}
          </div>

          {totalCount > 0 && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }} role="tablist">
              {(
                [
                  { id: 'all', label: 'All', count: totalCount },
                  { id: 'made_by_me', label: 'You owe', count: madeByMe.length },
                  { id: 'waiting_on_them', label: 'Waiting', count: waitingOnThem.length },
                ] as const
              ).map((t) => {
                const active = tab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTab(t.id)}
                    style={{
                      background: active ? 'var(--fill-hover)' : 'transparent',
                      border: 'none',
                      borderRadius: 6,
                      padding: '3px 8px',
                      fontSize: 12,
                      fontWeight: active ? 580 : 460,
                      color: active ? 'var(--text-primary)' : 'var(--text-tertiary)',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      transition: 'background-color 140ms ease, color 140ms ease',
                    }}
                  >
                    <span>{t.label}</span>
                    <span className="tabular-nums" style={{ opacity: 0.7 }}>
                      {t.count}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <button
          type="button"
          className="btn btn-ghost btn-xs"
          style={{ color: 'var(--text-tertiary)', height: 24 }}
          onClick={onScan}
          disabled={scanning}
          title="Scan recent Priority & Waiting emails for commitments"
        >
          <RefreshCw size={11.5} className={scanning ? 'spin' : ''} aria-hidden="true" />
          <span>{scanning ? 'Scanning…' : 'Scan'}</span>
        </button>
      </div>

      {/* Unified Hairline Ledger — zero empty half-box */}
      {totalCount === 0 ? (
        <div style={{ fontSize: 13, color: 'var(--text-tertiary)', padding: '2px 0' }}>
          No open promises or overdue follow-ups.
        </div>
      ) : visibleItems.length === 0 ? (
        <div style={{ fontSize: 13, color: 'var(--text-tertiary)', padding: '4px 0' }}>
          {tab === 'made_by_me'
            ? 'Nothing owed by you right now.'
            : 'Nothing waiting on others right now.'}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {visibleItems.map((item, idx) => {
            const busy = nudgingId === item.id;
            const due = formatDueText(item);
            const ctaLabel = item.direction === 'made_by_me' ? 'Draft update' : 'Gentle nudge';

            return (
              <div
                key={item.id}
                className="today-row"
                onClick={() => onOpenThread(item.threadId)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onOpenThread(item.threadId);
                  }
                }}
                style={{
                  borderTop: idx > 0 ? '1px solid var(--border-subtle)' : 'none',
                  borderRadius: 6,
                  padding: '9px 10px',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                }}
              >
                {/* 1-click complete circle */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onMarkDone(item);
                  }}
                  title="Mark completed"
                  aria-label={`Mark "${item.summary}" completed`}
                  style={{
                    width: 17,
                    height: 17,
                    marginTop: 2,
                    borderRadius: 99,
                    border: '1.5px solid var(--border-default)',
                    background: 'transparent',
                    color: 'transparent',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    flexShrink: 0,
                    padding: 0,
                    transition: 'border-color 140ms ease, color 140ms ease',
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.borderColor = 'var(--state-success)';
                    e.currentTarget.style.color = 'var(--state-success)';
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.borderColor = 'var(--border-default)';
                    e.currentTarget.style.color = 'transparent';
                  }}
                >
                  <Check size={10} strokeWidth={2.5} />
                </button>

                {/* Primary text */}
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 620,
                        letterSpacing: '0.04em',
                        textTransform: 'uppercase',
                        color: item.direction === 'made_by_me' ? 'var(--text-secondary)' : 'var(--text-tertiary)',
                        flexShrink: 0,
                      }}
                    >
                      {item.direction === 'made_by_me' ? 'You owe' : 'Waiting'}
                    </span>
                    <span
                      style={{
                        fontSize: 13.5,
                        lineHeight: '19px',
                        fontWeight: 560,
                        color: 'var(--text-primary)',
                      }}
                    >
                      {item.summary}
                    </span>
                  </div>

                  <div
                    style={{
                      fontSize: 12.5,
                      lineHeight: '18px',
                      color: 'var(--text-secondary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <span>
                      {item.direction === 'made_by_me' ? 'To ' : 'From '}
                      {item.counterpartyName || item.counterpartyEmail}
                    </span>
                    {item.quote && (
                      <span style={{ color: 'var(--text-tertiary)' }}> · “{item.quote}”</span>
                    )}
                  </div>
                </div>

                {/* Right meta & quiet action */}
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0, marginTop: 1 }}>
                  {due && (
                    <span
                      className="tabular-nums"
                      style={{
                        fontSize: 12,
                        fontWeight: due.urgent ? 580 : 450,
                        color: due.urgent ? 'var(--state-error)' : 'var(--text-tertiary)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {due.text}
                    </span>
                  )}

                  <button
                    type="button"
                    className={`btn btn-xs ${item.isOverdue ? 'btn-solid' : 'btn-outline'}`}
                    style={{ height: 26, padding: '0 9px' }}
                    disabled={Boolean(nudgingId)}
                    onClick={(e) => void handleNudgeClick(item, e)}
                  >
                    {busy ? (
                      <RefreshCw size={11} className="spin" aria-hidden="true" />
                    ) : (
                      <Send size={11} aria-hidden="true" />
                    )}
                    <span>{busy ? 'Drafting…' : ctaLabel}</span>
                  </button>

                  <button
                    type="button"
                    className="icon-btn today-row-hover-reveal"
                    style={{ width: 22, height: 22 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDismiss(item);
                    }}
                    title="Dismiss"
                    aria-label="Dismiss commitment"
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
