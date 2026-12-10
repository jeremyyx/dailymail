import React, { useState } from 'react';
import {
  Archive,
  ArrowRight,
  ArrowUpRight,
  Layers,
  RefreshCw,
  RotateCw,
  Search,
} from 'lucide-react';
import type { BriefingData, CommitmentItem, CommitmentRadarData, OrganizeStatus } from '../types';
import { CommitmentRadar } from './CommitmentRadar';
import { renderInlineMarkdown } from './MarkdownText';

interface Props {
  briefing: BriefingData | null;
  commitments: CommitmentRadarData | null;
  scanningCommitments: boolean;
  loading: boolean;
  syncing: boolean;
  archivingDigests: boolean;
  organizeStatus: OrganizeStatus | null;
  untriagedCount: number;
  onSync: () => void;
  onRefreshBriefing: () => void;
  onRunOrganize: (forceAll?: boolean) => void;
  onOpenThread: (threadId: string) => void;
  onArchiveDigests: (threadIds: string[]) => void;
  onOpenAsk: () => void;
  onOpenInbox: () => void;
  onJumpSplit?: (target: 'priority' | 'drafts' | 'waiting' | 'digest') => void;
  onScanCommitments: () => void;
  onMarkCommitmentDone: (item: CommitmentItem) => void;
  onDismissCommitment: (item: CommitmentItem) => void;
  onNudgeCommitment: (item: CommitmentItem) => Promise<void>;
}

const SECTION_LABEL_STYLE: React.CSSProperties = {
  fontSize: 12,
  lineHeight: '16px',
  fontWeight: 620,
  letterSpacing: '0.04em',
  textTransform: 'uppercase',
  color: 'var(--text-tertiary)',
  margin: 0,
};

