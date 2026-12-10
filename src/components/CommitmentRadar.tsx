import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  Clock,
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

function renderDueBadge(item: CommitmentItem) {
  if (item.isOverdue) {
    return (
      <span className="pill pill-red tabular-nums">
        <AlertCircle size={10} />
        Overdue {item.daysOverdue}d
      </span>
    );
  }
  if (item.isDueToday) {
    return <span className="pill pill-orange">Due today</span>;
  }
  if (item.dueLabel) {
    return <span className="pill pill-neutral">{item.dueLabel}</span>;
  }
  if (item.dueDate) {
    return <span className="pill pill-neutral tabular-nums">Due {item.dueDate.slice(5)}</span>;
  }
  if (item.direction === 'waiting_on_them' && item.waitingDays > 0) {
    return <span className="pill pill-neutral tabular-nums">Waiting {item.waitingDays}d</span>;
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
  const [nudgingId, setNudgingId] = useState<string | null>(null);

  const madeByMe = data?.madeByMe || [];
  const waitingOnThem = data?.waitingOnThem || [];
  const overdueCount = data?.overdueCount || 0;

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

  const renderColumn = (
    title: string,
    icon: React.ReactNode,
    items: CommitmentItem[],
    emptyText: string,
    ctaLabel: string
  ) => (
    <div
      style={{
        background: 'var(--fill-container)',
        border: '1px solid var(--border-default)',
        boxShadow: 'var(--shadow-card)',
        borderRadius: 'var(--radius-12)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        minWidth: 0,
      }}
    >
      <div
        style={{
          padding: '10px 14px',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          {icon}
          <span style={{ font: 'var(--Title2-Emphasized)', color: 'var(--text-primary)' }}>{title}</span>
        </div>
        <span className="pill pill-neutral tabular-nums">{items.length}</span>
      </div>

      {items.length === 0 ? (
        <div style={{ padding: '18px 14px', font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
          {emptyText}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {items.slice(0, 5).map((item, idx) => {
            const busy = nudgingId === item.id;
            return (
              <div
                key={item.id}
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
                  padding: '11px 14px',
                  borderTop: idx > 0 ? '1px solid var(--border-subtle)' : 'none',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  cursor: 'pointer',
                  background: item.isOverdue ? 'rgba(229, 72, 77, 0.03)' : 'transparent',
                  transition: 'background 120ms ease',
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--fill-hover)')}
                onMouseLeave={(e) =>
                  (e.currentTarget.style.background = item.isOverdue ? 'rgba(229, 72, 77, 0.03)' : 'transparent')
                }
              >
                {/* 1-click Complete button */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onMarkDone(item);
                  }}
                  title="Mark completed"
                  aria-label={`Mark "${item.summary}" completed`}
                  style={{
                    width: 18,
                    height: 18,
                    marginTop: 1,
                    borderRadius: 99,
                    border: '1.5px solid var(--border-default)',
                    background: 'var(--fill-control-surface)',
                    color: 'var(--text-tertiary)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    flexShrink: 0,
                    padding: 0,
                    transition: 'border-color 140ms ease, background 140ms ease, color 140ms ease',
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.borderColor = 'var(--state-success)';
                    e.currentTarget.style.color = 'var(--state-success)';
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.borderColor = 'var(--border-default)';
                    e.currentTarget.style.color = 'var(--text-tertiary)';
                  }}
                >
                  <Check size={10} strokeWidth={2.5} />
                </button>

                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                    <span
                      style={{
                        fontSize: 13,
                        lineHeight: '18px',
                        fontWeight: 560,
                        color: 'var(--text-primary)',
                      }}
                    >
                      {item.summary}
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                      {renderDueBadge(item)}
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 20, height: 20 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDismiss(item);
                        }}
                        title="Dismiss"
                        aria-label="Dismiss commitment"
                      >
                        <X size={11} />
                      </button>
                    </div>
                  </div>

                  <div
                    style={{
                      font: 'var(--Label-regular)',
                      color: 'var(--text-secondary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {item.direction === 'made_by_me' ? 'To' : 'From'} {item.counterpartyName || item.counterpartyEmail}
                    {item.quote ? ` · “${item.quote}”` : item.threadSubject ? ` · ${item.threadSubject}` : ''}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 2 }}>
                    <span
                      style={{
                        fontSize: 11,
                        color: 'var(--text-tertiary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {item.threadSubject}
                    </span>
                    <button
                      type="button"
                      className={`btn btn-xs ${item.isOverdue ? 'btn-solid' : 'btn-outline'}`}
                      style={{ height: 24, padding: '0 9px', flexShrink: 0 }}
                      disabled={Boolean(nudgingId)}
                      onClick={(e) => void handleNudgeClick(item, e)}
                    >
                      {busy ? <RefreshCw size={11} className="spin" /> : <Send size={11} />}
                      <span>{busy ? 'Drafting…' : ctaLabel}</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <h2 style={{ font: 'var(--Title1-Emphasized)', margin: 0 }}>Commitment &amp; Follow-up Radar</h2>
          {overdueCount > 0 ? (
            <span className="pill pill-red tabular-nums">
              <AlertCircle size={10} />
              {overdueCount} overdue
            </span>
          ) : (
            <span className="pill pill-green">All on track</span>
          )}
        </div>

        <button
          type="button"
          className="btn btn-ghost btn-xs"
          onClick={onScan}
          disabled={scanning}
          title="Scan recent Priority & Waiting emails for commitments"
        >
          <RefreshCw size={12} className={scanning ? 'spin' : ''} />
          <span>{scanning ? 'Scanning…' : 'Scan radar'}</span>
        </button>
      </div>

      <div className="commitment-radar-grid">
        {renderColumn(
          'Promises I made',
          <ArrowUpRight size={14} style={{ color: 'var(--state-info)' }} />,
          madeByMe,
          'No open promises you owe others right now.',
          'Draft update'
        )}
        {renderColumn(
          'Waiting on them',
          <Clock size={14} style={{ color: 'var(--state-warning)' }} />,
          waitingOnThem,
          'No overdue deliverables waiting on others.',
          'Gentle nudge'
        )}
      </div>
    </section>
  );
};
