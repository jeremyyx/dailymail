import React from 'react';
import {
  Archive,
  ArrowRight,
  Calendar,
  Clock,
  FileEdit,
  Layers,
  Newspaper,
  RefreshCw,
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
  const isOrganizing = Boolean(organizeStatus?.running);
  // While the first briefing is still loading, do not show empty Sync/Organize
  // controls that are immediately replaced by the real content.
  const showActions = !(loading && !briefing);

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: '28px 36px 48px 36px', background: 'var(--fill-bg)' }}>
      <div style={{ maxWidth: 960, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 22 }}>
        {/* Hero Header */}
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div style={{ maxWidth: 640 }}>
            <div
              style={{
                fontSize: 11.5,
                fontWeight: 600,
                letterSpacing: '0.04em',
                textTransform: 'uppercase',
                color: 'var(--text-tertiary)',
                marginBottom: 5,
              }}
            >
              {new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
            </div>
            <h1
              style={{
                fontSize: 26,
                lineHeight: '32px',
                fontWeight: 670,
                letterSpacing: '-0.03em',
                margin: '0 0 6px 0',
                color: 'var(--text-primary)',
              }}
            >
              {briefing?.greeting || 'Today’s briefing'}
            </h1>
            <p style={{ font: 'var(--Body1)', color: 'var(--text-secondary)', margin: 0 }}>
              {loading && !briefing
                ? 'Preparing your personal briefing…'
                : briefing?.headline || 'Organize your inbox to surface what matters most today.'}
            </p>
          </div>

          {showActions && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <button className="btn btn-solid btn-sm" onClick={onSync} disabled={syncing}>
              <RefreshCw size={13.5} className={syncing ? 'spin' : ''} />
              <span>{syncing ? 'Syncing mail…' : 'Sync mail'}</span>
            </button>
            <button
              className="btn btn-outline btn-sm"
              onClick={() => onRunOrganize(untriagedCount === 0)}
              disabled={isOrganizing}
            >
              <Layers size={13.5} style={{ color: 'var(--icon-primary)' }} />
              <span>
                {isOrganizing
                  ? `Organizing ${organizeStatus?.completed}/${organizeStatus?.total}…`
                  : untriagedCount > 0
                    ? `Organize (${untriagedCount})`
                    : 'Re-organize'}
              </span>
            </button>
            <button className="btn btn-ghost btn-sm" onClick={onRefreshBriefing} disabled={loading}>
              <RefreshCw size={13.5} className={loading ? 'spin' : ''} />
              <span>Refresh</span>
            </button>
          </div>
          )}
        </div>

        {/* Commitment & Follow-up Radar — prominent top-of-Today panel */}
        <CommitmentRadar
          data={commitments}
          scanning={scanningCommitments}
          onScan={onScanCommitments}
          onOpenThread={onOpenThread}
          onMarkDone={onMarkCommitmentDone}
          onDismiss={onDismissCommitment}
          onNudge={onNudgeCommitment}
        />

        {/* Calm KPI strip */}
        {briefing && (
          <div className="today-stats-grid">
            {(
              [
                { id: 'priority', label: 'Priority', value: briefing.counts.priority, accent: 'var(--state-info)' },
                { id: 'drafts', label: 'Drafts ready', value: briefing.counts.draftsReady, accent: 'var(--state-success)' },
                { id: 'waiting', label: 'Waiting on others', value: briefing.counts.waiting, accent: 'var(--state-warning)' },
                { id: 'digest', label: 'Quiet digests', value: briefing.counts.digest, accent: 'var(--text-secondary)' },
              ] as const
            ).map((stat) => (
              <button
                key={stat.id}
                type="button"
                onClick={() => (onJumpSplit ? onJumpSplit(stat.id) : onOpenInbox())}
                style={{
                  background: 'var(--fill-container)',
                  border: '1px solid var(--border-default)',
                  boxShadow: 'var(--shadow-card)',
                  borderRadius: 'var(--radius-12)',
                  padding: '13px 15px',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  gap: 4,
                  cursor: 'pointer',
                  textAlign: 'left',
                  transition: 'border-color 140ms ease, transform 130ms var(--ease-out)',
                }}
              >
                <span style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>{stat.label}</span>
                <span
                  className="tabular-nums"
                  style={{
                    fontSize: 24,
                    lineHeight: '28px',
                    fontWeight: 660,
                    letterSpacing: '-0.025em',
                    color: stat.value > 0 ? stat.accent : 'var(--text-tertiary)',
                  }}
                >
                  {stat.value}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Main 2-column Briefing Grid */}
        <div className="today-main-grid">
          {/* Left column: Needs Your Attention + Waiting On */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            <section>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                <h2 style={{ font: 'var(--Title1-Emphasized)', margin: 0 }}>Needs your attention</h2>
                <button className="btn btn-ghost btn-xs" onClick={onOpenInbox}>
                  Open inbox <ArrowRight size={12} />
                </button>
              </div>

              <div className="setting-list" style={{ padding: 6 }}>
                {!briefing || briefing.attentionItems.length === 0 ? (
                  <div style={{ padding: '24px 14px', textAlign: 'center', color: 'var(--text-tertiary)' }}>
                    {isOrganizing
                      ? 'Your personal AI is scanning your inbox…'
                      : 'Nothing urgent needs your attention right now.'}
                  </div>
                ) : (
                  briefing.attentionItems.map((item) => (
                    <button
                      key={item.threadId}
                      onClick={() => onOpenThread(item.threadId)}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        background: 'transparent',
                        border: 'none',
                        borderRadius: 'var(--radius-12)',
                        padding: '12px 12px',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 5,
                        transition: 'background 150ms',
                      }}
                      onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--fill-hover)')}
                      onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                          <span
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 99,
                              background: item.urgency === 'high' ? 'var(--state-warning)' : 'var(--state-info)',
                              flexShrink: 0,
                            }}
                          />
                          <span
                            style={{
                              font: 'var(--Title2-Emphasized)',
                              color: 'var(--text-primary)',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {item.sender}
                          </span>
                        </div>
                        {item.hasDraft && (
                          <span className="pill pill-green" style={{ flexShrink: 0 }}>
                            <FileEdit size={11} />
                            Draft ready
                          </span>
                        )}
                      </div>
                      <div style={{ font: 'var(--Body2)', color: 'var(--text-primary)', fontWeight: 500 }}>
                        {item.subject}
                      </div>
                      <div style={{ font: 'var(--Label-regular)', color: 'var(--text-secondary)' }}>{renderInlineMarkdown(item.summary)}</div>
                      <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>{item.reason}</div>
                    </button>
                  ))
                )}
              </div>
            </section>

            {/* Waiting On Others */}
            <section>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 10 }}>
                <Clock size={15} style={{ color: 'var(--state-warning)' }} />
                <h2 style={{ font: 'var(--Title1-Emphasized)', margin: 0 }}>Waiting on others</h2>
              </div>
              <div className="setting-list" style={{ padding: 6 }}>
                {!briefing || briefing.waitingItems.length === 0 ? (
                  <div style={{ padding: '18px 14px', color: 'var(--text-tertiary)', font: 'var(--Body2)' }}>
                    No pending follow-ups.
                  </div>
                ) : (
                  briefing.waitingItems.map((w) => (
                    <button
                      key={w.threadId}
                      onClick={() => onOpenThread(w.threadId)}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        background: 'transparent',
                        border: 'none',
                        borderRadius: 'var(--radius-12)',
                        padding: '10px 12px',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                      }}
                      onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--fill-hover)')}
                      onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ font: 'var(--Title2-regular)', color: 'var(--text-primary)' }}>{w.subject}</div>
                        <div style={{ font: 'var(--Label-regular)', color: 'var(--text-secondary)' }}>
                          To {w.recipient} · No reply for {w.waitingDays}d
                        </div>
                      </div>
                      <span className="pill pill-orange">Follow up</span>
                    </button>
                  ))
                )}
              </div>
            </section>
          </div>

          {/* Right column: Deadlines & Upcoming + Quiet Digest */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            <section>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 10 }}>
                <Calendar size={15} style={{ color: 'var(--icon-emphasis)' }} />
                <h2 style={{ font: 'var(--Title1-Emphasized)', margin: 0 }}>Deadlines & upcoming</h2>
              </div>
              <div className="setting-list" style={{ padding: 6 }}>
                {!briefing || briefing.upcomingDates.length === 0 ? (
                  <div style={{ padding: '18px 14px', color: 'var(--text-tertiary)', font: 'var(--Body2)' }}>
                    No dates or bills extracted yet.
                  </div>
                ) : (
                  briefing.upcomingDates.map((d, idx) => (
                    <button
                      key={`${d.threadId}-${idx}`}
                      onClick={() => onOpenThread(d.threadId)}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        background: 'transparent',
                        border: 'none',
                        borderRadius: 'var(--radius-12)',
                        padding: '10px 12px',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'flex-start',
                        gap: 5,
                      }}
                      onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--fill-hover)')}
                      onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%', flexWrap: 'wrap' }}>
                        <span style={{ font: 'var(--Body2)', color: 'var(--text-primary)', fontWeight: 500 }}>
                          {d.label}
                        </span>
                        <span
                          className={`pill ${
                            d.type === 'deadline'
                              ? 'pill-orange'
                              : d.type === 'travel'
                                ? 'pill-teal'
                                : d.type === 'bill'
                                  ? 'pill-purple'
                                  : 'pill-blue'
                          }`}
                          style={{ flexShrink: 0 }}
                        >
                          {d.date}
                        </span>
                      </div>
                      <div
                        style={{
                          font: 'var(--Label-regular)',
                          color: 'var(--text-tertiary)',
                          width: '100%',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {d.subject}
                      </div>
                    </button>
                  ))
                )}
              </div>
            </section>

            {/* Quiet Digest */}
            <section>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Newspaper size={15} style={{ color: 'var(--icon-secondary)' }} />
                  <h2 style={{ font: 'var(--Title1-Emphasized)', margin: 0 }}>Quiet digest</h2>
                </div>
                {briefing && briefing.digestThreadIds.length > 0 && (
                  <button
                    className="btn btn-secondary btn-xs"
                    onClick={() => onArchiveDigests(briefing.digestThreadIds)}
                    disabled={archivingDigests}
                  >
                    {archivingDigests ? <RefreshCw size={12} className="spin" /> : <Archive size={12} />}
                    <span>{archivingDigests ? 'Archiving…' : `Archive all (${briefing.digestThreadIds.length})`}</span>
                  </button>
                )}
              </div>
              <div className="setting-list" style={{ padding: 6 }}>
                {!briefing || briefing.digestSummary.length === 0 ? (
                  <div style={{ padding: '18px 14px', color: 'var(--text-tertiary)', font: 'var(--Body2)' }}>
                    All newsletters, receipts, and promos are cleared.
                  </div>
                ) : (
                  briefing.digestSummary.map((d) => (
                    <button
                      key={d.threadId}
                      onClick={() => onOpenThread(d.threadId)}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        background: 'transparent',
                        border: 'none',
                        borderRadius: 'var(--radius-12)',
                        padding: '9px 12px',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 2,
                      }}
                      onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--fill-hover)')}
                      onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                    >
                      <span style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-primary)' }}>{d.source}</span>
                      <span style={{ font: 'var(--Label-regular)', color: 'var(--text-secondary)' }}>{renderInlineMarkdown(d.takeaway)}</span>
                    </button>
                  ))
                )}
              </div>
            </section>

            {/* Quick Ask Inbox card */}
            <button
              onClick={onOpenAsk}
              style={{
                background: 'var(--fill-container)',
                border: '1px solid var(--border-default)',
                boxShadow: 'var(--shadow-card)',
                borderRadius: 'var(--radius-12)',
                padding: '13px 15px',
                cursor: 'pointer',
                textAlign: 'left',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                transition: 'border-color 140ms ease, background 140ms ease',
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--fill-hover)')}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'var(--fill-container)')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Search size={15} style={{ color: 'var(--icon-secondary)' }} />
                <div>
                  <div style={{ font: 'var(--Title2-regular)', color: 'var(--text-primary)' }}>Ask your inbox</div>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                    “Which emails still need a reply from me?”
                  </div>
                </div>
              </div>
              <kbd
                style={{
                  fontFamily: 'var(--font-family-code)',
                  fontSize: 11,
                  color: 'var(--text-tertiary)',
                  padding: '2px 6px',
                  borderRadius: 6,
                  border: '1px solid var(--border-default)',
                }}
              >
                ⌘K
              </kbd>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