export const TodayView: React.FC<Props> = ({
  briefing,
  commitments,
  scanningCommitments,
  loading,
  syncing,
  archivingDigests,
  organizeStatus,
  untriagedCount,
  onSync,
  onRefreshBriefing,
  onRunOrganize,
  onOpenThread,
  onArchiveDigests,
  onOpenAsk,
  onOpenInbox,
  onJumpSplit,
  onScanCommitments,
  onMarkCommitmentDone,
  onDismissCommitment,
  onNudgeCommitment,
}) => {
  const [showAllDates, setShowAllDates] = useState(false);
  const isOrganizing = Boolean(organizeStatus?.running);
  const showActions = !(loading && !briefing);

  const dateLine = new Date().toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });

  const allDates = briefing?.upcomingDates || [];
  const visibleDates = showAllDates ? allDates : allDates.slice(0, 6);

  const inlineStats = briefing
    ? ([
        { id: 'priority', count: briefing.counts.priority, label: 'priority' },
        { id: 'drafts', count: briefing.counts.draftsReady, label: 'drafts ready' },
        { id: 'waiting', count: briefing.counts.waiting, label: 'waiting' },
        { id: 'digest', count: briefing.counts.digest, label: 'quiet digests' },
      ] as const).filter((s) => s.count > 0)
    : [];

  return (
    <div className="today-shell">
      <div className="today-container">
        {/* Masthead — Editorial Header, zero KPI box clutter */}
        <header
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 16,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ minWidth: 0, maxWidth: 640 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
              <h1
                style={{
                  fontSize: 24,
                  lineHeight: '30px',
                  fontWeight: 660,
                  letterSpacing: '-0.028em',
                  margin: 0,
                  color: 'var(--text-primary)',
                }}
              >
                {briefing?.greeting || 'Today'}
              </h1>
              <span
                className="tabular-nums"
                style={{
                  fontSize: 13,
                  color: 'var(--text-tertiary)',
                  fontWeight: 450,
                }}
              >
                {dateLine}
              </span>
            </div>

            {/* Quiet inline interactive status strip — replaces 4 generic KPI boxes */}
            {loading && !briefing ? (
              <p style={{ fontSize: 13.5, color: 'var(--text-tertiary)', margin: '6px 0 0 0' }}>
                Preparing your briefing…
              </p>
            ) : (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 6,
                  marginTop: 6,
                  fontSize: 13,
                  color: 'var(--text-secondary)',
                }}
              >
                {inlineStats.length > 0 ? (
                  inlineStats.map((stat, idx) => (
                    <React.Fragment key={stat.id}>
                      {idx > 0 && (
                        <span aria-hidden="true" style={{ color: 'var(--border-default)' }}>
                          ·
                        </span>
                      )}
                      <button
                        type="button"
                        className="today-stat-link"
                        onClick={() => (onJumpSplit ? onJumpSplit(stat.id) : onOpenInbox())}
                      >
                        <strong
                          className="tabular-nums"
                          style={{
                            fontWeight: 620,
                            color: 'var(--text-primary)',
                          }}
                        >
                          {stat.count}
                        </strong>
                        <span>{stat.label}</span>
                      </button>
                    </React.Fragment>
                  ))
                ) : (
                  <span>Inbox clear — nothing urgent right now.</span>
                )}
              </div>
            )}
          </div>

          {showActions && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                className="btn btn-solid btn-sm"
                onClick={onSync}
                disabled={syncing}
              >
                <RefreshCw size={13} className={syncing ? 'spin' : ''} aria-hidden="true" />
                <span>{syncing ? 'Syncing…' : 'Sync'}</span>
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => onRunOrganize(untriagedCount === 0)}
                disabled={isOrganizing}
              >
                <Layers size={13} aria-hidden="true" />
                <span>
                  {isOrganizing
                    ? `Organizing ${organizeStatus?.completed}/${organizeStatus?.total}…`
                    : untriagedCount > 0
                      ? `Organize (${untriagedCount})`
                      : 'Re-organize'}
                </span>
              </button>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 30, height: 30 }}
                onClick={onRefreshBriefing}
                disabled={loading}
                title="Refresh briefing"
                aria-label="Refresh briefing"
              >
                <RotateCw size={13.5} className={loading ? 'spin' : ''} />
              </button>
            </div>
          )}
        </header>

        {/* Unified Commitment & Follow-up Ledger */}
        <CommitmentRadar
          data={commitments}
          scanning={scanningCommitments}
          onScan={onScanCommitments}
          onOpenThread={onOpenThread}
          onMarkDone={onMarkCommitmentDone}
          onDismiss={onDismissCommitment}
          onNudge={onNudgeCommitment}
        />

        {/* Golden-Ratio Asymmetric Editorial Grid */}
        <div className="today-editorial-grid">
          {/* Primary Focus Column (~62%) */}
          <main style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                paddingBottom: 4,
              }}
            >
              <h2 style={SECTION_LABEL_STYLE}>Needs attention</h2>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                style={{ color: 'var(--text-tertiary)', height: 24 }}
                onClick={onOpenInbox}
              >
                <span>Open inbox</span>
                <ArrowRight size={12} aria-hidden="true" />
              </button>
            </div>

            {!briefing || briefing.attentionItems.length === 0 ? (
              <div
                style={{
                  padding: '28px 0',
                  borderTop: '1px solid var(--border-subtle)',
                  color: 'var(--text-tertiary)',
                  fontSize: 13.5,
                }}
              >
                {isOrganizing
                  ? 'Scanning your inbox…'
                  : 'Nothing urgent needs your reply right now.'}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                {briefing.attentionItems.map((item) => (
                  <button
                    key={item.threadId}
                    type="button"
                    className="today-row"
                    onClick={() => onOpenThread(item.threadId)}
                    style={{
                      borderTop: '1px solid var(--border-subtle)',
                      borderRadius: 6,
                      padding: '13px 10px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        width: '100%',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                        {item.urgency === 'high' && (
                          <span
                            aria-label="Urgent"
                            style={{
                              width: 5,
                              height: 5,
                              borderRadius: 99,
                              background: 'var(--state-warning)',
                              flexShrink: 0,
                            }}
                          />
                        )}
                        <span
                          style={{
                            fontSize: 12.5,
                            fontWeight: 540,
                            color: 'var(--text-secondary)',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {item.sender}
                        </span>
                      </div>

                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                        {item.hasDraft && (
                          <span
                            style={{
                              fontSize: 11.5,
                              fontWeight: 560,
                              color: 'var(--state-success)',
                            }}
                          >
                            Draft ready
                          </span>
                        )}
                        <ArrowUpRight
                          size={13}
                          className="today-row-hover-reveal"
                          style={{ color: 'var(--text-tertiary)' }}
                          aria-hidden="true"
                        />
                      </div>
                    </div>

                    <div
                      style={{
                        fontSize: 14.5,
                        lineHeight: '20px',
                        fontWeight: 590,
                        letterSpacing: '-0.012em',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {item.subject}
                    </div>

                    <div
                      style={{
                        fontSize: 13,
                        lineHeight: '19px',
                        color: 'var(--text-secondary)',
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                      }}
                    >
                      {renderInlineMarkdown(item.summary)}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </main>

          {/* Secondary Quiet Rail (~38%) */}
          <aside className="today-rail" aria-label="Schedule and quiet digests">
            {/* Upcoming Dates — crisp tabular typography, ZERO rainbow pills */}
            <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <h2 style={SECTION_LABEL_STYLE}>Upcoming dates</h2>
                {allDates.length > 6 && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    style={{ color: 'var(--text-tertiary)', height: 22, fontSize: 11.5 }}
                    onClick={() => setShowAllDates((v) => !v)}
                  >
                    {showAllDates ? 'Show less' : `All (${allDates.length})`}
                  </button>
                )}
              </div>

              {visibleDates.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--text-tertiary)', padding: '4px 0' }}>
                  No upcoming dates detected.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  {visibleDates.map((d, idx) => (
                    <button
                      key={`${d.threadId}-${idx}`}
                      type="button"
                      className="today-row"
                      onClick={() => onOpenThread(d.threadId)}
                      style={{
                        borderTop: idx > 0 ? '1px solid var(--border-subtle)' : 'none',
                        padding: '8px 10px',
                        display: 'flex',
                        alignItems: 'baseline',
                        justifyContent: 'space-between',
                        gap: 12,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontSize: 13,
                            lineHeight: '18px',
                            fontWeight: 520,
                            color: 'var(--text-primary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {d.label}
                        </div>
                        <div
                          style={{
                            fontSize: 12,
                            lineHeight: '17px',
                            color: 'var(--text-tertiary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {d.subject}
                        </div>
                      </div>
                      <span
                        className="tabular-nums"
                        style={{
                          fontSize: 12,
                          fontWeight: 520,
                          color: d.type === 'deadline' ? 'var(--text-primary)' : 'var(--text-tertiary)',
                          whiteSpace: 'nowrap',
                          flexShrink: 0,
                        }}
                      >
                        {d.date}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            {/* Waiting On Others — only shown when non-empty */}
            {briefing && briefing.waitingItems.length > 0 && (
              <section
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  paddingTop: 18,
                  borderTop: '1px solid var(--border-subtle)',
                }}
              >
                <h2 style={SECTION_LABEL_STYLE}>Waiting on reply</h2>
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  {briefing.waitingItems.map((w, idx) => (
                    <button
                      key={w.threadId}
                      type="button"
                      className="today-row"
                      onClick={() => onOpenThread(w.threadId)}
                      style={{
                        borderTop: idx > 0 ? '1px solid var(--border-subtle)' : 'none',
                        padding: '8px 10px',
                        display: 'flex',
                        alignItems: 'baseline',
                        justifyContent: 'space-between',
                        gap: 10,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 520,
                            color: 'var(--text-primary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {w.subject}
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                          To {w.recipient}
                        </div>
                      </div>
                      <span
                        className="tabular-nums"
                        style={{
                          fontSize: 12,
                          color: 'var(--text-tertiary)',
                          flexShrink: 0,
                        }}
                      >
                        {w.waitingDays}d
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* Quiet Digest */}
            <section
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                paddingTop: 18,
                borderTop: '1px solid var(--border-subtle)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <h2 style={SECTION_LABEL_STYLE}>Quiet digest</h2>
                {briefing && briefing.digestThreadIds.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    style={{ color: 'var(--text-secondary)', height: 24 }}
                    onClick={() => onArchiveDigests(briefing.digestThreadIds)}
                    disabled={archivingDigests}
                  >
                    {archivingDigests ? (
                      <RefreshCw size={11.5} className="spin" aria-hidden="true" />
                    ) : (
                      <Archive size={11.5} aria-hidden="true" />
                    )}
                    <span>{archivingDigests ? 'Archiving…' : `Archive all (${briefing.digestThreadIds.length})`}</span>
                  </button>
                )}
              </div>

              {!briefing || briefing.digestSummary.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--text-tertiary)', padding: '4px 0' }}>
                  All newsletters and receipts cleared.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  {briefing.digestSummary.slice(0, 6).map((d, idx) => (
                    <button
                      key={d.threadId}
                      type="button"
                      className="today-row"
                      onClick={() => onOpenThread(d.threadId)}
                      style={{
                        borderTop: idx > 0 ? '1px solid var(--border-subtle)' : 'none',
                        padding: '8px 10px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 2,
                      }}
                    >
                      <span style={{ fontSize: 12.5, fontWeight: 560, color: 'var(--text-primary)' }}>
                        {d.source}
                      </span>
                      <span
                        style={{
                          fontSize: 12,
                          lineHeight: '17px',
                          color: 'var(--text-secondary)',
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                        }}
                      >
                        {renderInlineMarkdown(d.takeaway)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            {/* Quiet inline command trigger */}
            <button
              type="button"
              className="today-row"
              onClick={onOpenAsk}
              style={{
                borderTop: '1px solid var(--border-subtle)',
                borderRadius: 0,
                padding: '14px 10px 6px 10px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text-secondary)' }}>
                <Search size={13.5} style={{ color: 'var(--text-tertiary)' }} aria-hidden="true" />
                <span>Ask Daily Mail or run an action…</span>
              </span>
              <kbd
                style={{
                  fontFamily: 'var(--font-family-code)',
                  fontSize: 11,
                  color: 'var(--text-tertiary)',
                  padding: '2px 6px',
                  borderRadius: 5,
                  border: '1px solid var(--border-default)',
                }}
              >
                ⌘K
              </kbd>
            </button>
          </aside>
        </div>
      </div>
    </div>
  );
};
