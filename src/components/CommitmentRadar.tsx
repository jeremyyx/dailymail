import React, { useMemo, useState } from 'react';
import { Check, RefreshCw, X } from 'lucide-react';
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

function formatDueText(item: CommitmentItem): { text: string; overdue: boolean } | null {
  if (item.isOverdue) {
    return { text: `${item.daysOverdue}d overdue`, overdue: true };
  }
  if (item.isDueToday) {
    return { text: 'Due today', overdue: false };
  }
  if (item.dueLabel) {
    return { text: item.dueLabel, overdue: false };
  }
  if (item.dueDate) {
    return { text: `Due ${item.dueDate.slice(5)}`, overdue: false };
  }
  if (item.direction === 'waiting_on_them' && item.waitingDays > 0) {
    return { text: `${item.waitingDays}d`, overdue: false };
  }
  return null;
}

export const CommitmentRadar: React.FC<Props> = ({
  data,
  scanning,
  onOpenThread,
  onMarkDone,
  onDismiss,
  onNudge,
}) => {
  const [tab, setTab] = useState<FilterTab>('all');
  const [nudgingId, setNudgingId] = useState<string | null>(null);

  const madeByMe = data?.madeByMe || [];
  const waitingOnThem = data?.waitingOnThem || [];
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

  // Zero-clutter rule: if there are no active commitments and we aren't scanning, render nothing instead of an empty widget
  if (totalCount === 0 && !scanning) {
    return null;
  }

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

  const showFilterTabs = madeByMe.length > 0 && waitingOnThem.length > 0;

  return (
    <section aria-label="Follow-ups" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          paddingBottom: 6,
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
          <h2
            style={{
              fontSize: 14,
              lineHeight: '20px',
              fontWeight: 600,
              letterSpacing: '-0.012em',
              color: 'var(--text-primary)',
              margin: 0,
            }}
          >
            Follow-ups
          </h2>
          <span className="tabular-nums" style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
            {totalCount}
          </span>
        </div>

        {showFilterTabs && (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }} role="tablist">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'made_by_me', label: 'Mine' },
                { id: 'waiting_on_them', label: 'Waiting' },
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
                    padding: '2px 8px',
                    fontSize: 12,
                    fontWeight: active ? 560 : 450,
                    color: active ? 'var(--text-primary)' : 'var(--text-tertiary)',
                    cursor: 'pointer',
                  }}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {visibleItems.map((item, idx) => {
          const busy = nudgingId === item.id;
          const due = formatDueText(item);
          const who = item.counterpartyName || item.counterpartyEmail;
          const ctaLabel = item.direction === 'made_by_me' ? 'Draft update' : 'Nudge';

          return (
            <div
              key={item.id}
              onClick={() => onOpenThread(item.threadId)}
              role="button"
              tabIndex={0}
              className={`today-row${busy ? ' is-busy' : ''}`}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onOpenThread(item.threadId);
                }
              }}
              style={{
                borderTop: idx > 0 ? '1px solid var(--border-subtle)' : 'none',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                padding: '9px 10px',
                position: 'relative',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: '1 1 200px', minWidth: 0 }}>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onMarkDone(item);
                  }}
                  title="Mark done"
                  aria-label={`Mark "${item.summary}" completed`}
                  style={{
                    width: 16,
                    height: 16,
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
                    e.currentTarget.style.borderColor = 'var(--text-secondary)';
                    e.currentTarget.style.color = 'var(--text-secondary)';
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.borderColor = 'var(--border-default)';
                    e.currentTarget.style.color = 'transparent';
                  }}
                >
                  <Check size={9.5} strokeWidth={2.5} />
                </button>

                <div
                  style={{
                    flex: 1,
                    minWidth: 0,
                    display: 'flex',
                    alignItems: 'baseline',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <span style={{ fontSize: 13.5, fontWeight: 560, color: 'var(--text-primary)' }}>
                    {item.summary}
                  </span>
                  <span
                    style={{
                      fontSize: 12.5,
                      color: 'var(--text-tertiary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {item.direction === 'made_by_me' ? `Promised to ${who}` : `Waiting on ${who}`}
                  </span>
                </div>
              </div>

              <div
                style={{
                  position: 'relative',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'flex-end',
                  flexShrink: 0,
                  marginLeft: 'auto',
                  minHeight: 22,
                }}
              >
                {due && (
                  <span
                    className="tabular-nums today-row-hover-hide"
                    style={{
                      fontSize: 12,
                      fontWeight: due.overdue ? 560 : 450,
                      color: due.overdue ? 'var(--state-error)' : 'var(--text-tertiary)',
                      whiteSpace: 'nowrap',
                      textAlign: 'right',
                    }}
                  >
                    {due.text}
                  </span>
                )}

                <div
                  className="today-row-hover-reveal"
                  style={{
                    position: 'absolute',
                    right: 0,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    paddingLeft: 18,
                    background: 'linear-gradient(90deg, transparent 0%, var(--fill-hover) 18%)',
                  }}
                >
                  <button
                    type="button"
                    className="btn btn-outline btn-xs"
                    style={{ height: 22, padding: '0 8px', fontSize: 11.5, whiteSpace: 'nowrap' }}
                    disabled={Boolean(nudgingId)}
                    onClick={(e) => void handleNudgeClick(item, e)}
                  >
                    {busy && <RefreshCw size={10.5} className="spin" aria-hidden="true" />}
                    <span>{busy ? 'Drafting…' : ctaLabel}</span>
                  </button>

                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 20, height: 20 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDismiss(item);
                    }}
                    title="Dismiss"
                    aria-label="Dismiss follow-up"
                  >
                    <X size={11} />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
