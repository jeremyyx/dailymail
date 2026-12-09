import React, { useEffect, useState } from 'react';
import {
  Archive,
  Calendar,
  Check,
  Clock,
  Copy,
  FileEdit,
  Layers,
  Mail,
  MailOpen,
  Paperclip,
  RefreshCw,
  Search,
  ShieldAlert,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { InboxSplit, MailMessage, MailThread, OrganizeStatus, ThreadCounts, ThreadLabel } from '../types';
import { stripMarkdown } from './MarkdownText';
import { ThreadDetail } from './ThreadDetail';

interface Props {
  mode: 'inbox' | 'drafts' | 'snoozed';
  split: InboxSplit;
  onSelectSplit: (split: InboxSplit) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  filterHasAttachment: boolean;
  onToggleHasAttachment: () => void;
  filterUnreadOnly: boolean;
  onToggleUnreadOnly: () => void;
  threads: MailThread[];
  threadsReady: boolean;
  loadingThreads: boolean;
  archivingBulk: boolean;
  counts: ThreadCounts;
  selectedThreadId: string | null;
  selectedThread: MailThread | null;
  selectedMessages: MailMessage[];
  loadingDetail: boolean;
  accountEmail: string;
  internalDomains: string[];
  undoSendSeconds: number;
  labels: ThreadLabel[];
  activeLabelId: string | null;
  onClearLabel: () => void;
  onToggleThreadLabel: (threadId: string, labelId: string, attach: boolean) => Promise<void>;
  onCreateLabel: (name: string, color: string) => Promise<void>;
  syncing: boolean;
  organizeStatus: OrganizeStatus | null;
  onSync: () => void;
  onSelectThread: (id: string) => void;
  onUpdateThread: (t: MailThread) => void;
  onMessagesUpdated: (msgs: MailMessage[]) => void;
  onQueuedSend: (scheduledId: string, recipientLabel: string, isScheduledLater: boolean) => void;
  onArchive: (id: string) => void;
  onTrash: (id: string) => void;
  onSpam: (id: string) => void;
  onSnooze: (id: string, snoozedUntil: string | null) => void;
  onBulkArchive: (ids: string[]) => void;
  onBulkAction: (
    ids: string[],
    action: 'archive' | 'trash' | 'restore' | 'spam' | 'markRead' | 'markUnread' | 'moveCategory',
    category?: string
  ) => void;
  onRunOrganize: (forceAll?: boolean) => void;
  onToast: (msg: string, actionLabel?: string, onAction?: () => void) => void;
}

function formatShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    const now = new Date();
    const diffMs = now.getTime() - d.getTime();
    if (diffMs < 24 * 3600 * 1000 && d.getDate() === now.getDate()) {
      return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    }
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

export const InboxView: React.FC<Props> = ({
  mode,
  split,
  onSelectSplit,
  searchQuery,
  onSearchChange,
  filterHasAttachment,
  onToggleHasAttachment,
  filterUnreadOnly,
  onToggleUnreadOnly,
  threads,
  threadsReady,
  loadingThreads,
  archivingBulk,
  counts,
  selectedThreadId,
  selectedThread,
  selectedMessages,
  loadingDetail,
  accountEmail,
  internalDomains,
  undoSendSeconds,
  labels,
  activeLabelId,
  onClearLabel,
  onToggleThreadLabel,
  onCreateLabel,
  syncing,
  organizeStatus,
  onSync,
  onSelectThread,
  onUpdateThread,
  onMessagesUpdated,
  onQueuedSend,
  onArchive,
  onTrash,
  onSpam,
  onSnooze,
  onBulkArchive,
  onBulkAction,
  onRunOrganize,
  onToast,
}) => {
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [copiedOtpId, setCopiedOtpId] = useState<string | null>(null);

  const activeLabelObj = activeLabelId ? labels.find((l) => l.id === activeLabelId) || null : null;

  const handleCopyOtp = (threadId: string, code: string, e: React.MouseEvent) => {
    e.stopPropagation();
    void navigator.clipboard?.writeText(code).catch(() => {});
    setCopiedOtpId(threadId);
    onToast(`Copied verification code ${code}`);
    setTimeout(() => setCopiedOtpId((curr) => (curr === threadId ? null : curr)), 2200);
  };

  useEffect(() => {
    setCheckedIds(new Set());
  }, [mode, split]);

  const toggleChecked = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const runSelectedAction = (
    action: 'archive' | 'trash' | 'restore' | 'spam' | 'markRead' | 'markUnread' | 'moveCategory',
    category?: string
  ) => {
    const ids = Array.from(checkedIds);
    if (ids.length === 0) return;
    onBulkAction(ids, action, category);
    setCheckedIds(new Set());
  };

  const primarySplits: Array<{ id: InboxSplit; label: string; count?: number }> = [
    { id: 'all', label: 'All', count: counts.all },
    { id: 'priority', label: 'Priority', count: counts.priority },
    { id: 'waiting', label: 'Waiting', count: counts.waiting },
    { id: 'fyi', label: 'FYI', count: counts.fyi },
    { id: 'digest', label: 'Digests', count: counts.digest },
  ];

  const secondarySplits: Array<{ id: InboxSplit; label: string }> = [
    { id: 'starred', label: 'Starred' },
    { id: 'sent', label: 'Sent' },
    { id: 'archived', label: 'Archived' },
    { id: 'trash', label: 'Trash' },
    { id: 'spam', label: 'Spam' },
  ];

  const categoryBadgeMap: Record<string, { label: string; cls: string }> = {
    priority: { label: 'Priority', cls: 'pill-blue' },
    waiting: { label: 'Waiting', cls: 'pill-orange' },
    fyi: { label: 'FYI', cls: 'pill-teal' },
    digest: { label: 'Digest', cls: 'pill-neutral' },
  };

  const isOrganizing = Boolean(organizeStatus?.running);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      {/* Top Toolbar */}
      <div
        className="chrome-bar"
        style={{
          minHeight: 48,
          padding: '8px 14px',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        {mode === 'drafts' ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1 style={{ font: 'var(--Title1-Emphasized)', margin: 0 }}>AI-ready drafts</h1>
            <span className="pill pill-green">{threads.length} ready to review</span>
          </div>
        ) : mode === 'snoozed' ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1 style={{ font: 'var(--Title1-Emphasized)', margin: 0 }}>Snoozed</h1>
            <span className="pill pill-purple">{threads.length} scheduled to return</span>
          </div>
        ) : activeLabelObj ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Tag size={15} style={{ color: activeLabelObj.color }} />
            <h1 style={{ font: 'var(--Title1-Emphasized)', margin: 0 }}>{activeLabelObj.name}</h1>
            <span className="pill pill-neutral">{threads.length}</span>
            <button type="button" className="btn btn-ghost btn-xs" onClick={onClearLabel}>
              Back to Inbox
            </button>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div className="segment-control">
              {primarySplits.map((s) => (
                <button
                  key={s.id}
                  className={`segment-item ${split === s.id ? 'selected' : ''}`}
                  onClick={() => onSelectSplit(s.id)}
                >
                  <span>{s.label}</span>
                  {s.count !== undefined && s.count > 0 && (
                    <span style={{ color: 'var(--text-tertiary)', fontWeight: 500 }}>{s.count}</span>
                  )}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
              {secondarySplits.map((s) => (
                <button
                  key={s.id}
                  className="btn btn-ghost btn-xs"
                  onClick={() => onSelectSplit(s.id)}
                  style={{
                    color: split === s.id ? 'var(--text-primary)' : 'var(--text-tertiary)',
                    background: split === s.id ? 'var(--fill-hover)' : 'transparent',
                    fontWeight: split === s.id ? 600 : 500,
                  }}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {/* Search Input (supports from:, has:attachment, is:unread) */}
          <div style={{ position: 'relative', width: 210 }}>
            <Search
              size={14}
              style={{
                position: 'absolute',
                left: 10,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--icon-secondary)',
                pointerEvents: 'none',
              }}
            />
            <input
              className="input input-search"
              placeholder="Search mail or from:…"
              title="Tip: supports from:, has:attachment, is:unread, is:starred"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
            />
            {searchQuery && (
              <button
                onClick={() => onSearchChange('')}
                aria-label="Clear search"
                style={{
                  position: 'absolute',
                  right: 6,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--icon-secondary)',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  padding: 2,
                }}
              >
                <X size={13} />
              </button>
            )}
          </div>

          <button
            type="button"
            className={`chip-btn ${filterHasAttachment ? 'emphasis' : ''}`}
            onClick={onToggleHasAttachment}
            title="Filter emails with attachments"
          >
            <Paperclip size={11} />
          </button>

          <button
            type="button"
            className={`chip-btn ${filterUnreadOnly ? 'emphasis' : ''}`}
            onClick={onToggleUnreadOnly}
            title="Filter unread emails only"
          >
            Unread
          </button>

          {mode === 'inbox' && (split === 'digest' || split === 'fyi') && threads.length > 0 && (
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => onBulkArchive(threads.map((t) => t.id))}
              disabled={archivingBulk}
            >
              {archivingBulk ? <RefreshCw size={13} className="spin" /> : <Archive size={13} />}
              <span>{archivingBulk ? 'Archiving…' : `Archive all (${threads.length})`}</span>
            </button>
          )}

          <button className="btn btn-outline btn-sm" onClick={onSync} disabled={syncing} title="Fetch new emails">
            <RefreshCw size={13} className={syncing ? 'spin' : ''} />
            <span>{syncing ? 'Syncing…' : 'Sync'}</span>
          </button>

          {counts.untriaged > 0 && (
            <button
              className="btn btn-outline btn-sm"
              onClick={() => onRunOrganize(false)}
              disabled={isOrganizing}
            >
              <Layers size={13} style={{ color: 'var(--icon-primary)' }} />
              <span>{isOrganizing ? 'Organizing…' : `Organize (${counts.untriaged})`}</span>
            </button>
          )}
        </div>
      </div>

      {/* Multi-Select Batch Action Bar */}
      {checkedIds.size > 0 && (
        <div
          style={{
            padding: '8px 16px',
            background: 'var(--fill-bg)',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="pill pill-blue">{checkedIds.size} selected</span>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => setCheckedIds(new Set(threads.map((t) => t.id)))}
            >
              Select all ({threads.length})
            </button>
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setCheckedIds(new Set())}>
              Clear
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {split === 'trash' || split === 'spam' ? (
              <button className="btn btn-solid btn-xs" onClick={() => runSelectedAction('restore')}>
                Restore to inbox
              </button>
            ) : (
              <>
                <button className="btn btn-secondary btn-xs" onClick={() => runSelectedAction('archive')}>
                  <Archive size={12} /> Archive
                </button>
                <button className="btn btn-secondary btn-xs" onClick={() => runSelectedAction('markRead')}>
                  <MailOpen size={12} /> Read
                </button>
                <button className="btn btn-secondary btn-xs" onClick={() => runSelectedAction('markUnread')}>
                  <Mail size={12} /> Unread
                </button>
                <button className="btn btn-secondary btn-xs" onClick={() => runSelectedAction('spam')}>
                  <ShieldAlert size={12} /> Spam
                </button>
                <button className="btn btn-destructive-light btn-xs" onClick={() => runSelectedAction('trash')}>
                  <Trash2 size={12} /> Trash
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Master-Detail Split */}
      <div className="split-pane">
        {/* Thread list column */}
        <div className={`thread-list-col ${checkedIds.size > 0 ? 'thread-list-selecting' : ''}`}>
          <div style={{ flex: 1, overflowY: 'auto', padding: '6px 0' }}>
            {loadingThreads && (!threadsReady || threads.length === 0) ? (
              <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
                {[0, 1, 2, 3, 4].map((i) => (
                  <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingBottom: 12, borderBottom: '1px solid var(--border-subtle)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <div className="tiiny-skeleton" style={{ height: 13, width: '42%' }} />
                      <div className="tiiny-skeleton" style={{ height: 11, width: '18%' }} />
                    </div>
                    <div className="tiiny-skeleton" style={{ height: 13, width: '78%' }} />
                    <div className="tiiny-skeleton" style={{ height: 11, width: '92%' }} />
                  </div>
                ))}
              </div>
            ) : !threadsReady ? null : threads.length === 0 ? (
              <div
                style={{
                  padding: '52px 24px',
                  textAlign: 'center',
                  color: 'var(--text-tertiary)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                {!searchQuery && !filterHasAttachment && !filterUnreadOnly && mode === 'inbox' && (
                  <div
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 99,
                      background: 'var(--green-10)',
                      color: 'var(--state-success)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Check size={18} strokeWidth={2.5} />
                  </div>
                )}
                <div style={{ font: 'var(--Title2-Emphasized)', color: 'var(--text-primary)' }}>
                  {searchQuery || filterHasAttachment || filterUnreadOnly
                    ? 'No matching emails'
                    : mode === 'drafts'
                      ? 'No drafts waiting'
                      : mode === 'snoozed'
                        ? 'No snoozed emails'
                        : split === 'all'
                          ? 'Inbox Zero'
                          : `All clear in ${split === 'fyi' ? 'FYI' : split.charAt(0).toUpperCase() + split.slice(1)}`}
                </div>
                <div style={{ font: 'var(--Label-regular)', maxWidth: 260, lineHeight: '18px' }}>
                  {searchQuery
                    ? 'Try a different keyword or press ⌘K to search & ask AI.'
                    : 'Nothing left to triage here. Enjoy the quiet.'}
                </div>
                {!searchQuery && !filterHasAttachment && !filterUnreadOnly && mode === 'inbox' && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 6, marginTop: 4 }}>
                    {(
                      [
                        { id: 'priority' as InboxSplit, label: 'Priority', count: counts.priority },
                        { id: 'waiting' as InboxSplit, label: 'Waiting', count: counts.waiting },
                        { id: 'fyi' as InboxSplit, label: 'FYI', count: counts.fyi },
                        { id: 'digest' as InboxSplit, label: 'Digests', count: counts.digest },
                        { id: 'all' as InboxSplit, label: 'All', count: counts.all },
                      ] as const
                    )
                      .filter((s) => s.id !== split && s.count > 0)
                      .slice(0, 3)
                      .map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          className="chip-btn"
                          style={{ height: 26, fontSize: 11.5 }}
                          onClick={() => onSelectSplit(s.id)}
                        >
                          <span>
                            Jump to {s.label} ({s.count})
                          </span>
                        </button>
                      ))}
                  </div>
                )}
              </div>
            ) : (
              threads.map((t) => {
                const isSelected = t.id === selectedThreadId;
                const isChecked = checkedIds.has(t.id);
                const primarySender =
                  t.participants.find((p) => p.email.toLowerCase() !== accountEmail.toLowerCase()) ||
                  t.participants[0];
                const senderLabel = primarySender?.name || primarySender?.email || 'Unknown';
                const hasPills = Boolean(
                  (mode === 'inbox' && split === 'all') ||
                    !t.aiTriaged ||
                    t.otpCode ||
                    t.labels.length > 0 ||
                    t.aiDraft ||
                    (t.aiSuggestedEvent && !t.aiSuggestedEvent.createdEventId) ||
                    t.aiUrgency === 'high' ||
                    t.aiDates.length > 0 ||
                    t.snoozedUntil
                );
                return (
                  <div
                    key={t.id}
                    className={`thread-row ${isSelected ? 'selected' : ''} ${isChecked ? 'checked' : ''}`}
                    onClick={() => onSelectThread(t.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectThread(t.id);
                      }
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                        {/* Clean left gutter: unread dot at rest, checkbox revealed on hover or multi-select */}
                        <div
                          style={{
                            position: 'relative',
                            width: 15,
                            height: 15,
                            flexShrink: 0,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          {t.isUnread && !isChecked && (
                            <span
                              style={{
                                width: 6.5,
                                height: 6.5,
                                borderRadius: 99,
                                background: 'var(--state-info)',
                              }}
                            />
                          )}
                          <button
                            type="button"
                            className="thread-checkbox"
                            onClick={(e) => toggleChecked(t.id, e)}
                            aria-label="Select conversation"
                            style={{
                              position: 'absolute',
                              inset: 0,
                              width: 15,
                              height: 15,
                              borderRadius: 'var(--radius-4)',
                              border: isChecked ? 'none' : '1px solid var(--border-default)',
                              background: isChecked ? 'var(--fill-control-selected)' : 'var(--fill-control-surface)',
                              color: 'var(--icon-primary-inverse)',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: 'pointer',
                              padding: 0,
                            }}
                          >
                            {isChecked && <Check size={10} strokeWidth={2.6} />}
                          </button>
                        </div>
                        <span
                          style={{
                            fontSize: 13,
                            lineHeight: '18px',
                            letterSpacing: '-0.01em',
                            fontWeight: t.isUnread ? 620 : 500,
                            color: 'var(--text-primary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {senderLabel}
                        </span>
                        {t.messageCount > 1 && (
                          <span
                            className="tabular-nums"
                            style={{
                              fontSize: 11,
                              color: 'var(--text-tertiary)',
                              background: 'var(--fill-hover)',
                              padding: '0 4.5px',
                              borderRadius: 4,
                              lineHeight: '16px',
                            }}
                          >
                            {t.messageCount}
                          </span>
                        )}
                      </div>
                      <div style={{ position: 'relative', display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                        <div className="thread-row-time" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                          {t.hasCalendarInvite && <Calendar size={11.5} style={{ color: 'var(--state-info)' }} />}
                          {t.hasAttachments && <Paperclip size={11.5} style={{ color: 'var(--icon-secondary)' }} />}
                          {t.isStarred && <Star size={11.5} fill="var(--state-warning)" color="var(--state-warning)" />}
                          <span
                            className="tabular-nums"
                            style={{ font: 'var(--Label-regular)', fontSize: 11.5, color: 'var(--text-tertiary)' }}
                          >
                            {formatShortTime(t.lastMessageAt)}
                          </span>
                        </div>
                        {/* Hover-reveal instant triage actions */}
                        <div
                          className="thread-quick-actions"
                          style={{
                            position: 'absolute',
                            right: 0,
                            top: '50%',
                            transform: 'translateY(-50%)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 2,
                          }}
                        >
                          <button
                            type="button"
                            className="icon-btn"
                            style={{ width: 24, height: 24 }}
                            onClick={(e) => {
                              e.stopPropagation();
                              onArchive(t.id);
                            }}
                            title={t.isArchived ? 'Move to inbox' : 'Archive (E)'}
                            aria-label="Archive"
                          >
                            <Archive size={13} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            style={{ width: 24, height: 24 }}
                            onClick={(e) => {
                              e.stopPropagation();
                              onTrash(t.id);
                            }}
                            title="Trash (#)"
                            aria-label="Trash"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    </div>

                    <div
                      style={{
                        fontSize: 12.5,
                        lineHeight: '17px',
                        fontWeight: t.isUnread ? 540 : 420,
                        color: t.isUnread ? 'var(--text-primary)' : 'var(--text-secondary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        paddingLeft: 22,
                      }}
                    >
                      {t.subject}
                    </div>

                    <div
                      style={{
                        fontSize: 12,
                        lineHeight: '16.5px',
                        color: 'var(--text-tertiary)',
                        display: '-webkit-box',
                        WebkitLineClamp: hasPills ? 1 : 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                        paddingLeft: 22,
                      }}
                    >
                      {stripMarkdown(t.aiSummary || t.snippet)}
                    </div>

                    {hasPills && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 3, paddingLeft: 22, flexWrap: 'wrap' }}>
                        {t.otpCode && (
                          <button
                            type="button"
                            onClick={(e) => handleCopyOtp(t.id, t.otpCode!, e)}
                            className="chip-btn emphasis"
                            style={{ height: 20, fontSize: 11, padding: '0 8px', gap: 4, fontFamily: 'var(--font-family-code)' }}
                            title="One-click copy 2FA code"
                          >
                            {copiedOtpId === t.id ? <Check size={10} /> : <Copy size={10} />}
                            <span>{copiedOtpId === t.id ? `Copied ${t.otpCode}` : `Copy ${t.otpCode}`}</span>
                          </button>
                        )}
                        {!t.aiTriaged ? (
                          <span className="pill pill-neutral" style={{ height: 18, fontSize: 11 }}>
                            New
                          </span>
                        ) : (
                          mode === 'inbox' &&
                          split === 'all' &&
                          categoryBadgeMap[t.aiCategory] && (
                            <span
                              className={`pill ${categoryBadgeMap[t.aiCategory].cls}`}
                              style={{ height: 18, fontSize: 11 }}
                            >
                              {categoryBadgeMap[t.aiCategory].label}
                            </span>
                          )
                        )}
                        {t.labels.map((lbl) => (
                          <span
                            key={lbl.id}
                            className="pill pill-neutral"
                            style={{ height: 18, fontSize: 11, gap: 4 }}
                          >
                            <span style={{ width: 6, height: 6, borderRadius: 99, background: lbl.color }} />
                            <span>{lbl.name}</span>
                          </span>
                        ))}
                        {t.aiDraft && (
                          <span className="pill pill-green" style={{ height: 18, fontSize: 11 }}>
                            <FileEdit size={10} />
                            Draft ready
                          </span>
                        )}
                        {t.aiSuggestedEvent && !t.aiSuggestedEvent.createdEventId && (
                          <span className="pill pill-blue" style={{ height: 18, fontSize: 11 }}>
                            <Calendar size={10} />
                            Instant event
                          </span>
                        )}
                        {t.snoozedUntil && (
                          <span className="pill pill-purple" style={{ height: 18, fontSize: 11 }}>
                            <Clock size={10} />
                            {formatShortTime(t.snoozedUntil)}
                          </span>
                        )}
                        {t.aiUrgency === 'high' && (
                          <span className="pill pill-orange" style={{ height: 18, fontSize: 11 }}>
                            Urgent
                          </span>
                        )}
                        {t.aiDates[0] && (
                          <span className="pill pill-blue" style={{ height: 18, fontSize: 11 }}>
                            {t.aiDates[0].date}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Thread Reader Column */}
        <ThreadDetail
          thread={selectedThread}
          messages={selectedMessages}
          accountEmail={accountEmail}
          internalDomains={internalDomains}
          undoSendSeconds={undoSendSeconds}
          labels={labels}
          onToggleThreadLabel={onToggleThreadLabel}
          onCreateLabel={onCreateLabel}
          loading={loadingDetail}
          onUpdateThread={onUpdateThread}
          onMessagesUpdated={onMessagesUpdated}
          onQueuedSend={onQueuedSend}
          onArchive={onArchive}
          onTrash={onTrash}
          onSpam={onSpam}
          onSnooze={onSnooze}
          onToast={onToast}
        />
      </div>
    </div>
  );
};
