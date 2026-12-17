import React, { useMemo } from 'react';
import { Archive, ArrowDown, ArrowRight, ArrowUpRight, Calendar, Check, Layers, RefreshCw, Search, ShieldAlert, Trash2, X } from 'lucide-react';
import type { BriefingData, CommitmentItem, CommitmentRadarData, OrganizeStatus } from '../types';
import type { OnboardingFocusId } from './FirstSyncOnboarding';
import { CommitmentRadar } from './CommitmentRadar';
import { renderInlineMarkdown } from './MarkdownText';

export interface WelcomeAhaConfig {
  open: boolean;
  totalCount: number;
  priorityCount: number;
  digestCount: number;
  expenseCount: number;
  commitmentCount: number;
  hasImChannel: boolean;
  focus: OnboardingFocusId[];
  onDismiss: () => void;
  onOpenExpenses: () => void;
  onOpenImSetup: () => void;
}

interface Props {
  briefing: BriefingData | null;
  commitments: CommitmentRadarData | null;
  scanningCommitments: boolean;
  loading: boolean;
  syncing: boolean;
  archivingDigests: boolean;
  organizeStatus: OrganizeStatus | null;
  untriagedCount: number;
  welcomeAha?: WelcomeAhaConfig | null;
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
  onDismissDate?: (threadId: string) => void;
  onArchiveThread?: (threadId: string) => void;
  onDemoteThread?: (threadId: string) => void;
  onSpamThread?: (threadId: string) => void;
  onTrashThread?: (threadId: string) => void;
}

const SECTION_HEADING_STYLE: React.CSSProperties = {
  fontSize: 14,
  lineHeight: '20px',
  fontWeight: 600,
  letterSpacing: '-0.012em',
  color: 'var(--text-primary)',
  margin: 0,
};

function stripRoboticBoilerplate(raw: string): string {
  return (raw || '')
    .replace(
      /[，,。;；\s]*(?:无需回复|无需操作|无需处理|仅供参考|no action (?:needed|required)|no reply (?:needed|required))[。.!！\s]*$/i,
      ''
    )
    .trim();
}

function isPastShortDate(label: string): boolean {
  const s = (label || '').trim();
  if (!s) return false;
  const now = new Date();
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) {
    return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])).getTime() < todayMidnight;
  }
  const md = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2})(?:,?\s*(\d{4}))?/i.exec(s);
  if (md) {
    const months: Record<string, number> = {
      jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
      jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
    };
    const mIdx = months[md[1].slice(0, 3).toLowerCase()];
    const day = Number(md[2]);
    let year = md[3] ? Number(md[3]) : now.getFullYear();
    if (!md[3] && mIdx === 0 && now.getMonth() === 11) year += 1;
    return new Date(year, mIdx, day).getTime() < todayMidnight;
  }
  return false;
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
  welcomeAha,
  onSync,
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
  onDismissDate,
  onArchiveThread,
  onDemoteThread,
  onSpamThread,
  onTrashThread,
}) => {
  const isOrganizing = Boolean(organizeStatus?.running);
  const showActions = !(loading && !briefing);

  const dateLine = new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  });

  // Set of thread IDs already surfaced in Follow-ups or Digests so we don't duplicate or pollute dates
  const commitmentThreadIds = useMemo(() => {
    const ids = new Set<string>();
    for (const c of commitments?.madeByMe || []) ids.add(c.threadId);
    for (const c of commitments?.waitingOnThem || []) ids.add(c.threadId);
    return ids;
  }, [commitments]);

  const digestThreadIdSet = useMemo(
    () => new Set(briefing?.digestThreadIds || []),
    [briefing?.digestThreadIds]
  );

  // Priority takes precedence over Awaiting reply so Priority never displays "Priority 5 / Inbox clear"
  // when all 5 priority emails also have ai_needs_reply = 1.
  const attentionItems = useMemo(() => {
    const raw = briefing?.attentionItems || [];
    const deduped = raw.filter((item) => !commitmentThreadIds.has(item.threadId));
    return (deduped.length > 0 ? deduped : raw).slice(0, 6);
  }, [briefing?.attentionItems, commitmentThreadIds]);

  const attentionThreadIdSet = useMemo(
    () => new Set(attentionItems.map((a) => a.threadId)),
    [attentionItems]
  );

  // Awaiting reply surfaces other unanswered threads not already shown in Follow-ups or Priority
  const waitingItems = useMemo(
    () =>
      (briefing?.waitingItems || []).filter(
        (w) => !commitmentThreadIds.has(w.threadId) && !attentionThreadIdSet.has(w.threadId)
      ),
    [briefing?.waitingItems, commitmentThreadIds, attentionThreadIdSet]
  );

  // Curate Upcoming Dates: drop past dates, drop newsletter/digest spam dates, and collapse multiple milestones from the same email
  const curatedDates = useMemo(() => {
    const raw = briefing?.upcomingDates || [];
    const byThread = new Map<
      string,
      { threadId: string; subject: string; milestones: Array<{ label: string; date: string }> }
    >();

    for (const d of raw) {
      if (digestThreadIdSet.has(d.threadId)) continue;
      if (isPastShortDate(d.date)) continue;
      const existing = byThread.get(d.threadId);
      if (existing) {
        if (existing.milestones.length < 3 && !existing.milestones.some((m) => m.label === d.label)) {
          existing.milestones.push({ label: d.label, date: d.date });
        }
      } else {
        byThread.set(d.threadId, {
          threadId: d.threadId,
          subject: d.subject,
          milestones: [{ label: d.label, date: d.date }],
        });
      }
    }
    return Array.from(byThread.values()).slice(0, 4);
  }, [briefing?.upcomingDates, digestThreadIdSet]);

  // Group repetitive newsletters/digests by source (e.g., "CTA SmartBrief ×4") instead of repeating 4 identical blocks
  const groupedDigests = useMemo(() => {
    const raw = briefing?.digestSummary || [];
    const groups = new Map<
      string,
      { source: string; threadId: string; count: number; takeaway: string }
    >();
    for (const d of raw) {
      const key = d.source.trim().toLowerCase();
      const existing = groups.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        let clean = stripRoboticBoilerplate(d.takeaway);
        // Remove redundant leading source name repetition ("CTA SmartBrief 2026..." -> "2026...")
        if (clean.toLowerCase().startsWith(key)) {
          clean = clean.slice(d.source.trim().length).replace(/^[\s:：·—-]+/, '').trim() || clean;
        }
        groups.set(key, {
          source: d.source.trim(),
          threadId: d.threadId,
          count: 1,
          takeaway: clean,
        });
      }
    }
    return Array.from(groups.values());
  }, [briefing?.digestSummary]);

  return (
    <div className="today-shell">
      <div className="today-container">
        {/* Header — Quiet, confident, zero chatbot greeting */}
        <header
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 16,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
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
              Today
            </h1>
            <span style={{ fontSize: 13.5, color: 'var(--text-tertiary)', fontWeight: 450 }}>
              {dateLine}
            </span>
          </div>

          {showActions && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {(isOrganizing || untriagedCount > 0) && (
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => onRunOrganize(false)}
                  disabled={isOrganizing}
                >
                  <Layers size={13} aria-hidden="true" />
                  <span>
                    {isOrganizing
                      ? `Organizing ${organizeStatus?.completed}/${organizeStatus?.total}…`
                      : `Organize (${untriagedCount})`}
                  </span>
                </button>
              )}

              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={onSync}
                disabled={syncing}
              >
                <RefreshCw size={12.5} className={syncing ? 'spin' : ''} aria-hidden="true" />
                <span>{syncing ? 'Syncing…' : 'Sync'}</span>
              </button>
            </div>
          )}
        </header>

        {/* First-Run Aha Result Banner — immediate tangible payoff + 1-click action */}
        {welcomeAha?.open && welcomeAha.totalCount > 0 && (() => {
          const digestIds = briefing?.digestThreadIds || [];
          const actionableDigestCount = digestIds.length || welcomeAha.digestCount;
          const summaryParts: string[] = [];
          if (welcomeAha.priorityCount > 0) summaryParts.push(`${welcomeAha.priorityCount} priority`);
          if (welcomeAha.digestCount > 0) {
            summaryParts.push(`${welcomeAha.digestCount} ${welcomeAha.digestCount === 1 ? 'digest' : 'digests'} folded`);
          }
          if (welcomeAha.expenseCount > 0) {
            summaryParts.push(`${welcomeAha.expenseCount} ${welcomeAha.expenseCount === 1 ? 'invoice' : 'invoices'} detected`);
          }
          if (welcomeAha.commitmentCount > 0) {
            summaryParts.push(
              `${welcomeAha.commitmentCount} ${welcomeAha.commitmentCount === 1 ? 'follow-up' : 'follow-ups'} tracked`
            );
          }

          const preferExpensesFirst =
            welcomeAha.focus.includes('expenses') &&
            !welcomeAha.focus.includes('noise') &&
            welcomeAha.expenseCount > 0;

          return (
            <section
              aria-label="Initial inbox summary"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 14,
                flexWrap: 'wrap',
                padding: '12px 15px',
                borderRadius: 'var(--radius-10)',
                background: 'var(--fill-bg)',
                border: '1px solid var(--border-default)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: '1 1 260px' }}>
                <span
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 99,
                    background: 'var(--green-10)',
                    color: 'var(--state-success)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <Check size={12.5} strokeWidth={2.5} />
                </span>
                <div style={{ fontSize: 13, lineHeight: '18.5px', color: 'var(--text-primary)' }}>
                  <strong style={{ fontWeight: 600 }} className="tabular-nums">
                    Sorted {welcomeAha.totalCount} conversations locally
                  </strong>
                  {summaryParts.length > 0 && (
                    <span style={{ color: 'var(--text-secondary)' }} className="tabular-nums">
                      {' — '}
                      {summaryParts.join(', ')}.
                    </span>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
                {preferExpensesFirst ? (
                  <button
                    type="button"
                    className="btn btn-solid btn-xs"
                    style={{ height: 28, padding: '0 11px' }}
                    onClick={() => {
                      welcomeAha.onDismiss();
                      welcomeAha.onOpenExpenses();
                    }}
                  >
                    <span>Review {welcomeAha.expenseCount} invoices</span>
                    <ArrowRight size={12} />
                  </button>
                ) : digestIds.length > 0 ? (
                  <button
                    type="button"
                    className="btn btn-solid btn-xs"
                    style={{ height: 28, padding: '0 11px' }}
                    disabled={archivingDigests}
                    onClick={() => {
                      onArchiveDigests(digestIds);
                      welcomeAha.onDismiss();
                    }}
                  >
                    <Archive size={12} />
                    <span>Archive {actionableDigestCount} digests</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-solid btn-xs"
                    style={{ height: 28, padding: '0 11px' }}
                    onClick={() => {
                      welcomeAha.onDismiss();
                      onOpenAsk();
                    }}
                  >
                    <span>Try ⌘K local agent</span>
                    <ArrowRight size={12} />
                  </button>
                )}

                {welcomeAha.focus.includes('im') && !welcomeAha.hasImChannel ? (
                  <button
                    type="button"
                    className="btn btn-outline btn-xs"
                    style={{ height: 28, padding: '0 10px' }}
                    onClick={() => {
                      welcomeAha.onDismiss();
                      welcomeAha.onOpenImSetup();
                    }}
                  >
                    <span>Connect Slack / Feishu</span>
                  </button>
                ) : !preferExpensesFirst && welcomeAha.expenseCount > 0 ? (
                  <button
                    type="button"
                    className="btn btn-outline btn-xs"
                    style={{ height: 28, padding: '0 10px' }}
                    onClick={() => {
                      welcomeAha.onDismiss();
                      welcomeAha.onOpenExpenses();
                    }}
                  >
                    <span>{welcomeAha.expenseCount} invoices</span>
                  </button>
                ) : digestIds.length > 0 ? (
                  <button
                    type="button"
                    className="btn btn-outline btn-xs"
                    style={{ height: 28, padding: '0 10px' }}
                    onClick={onOpenAsk}
                  >
                    <span>Try ⌘K Agent</span>
                  </button>
                ) : null}

                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 26, height: 26 }}
                  onClick={welcomeAha.onDismiss}
                  title="Dismiss"
                  aria-label="Dismiss welcome summary"
                >
                  <X size={13.5} />
                </button>
              </div>
            </section>
          );
        })()}

        {/* Compact Upcoming Strip — only shown when real upcoming meetings/milestones exist */}
        {curatedDates.length > 0 && (
          <section
            aria-label="Upcoming schedule"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              padding: '10px 14px',
              borderRadius: 'var(--radius-10)',
              background: 'var(--fill-bg)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            {curatedDates.map((item) => (
              <div
                key={item.threadId}
                role="button"
                tabIndex={0}
                className="today-date-row"
                onClick={() => onOpenThread(item.threadId)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onOpenThread(item.threadId);
                  }
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  textAlign: 'left',
                  width: 'calc(100% + 12px)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    minWidth: 0,
                    overflow: 'hidden',
                  }}
                >
                  <Calendar size={12.5} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} aria-hidden="true" />
                  <span
                    style={{
                      fontSize: 13,
                      fontWeight: 560,
                      color: 'var(--text-primary)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {item.milestones.map((m) => m.label).join(' · ')}
                  </span>
                  <span
                    style={{
                      fontSize: 12.5,
                      color: 'var(--text-tertiary)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {item.subject}
                  </span>
                </div>
                <div
                  style={{
                    position: 'relative',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'flex-end',
                    flexShrink: 0,
                    minHeight: 22,
                  }}
                >
                  <span
                    className={`tabular-nums${onDismissDate ? ' today-row-hover-hide' : ''}`}
                    style={{
                      fontSize: 12,
                      fontWeight: 540,
                      color: 'var(--text-secondary)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {item.milestones[0].date}
                  </span>
                  {onDismissDate && (
                    <button
                      type="button"
                      className="icon-btn today-row-hover-reveal"
                      style={{
                        position: 'absolute',
                        right: 0,
                        top: '50%',
                        transform: 'translateY(-50%)',
                        width: 22,
                        height: 22,
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDismissDate(item.threadId);
                      }}
                      title="Dismiss from Today"
                      aria-label={`Dismiss "${item.subject}" from Today`}
                    >
                      <X size={12.5} />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </section>
        )}

        {/* Follow-ups (auto-hides cleanly when empty) */}
        <CommitmentRadar
          data={commitments}
          scanning={scanningCommitments}
          onScan={onScanCommitments}
          onOpenThread={onOpenThread}
          onMarkDone={onMarkCommitmentDone}
          onDismiss={onDismissCommitment}
          onNudge={onNudgeCommitment}
        />

        {/* Primary Focus Mail Stream — Swiss left-aligned Sender column */}
        <section aria-label="Priority mail" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              paddingBottom: 8,
              borderBottom: '1px solid var(--border-subtle)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
              <h2 style={SECTION_HEADING_STYLE}>Priority</h2>
              {briefing && briefing.counts.priority > 0 && (
                <span className="tabular-nums" style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
                  {briefing.counts.priority}
                </span>
              )}
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              style={{ color: 'var(--text-tertiary)', height: 24 }}
              onClick={() => (onJumpSplit ? onJumpSplit('priority') : onOpenInbox())}
            >
              <span>All inbox</span>
              <ArrowRight size={12} aria-hidden="true" />
            </button>
          </div>

          {loading && !briefing ? (
            <div style={{ padding: '24px 0', fontSize: 13.5, color: 'var(--text-tertiary)' }}>
              Loading today’s mail…
            </div>
          ) : attentionItems.length === 0 ? (
            <div style={{ padding: '24px 0', fontSize: 13.5, color: 'var(--text-tertiary)' }}>
              {isOrganizing ? 'Organizing your inbox…' : 'Inbox clear — nothing urgent requires a reply.'}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {attentionItems.map((item, idx) => {
                const cleanSummary = stripRoboticBoilerplate(item.summary);
                const hasQuickActions = Boolean(onArchiveThread || onDemoteThread || onSpamThread || onTrashThread);
                return (
                  <div
                    key={item.threadId}
                    role="button"
                    tabIndex={0}
                    className="today-row"
                    onClick={() => onOpenThread(item.threadId)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onOpenThread(item.threadId);
                      }
                    }}
                    style={{
                      borderTop: idx > 0 ? '1px solid var(--border-subtle)' : 'none',
                      padding: '11px 10px',
                      position: 'relative',
                    }}
                  >
                    <div className="today-mail-row-grid" style={{ alignItems: 'center' }}>
                      <span
                        className="today-mail-sender-col"
                        style={{
                          fontSize: 13,
                          fontWeight: 560,
                          color: 'var(--text-primary)',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {item.sender}
                      </span>

                      <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span
                          style={{
                            fontSize: 13.5,
                            lineHeight: '19px',
                            fontWeight: 580,
                            color: 'var(--text-primary)',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {item.subject}
                        </span>
                        {cleanSummary && (
                          <span
                            style={{
                              fontSize: 12.5,
                              lineHeight: '18px',
                              color: 'var(--text-secondary)',
                              display: '-webkit-box',
                              WebkitLineClamp: 1,
                              WebkitBoxOrient: 'vertical',
                              overflow: 'hidden',
                            }}
                          >
                            {renderInlineMarkdown(cleanSummary)}
                          </span>
                        )}
                      </div>

                      <div
                        style={{
                          position: 'relative',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'flex-end',
                          flexShrink: 0,
                          minHeight: 24,
                        }}
                      >
                        {item.hasDraft && (
                          <span
                            className={hasQuickActions ? 'today-row-hover-hide' : undefined}
                            style={{ fontSize: 11.5, fontWeight: 540, color: 'var(--state-success)' }}
                          >
                            Draft
                          </span>
                        )}
                        {hasQuickActions && (
                          <div
                            className="today-row-hover-reveal"
                            style={{
                              position: 'absolute',
                              right: 0,
                              top: '50%',
                              transform: 'translateY(-50%)',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 2,
                              paddingLeft: 20,
                              background: 'linear-gradient(90deg, transparent 0%, var(--fill-hover) 20%)',
                            }}
                          >
                            {onArchiveThread && (
                              <button
                                type="button"
                                className="icon-btn"
                                style={{ width: 24, height: 24 }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onArchiveThread(item.threadId);
                                }}
                                title="Archive (Done)"
                                aria-label="Archive"
                              >
                                <Archive size={13} />
                              </button>
                            )}
                            {onDemoteThread && (
                              <button
                                type="button"
                                className="icon-btn"
                                style={{ width: 24, height: 24 }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDemoteThread(item.threadId);
                                }}
                                title="Not priority (move to FYI)"
                                aria-label="Move to FYI"
                              >
                                <ArrowDown size={13} />
                              </button>
                            )}
                            {onSpamThread && (
                              <button
                                type="button"
                                className="icon-btn"
                                style={{ width: 24, height: 24 }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSpamThread(item.threadId);
                                }}
                                title="Report spam"
                                aria-label="Report spam"
                              >
                                <ShieldAlert size={13} />
                              </button>
                            )}
                            {onTrashThread && (
                              <button
                                type="button"
                                className="icon-btn"
                                style={{ width: 24, height: 24 }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onTrashThread(item.threadId);
                                }}
                                title="Move to Trash"
                                aria-label="Move to Trash"
                              >
                                <Trash2 size={13} />
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Awaiting Reply (only shown if non-empty after deduplicating with Follow-ups) */}
        {waitingItems.length > 0 && (
          <section aria-label="Awaiting reply" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                gap: 8,
                paddingBottom: 8,
                borderBottom: '1px solid var(--border-subtle)',
              }}
            >
              <h2 style={SECTION_HEADING_STYLE}>Awaiting reply</h2>
              <span className="tabular-nums" style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
                {waitingItems.length}
              </span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {waitingItems.slice(0, 4).map((w, idx) => (
                <div
                  key={w.threadId}
                  role="button"
                  tabIndex={0}
                  className="today-row"
                  onClick={() => onOpenThread(w.threadId)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpenThread(w.threadId);
                    }
                  }}
                  style={{
                    borderTop: idx > 0 ? '1px solid var(--border-subtle)' : 'none',
                    padding: '9px 10px',
                    position: 'relative',
                  }}
                >
                  <div className="today-mail-row-grid" style={{ alignItems: 'center' }}>
                    <span
                      className="today-mail-sender-col"
                      style={{
                        fontSize: 13,
                        fontWeight: 560,
                        color: 'var(--text-primary)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {w.recipient}
                    </span>
                    <span
                      style={{
                        fontSize: 13,
                        color: 'var(--text-primary)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {w.subject}
                    </span>
                    <div
                      style={{
                        position: 'relative',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'flex-end',
                        minHeight: 22,
                      }}
                    >
                      <span
                        className={`tabular-nums${onArchiveThread || onDemoteThread ? ' today-row-hover-hide' : ''}`}
                        style={{ fontSize: 12, color: 'var(--text-tertiary)' }}
                      >
                        {w.waitingDays}d
                      </span>
                      {(onArchiveThread || onDemoteThread) && (
                        <div
                          className="today-row-hover-reveal"
                          style={{
                            position: 'absolute',
                            right: 0,
                            top: '50%',
                            transform: 'translateY(-50%)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 2,
                            paddingLeft: 16,
                            background: 'linear-gradient(90deg, transparent 0%, var(--fill-hover) 20%)',
                          }}
                        >
                          {onArchiveThread && (
                            <button
                              type="button"
                              className="icon-btn"
                              style={{ width: 22, height: 22 }}
                              onClick={(e) => {
                                e.stopPropagation();
                                onArchiveThread(w.threadId);
                              }}
                              title="Archive"
                              aria-label="Archive"
                            >
                              <Archive size={12.5} />
                            </button>
                          )}
                          {onDemoteThread && (
                            <button
                              type="button"
                              className="icon-btn"
                              style={{ width: 22, height: 22 }}
                              onClick={(e) => {
                                e.stopPropagation();
                                onDemoteThread(w.threadId);
                              }}
                              title="Dismiss from Awaiting reply"
                              aria-label="Dismiss from Awaiting reply"
                            >
                              <X size={12.5} />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Digests & Low-Priority — Grouped by Sender to eliminate repetitive newsletter blocks */}
        {groupedDigests.length > 0 && (
          <section aria-label="Low-priority and digests" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                paddingBottom: 8,
                borderBottom: '1px solid var(--border-subtle)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <h2 style={SECTION_HEADING_STYLE}>Low-priority &amp; digests</h2>
                {briefing && briefing.digestThreadIds.length > 0 && (
                  <span className="tabular-nums" style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
                    {briefing.digestThreadIds.length}
                  </span>
                )}
              </div>

              {briefing && briefing.digestThreadIds.length > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  style={{ color: 'var(--text-secondary)', height: 24 }}
                  onClick={() => onArchiveDigests(briefing.digestThreadIds)}
                  disabled={archivingDigests}
                >
                  <Archive size={11.5} aria-hidden="true" />
                  <span>
                    {archivingDigests ? 'Archiving…' : `Archive all ${briefing.digestThreadIds.length}`}
                  </span>
                </button>
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {groupedDigests.map((d, idx) => (
                <button
                  key={`${d.source}-${d.threadId}`}
                  type="button"
                  className="today-row"
                  onClick={() =>
                    d.count > 1 && onJumpSplit ? onJumpSplit('digest') : onOpenThread(d.threadId)
                  }
                  style={{
                    borderTop: idx > 0 ? '1px solid var(--border-subtle)' : 'none',
                    padding: '9px 10px',
                  }}
                >
                  <div className="today-mail-row-grid">
                    <span
                      className="today-mail-sender-col"
                      style={{
                        fontSize: 13,
                        fontWeight: 530,
                        color: 'var(--text-secondary)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{d.source}</span>
                      {d.count > 1 && (
                        <span
                          className="tabular-nums"
                          style={{
                            fontSize: 11,
                            color: 'var(--text-tertiary)',
                            background: 'var(--fill-bg)',
                            border: '1px solid var(--border-subtle)',
                            borderRadius: 5,
                            padding: '0 5px',
                            lineHeight: '16px',
                            flexShrink: 0,
                          }}
                        >
                          {d.count}
                        </span>
                      )}
                    </span>

                    <span
                      style={{
                        fontSize: 12.5,
                        color: 'var(--text-tertiary)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {renderInlineMarkdown(d.takeaway)}
                    </span>

                    <ArrowUpRight
                      size={12.5}
                      className="today-row-hover-reveal"
                      style={{ color: 'var(--text-tertiary)' }}
                      aria-hidden="true"
                    />
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
