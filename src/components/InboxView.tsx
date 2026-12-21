import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Calendar,
  Check,
  ChevronDown,
  Clock,
  Copy,
  Layers,
  Mail,
  MailOpen,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type { InboxSplit, MailAccount, MailMessage, MailThread, OrganizeStatus, ThreadCounts, ThreadLabel } from '../types';
import { getAccountColor, getShortAccountLabel } from '../utils/accountIdentity';
import { stripMarkdown } from './MarkdownText';
import { ThreadDetail } from './ThreadDetail';

interface Props {
  mode: 'inbox' | 'sent' | 'drafts' | 'snoozed';
  accounts?: MailAccount[];
  isAllAccounts?: boolean;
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
  focusedThreadId: string | null;
  onFocusThread: (id: string) => void;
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
  onCloseThread: () => void;
  onUpdateThread: (t: MailThread) => void;
  onMessagesUpdated: (msgs: MailMessage[]) => void;
  onQueuedSend: (scheduledId: string, recipientLabel: string, isScheduledLater: boolean) => void;
  onArchive: (id: string) => void;
  onTrash: (id: string) => void;
  onSpam: (id: string) => void;
  onSnooze: (id: string, snoozedUntil: string | null) => void;
  onToggleStar: (id: string) => void;
  onToggleUnread: (id: string) => void;
  onBulkArchive: (ids: string[]) => void;
  onBulkAction: (
    ids: string[],
    action: 'archive' | 'trash' | 'restore' | 'spam' | 'markRead' | 'markUnread' | 'moveCategory',
    category?: string
  ) => void;
  onRunOrganize: (forceAll?: boolean) => void;
  onOpenPerson?: (email: string, name?: string) => void;
  onToast: (msg: string, actionLabel?: string, onAction?: () => void) => void;
}

function formatShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    }
    if (d.getFullYear() !== now.getFullYear()) {
      return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit' });
    }
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

function cleanInlinePreview(thread: MailThread): string {
  const raw = stripMarkdown(thread.aiSummary || thread.snippet || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  let cleaned = raw
    .replace(
      /^(?:this|the)\s+(?:email|message|thread|newsletter)\s+(?:is\s+a\s+|confirms\s+that\s+|confirms\s+|notifies\s+you\s+that\s+|notifies\s+|informs\s+you\s+that\s+|informs\s+|reminds\s+you\s+|provides\s+|contains\s+)/i,
      ''
    )
    .trim();
  if (cleaned.length > 1) {
    cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }
  if (cleaned.toLowerCase() === (thread.subject || '').trim().toLowerCase()) {
    const fallback = stripMarkdown(thread.snippet || '').replace(/\s+/g, ' ').trim();
    return fallback.toLowerCase() === cleaned.toLowerCase() ? '' : fallback;
  }
  return cleaned;
}

function tomorrowMorningIso(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.toISOString();
}

type TimeBucket = 'Today' | 'Yesterday' | 'Earlier this week' | 'Earlier';

function groupThreadsByTime(threads: MailThread[]): Array<{ label: TimeBucket; items: MailThread[] }> {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 3600 * 1000;
  const startOfWeekWindow = startOfToday - 6 * 24 * 3600 * 1000;

  const buckets: Record<TimeBucket, MailThread[]> = {
    Today: [],
    Yesterday: [],
    'Earlier this week': [],
    Earlier: [],
  };

  for (const t of threads) {
    const ts = new Date(t.lastMessageAt).getTime();
    if (!Number.isNaN(ts) && ts >= startOfToday) {
      buckets.Today.push(t);
    } else if (!Number.isNaN(ts) && ts >= startOfYesterday) {
      buckets.Yesterday.push(t);
    } else if (!Number.isNaN(ts) && ts >= startOfWeekWindow) {
      buckets['Earlier this week'].push(t);
    } else {
      buckets.Earlier.push(t);
    }
  }

  const order: TimeBucket[] = ['Today', 'Yesterday', 'Earlier this week', 'Earlier'];
  return order.filter((k) => buckets[k].length > 0).map((k) => ({ label: k, items: buckets[k] }));
}

const SPLIT_TITLE: Record<InboxSplit, string> = {
  all: 'All mail',
  priority: 'Priority',
  waiting: 'Waiting',
  fyi: 'FYI',
  digest: 'Digests',
  starred: 'Starred',
  sent: 'Sent',
  archived: 'Archived',
  trash: 'Trash',
  spam: 'Spam',
};

const PEEK_HINT_STORAGE_KEY = 'dailymail.hint.inbox_peek.v1';

export const InboxView: React.FC<Props> = ({
  mode,
  accounts = [],
  isAllAccounts = false,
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
  focusedThreadId,
  onFocusThread,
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
  onCloseThread,
  onUpdateThread,
  onMessagesUpdated,
  onQueuedSend,
  onArchive,
  onTrash,
  onSpam,
  onSnooze,
  onToggleStar,
  onToggleUnread,
  onBulkArchive,
  onBulkAction,
  onRunOrganize,
  onOpenPerson,
  onToast,
}) => {
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [copiedOtpId, setCopiedOtpId] = useState<string | null>(null);
  const [foldersOpen, setFoldersOpen] = useState(false);
  const [readerExpanded, setReaderExpanded] = useState(false);
  const [peekHintDismissed, setPeekHintDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(PEEK_HINT_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const foldersMenuRef = useRef<HTMLDivElement>(null);
  const listContainerRef = useRef<HTMLDivElement>(null);

  const dismissPeekHint = () => {
    setPeekHintDismissed(true);
    try {
      localStorage.setItem(PEEK_HINT_STORAGE_KEY, '1');
    } catch {
      // ignore storage errors
    }
  };

  useEffect(() => {
    const onResetHints = () => setPeekHintDismissed(false);
    window.addEventListener('dailymail:reset-hints', onResetHints);
    return () => window.removeEventListener('dailymail:reset-hints', onResetHints);
  }, []);

  const activeLabelObj = activeLabelId ? labels.find((l) => l.id === activeLabelId) || null : null;

  useEffect(() => {
    setCheckedIds(new Set());
    setFoldersOpen(false);
  }, [mode, split]);

  useEffect(() => {
    if (!selectedThreadId) {
      setReaderExpanded(false);
    }
  }, [selectedThreadId]);

  useEffect(() => {
    if (!foldersOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (foldersMenuRef.current && !foldersMenuRef.current.contains(e.target as Node)) {
        setFoldersOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFoldersOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [foldersOpen]);

  // Keep active / keyboard-focused row scrolled smoothly within viewport in both Full-Width and Side Peek stages
  useEffect(() => {
    if (readerExpanded || !listContainerRef.current) return;
    const targetRowId = selectedThreadId || focusedThreadId;
    if (!targetRowId) return;
    const rowEl = listContainerRef.current.querySelector<HTMLElement>(
      `[data-thread-id="${CSS.escape(targetRowId)}"]`
    );
    rowEl?.scrollIntoView({ block: 'nearest' });
  }, [focusedThreadId, selectedThreadId, readerExpanded]);

  const handleCopyOtp = (threadId: string, code: string, e: React.MouseEvent) => {
    e.stopPropagation();
    void navigator.clipboard?.writeText(code).catch(() => {});
    setCopiedOtpId(threadId);
    onToast(`Copied verification code ${code}`);
    setTimeout(() => setCopiedOtpId((curr) => (curr === threadId ? null : curr)), 2200);
  };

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

  const secondaryFolders: Array<{
    id: InboxSplit;
    label: string;
    icon: React.ReactNode;
    count?: number;
  }> = [
    { id: 'starred', label: 'Starred', icon: <Star size={13} />, count: counts.starred },
    { id: 'sent', label: 'Sent', icon: <Send size={13} /> },
    { id: 'archived', label: 'Archived', icon: <Archive size={13} /> },
    { id: 'trash', label: 'Trash', icon: <Trash2 size={13} />, count: counts.trash },
    { id: 'spam', label: 'Spam', icon: <ShieldAlert size={13} />, count: counts.spam },
  ];

  const activeSecondaryFolder = secondaryFolders.find((f) => f.id === split) || null;
  const isOrganizing = Boolean(organizeStatus?.running);

  const groupedThreads = useMemo(() => groupThreadsByTime(threads), [threads]);

  const currentIdx = selectedThreadId ? threads.findIndex((t) => t.id === selectedThreadId) : -1;
  const backLabel =
    mode === 'drafts'
      ? 'Drafts'
      : mode === 'snoozed'
        ? 'Snoozed'
        : activeLabelObj
          ? activeLabelObj.name
          : SPLIT_TITLE[split] || 'Inbox';

  const isPeekOpen = Boolean(selectedThreadId && !readerExpanded);
  const isFullscreenReader = Boolean(selectedThreadId && readerExpanded);

  const accountMap = useMemo(() => {
    const m = new Map<string, MailAccount>();
    for (const a of accounts) m.set(a.id, a);
    return m;
  }, [accounts]);

  const showAccountBadges = isAllAccounts && accounts.length > 1;

  const renderReader = (fullscreen: boolean) => (
    <ThreadDetail
      thread={selectedThread}
      messages={selectedMessages}
      accounts={accounts}
      accountEmail={accountEmail}
      internalDomains={internalDomains}
      undoSendSeconds={undoSendSeconds}
      labels={labels}
      onToggleThreadLabel={onToggleThreadLabel}
      onCreateLabel={onCreateLabel}
      loading={loadingDetail}
      backLabel={backLabel}
      onBack={onCloseThread}
      isFullscreen={fullscreen}
      onToggleFullscreen={() => {
        if (!peekHintDismissed) dismissPeekHint();
        setReaderExpanded((v) => !v);
      }}
      positionIndex={currentIdx >= 0 ? currentIdx + 1 : null}
      totalCount={threads.length}
      onPrevThread={currentIdx > 0 ? () => onSelectThread(threads[currentIdx - 1].id) : undefined}
      onNextThread={
        currentIdx >= 0 && currentIdx < threads.length - 1
          ? () => onSelectThread(threads[currentIdx + 1].id)
          : undefined
      }
      onUpdateThread={onUpdateThread}
      onMessagesUpdated={onMessagesUpdated}
      onQueuedSend={onQueuedSend}
      onArchive={onArchive}
      onTrash={onTrash}
      onSpam={onSpam}
      onSnooze={onSnooze}
      onOpenPerson={onOpenPerson}
      onToast={onToast}
    />
  );

  // Stage 3 — Opt-in Full-Width Expanded Reader (⤢ or double-click)
  if (isFullscreenReader) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
        {renderReader(true)}
      </div>
    );
  }

  // Stage 1 (100% Full-Width Stream) & Stage 2 (Adaptive Side Peek Split — zero back-and-forth)
  return (
    <div
      className={`inbox-root ${selectedThreadId ? 'thread-open' : ''}`}
      style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
    >
      {/* Slim Editorial Top Chrome */}
      <div className="chrome-bar inbox-chrome">
        {mode === 'sent' ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h1 style={{ font: 'var(--Title1-Emphasized)', margin: 0 }}>Sent</h1>
            <span className="tabular-nums" style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
              {threads.length}
            </span>
          </div>
        ) : mode === 'drafts' ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h1 style={{ font: 'var(--Title1-Emphasized)', margin: 0 }}>Drafts</h1>
            <span className="tabular-nums" style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
              {threads.length}
            </span>
          </div>
        ) : mode === 'snoozed' ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h1 style={{ font: 'var(--Title1-Emphasized)', margin: 0 }}>Snoozed</h1>
            <span className="tabular-nums" style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
              {threads.length}
            </span>
          </div>
        ) : activeLabelObj ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ width: 8, height: 8, borderRadius: 99, background: activeLabelObj.color, flexShrink: 0 }} />
            <h1 style={{ font: 'var(--Title1-Emphasized)', margin: 0 }}>{activeLabelObj.name}</h1>
            <span className="tabular-nums" style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
              {threads.length}
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              style={{ height: 24, padding: '0 7px', color: 'var(--text-secondary)' }}
              onClick={onClearLabel}
              title="Clear label filter"
            >
              <X size={12} />
              <span>Clear</span>
            </button>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <nav className="inbox-tabs" aria-label="Inbox splits">
              {primarySplits.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`inbox-tab ${split === s.id ? 'active' : ''}`}
                  onClick={() => onSelectSplit(s.id)}
                >
                  <span>{s.label}</span>
                  {s.count !== undefined && s.count > 0 && <span className="inbox-tab-count">{s.count}</span>}
                </button>
              ))}
            </nav>

            <span style={{ width: 1, height: 14, background: 'var(--border-default)', flexShrink: 0 }} />

            {/* Secondary Folders Dropdown (Starred, Sent, Archived, Trash, Spam) */}
            <div ref={foldersMenuRef} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                style={{
                  height: 26,
                  padding: '0 8px',
                  gap: 5,
                  color: activeSecondaryFolder ? 'var(--text-primary)' : 'var(--text-tertiary)',
                  background: activeSecondaryFolder ? 'var(--fill-hover)' : 'transparent',
                  fontWeight: activeSecondaryFolder ? 600 : 500,
                }}
                onClick={() => setFoldersOpen((v) => !v)}
              >
                {activeSecondaryFolder ? (
                  <>
                    {activeSecondaryFolder.icon}
                    <span>{activeSecondaryFolder.label}</span>
                  </>
                ) : (
                  <span>Folders</span>
                )}
                <ChevronDown size={12} />
              </button>

              {activeSecondaryFolder && (
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 22, height: 22 }}
                  onClick={() => onSelectSplit('all')}
                  title="Return to All mail"
                  aria-label="Return to All mail"
                >
                  <X size={12} />
                </button>
              )}

              {foldersOpen && (
                <div
                  className="popover-menu"
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 'calc(100% + 6px)',
                    width: 176,
                    zIndex: 80,
                    transformOrigin: 'top left',
                    padding: 5,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                  }}
                >
                  {secondaryFolders.map((folder) => {
                    const isSelected = split === folder.id;
                    return (
                      <button
                        key={folder.id}
                        type="button"
                        onClick={() => {
                          setFoldersOpen(false);
                          onSelectSplit(folder.id);
                        }}
                        style={{
                          width: '100%',
                          height: 30,
                          padding: '0 9px',
                          borderRadius: 'var(--radius-8)',
                          border: 'none',
                          background: isSelected ? 'var(--fill-hover)' : 'transparent',
                          color: isSelected ? 'var(--text-primary)' : 'var(--text-secondary)',
                          fontWeight: isSelected ? 600 : 500,
                          fontSize: 12.5,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          {folder.icon}
                          <span>{folder.label}</span>
                        </span>
                        {folder.count !== undefined && folder.count > 0 && (
                          <span className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                            {folder.count}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Right Controls — Quiet Filter, Toggles, Contextual Bulk Archive & Sync */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0, flexWrap: 'wrap' }}>
          <div className={`inbox-filter-wrap ${searchQuery ? 'has-value' : ''}`}>
            <Search
              size={13}
              style={{
                position: 'absolute',
                left: 9,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--icon-secondary)',
                pointerEvents: 'none',
              }}
            />
            <input
              className="input input-search"
              style={{ height: 28, paddingLeft: 28, paddingRight: searchQuery ? 24 : 8, fontSize: 12.5 }}
              placeholder="Filter…"
              title="Filter by keyword, from:, has:attachment, is:unread"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                aria-label="Clear filter"
                style={{
                  position: 'absolute',
                  right: 5,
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
                <X size={12} />
              </button>
            )}
          </div>

          <button
            type="button"
            className={filterUnreadOnly ? 'chip-btn emphasis' : 'btn btn-ghost btn-xs'}
            style={{ height: 28, padding: '0 8px', fontSize: 12 }}
            onClick={onToggleUnreadOnly}
            title="Show unread emails only"
          >
            Unread
          </button>

          <button
            type="button"
            className={`icon-btn ${filterHasAttachment ? 'active' : ''}`}
            style={{ width: 28, height: 28 }}
            onClick={onToggleHasAttachment}
            title="Filter emails with attachments"
            aria-label="Filter emails with attachments"
          >
            <Paperclip size={13.5} />
          </button>

          {mode === 'inbox' && (split === 'digest' || split === 'fyi') && threads.length > 0 && (
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              style={{ height: 28, padding: '0 10px' }}
              onClick={() => onBulkArchive(threads.map((t) => t.id))}
              disabled={archivingBulk}
            >
              {archivingBulk ? <RefreshCw size={12} className="spin" /> : <Archive size={12} />}
              <span>{archivingBulk ? 'Archiving…' : `Archive all (${threads.length})`}</span>
            </button>
          )}

          {(counts.untriaged > 0 || isOrganizing) && (
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              style={{ height: 28, padding: '0 10px' }}
              onClick={() => onRunOrganize(false)}
              disabled={isOrganizing}
              title="Categorize untriaged emails locally"
            >
              <Layers size={12.5} />
              <span>{isOrganizing ? 'Organizing…' : `Organize (${counts.untriaged})`}</span>
            </button>
          )}

          <button
            type="button"
            className="btn btn-ghost btn-xs"
            style={{ height: 28, padding: '0 8px', color: 'var(--text-secondary)' }}
            onClick={onSync}
            disabled={syncing}
            title="Sync mailbox"
          >
            <RefreshCw size={13} className={syncing ? 'spin' : ''} />
            <span>{syncing ? 'Syncing…' : 'Sync'}</span>
          </button>
        </div>
      </div>

      {/* Multi-Select Batch Action Bar */}
      {checkedIds.size > 0 && (
        <div
          style={{
            padding: '7px 18px',
            background: 'var(--fill-bg)',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
            flexShrink: 0,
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

      {/* Adaptive Body: 100% Full-Width Stream at rest -> Left Compact Stream + Right Side Peek when selected */}
      <div className={`inbox-body-split ${isPeekOpen ? 'peek-open' : ''}`}>
      <div
        ref={listContainerRef}
        className={`inbox-list-scroll ${checkedIds.size > 0 ? 'inbox-list-selecting' : ''}`}
      >
        {loadingThreads && (!threadsReady || threads.length === 0) ? (
          <div style={{ padding: '12px 20px', display: 'flex', flexDirection: 'column', gap: 10 }}>
            {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
              <div
                key={i}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '160px 1fr 64px',
                  alignItems: 'center',
                  gap: 16,
                  height: 36,
                  borderBottom: '1px solid var(--border-subtle)',
                }}
              >
                <div className="tiiny-skeleton" style={{ height: 12, width: '72%' }} />
                <div className="tiiny-skeleton" style={{ height: 12, width: `${86 - (i % 3) * 11}%` }} />
                <div className="tiiny-skeleton" style={{ height: 11, width: 48, justifySelf: 'end' }} />
              </div>
            ))}
          </div>
        ) : !threadsReady ? null : threads.length === 0 ? (
          <div
            style={{
              padding: '72px 24px',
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
                  width: 36,
                  height: 36,
                  borderRadius: 99,
                  background: 'var(--fill-bg)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-secondary)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Check size={16} strokeWidth={2.2} />
              </div>
            )}
            <div style={{ font: 'var(--Title1-Emphasized)', color: 'var(--text-primary)' }}>
              {searchQuery || filterHasAttachment || filterUnreadOnly
                ? 'No matching conversations'
                : mode === 'sent'
                  ? 'No sent mail yet'
                  : mode === 'drafts'
                    ? 'No drafts saved'
                    : mode === 'snoozed'
                      ? 'Nothing snoozed'
                      : split === 'all'
                        ? 'Inbox Zero'
                        : `All clear in ${SPLIT_TITLE[split]}`}
            </div>
            <div style={{ font: 'var(--Body2)', color: 'var(--text-tertiary)', maxWidth: 320 }}>
              {searchQuery
                ? 'Try another keyword or press ⌘K to search across everything.'
                : 'Nothing left waiting for you here.'}
            </div>
            {!searchQuery && !filterHasAttachment && !filterUnreadOnly && mode === 'inbox' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 6, marginTop: 6 }}>
                {primarySplits
                  .filter((s) => s.id !== split && (s.count || 0) > 0)
                  .slice(0, 3)
                  .map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className="chip-btn"
                      style={{ height: 26, fontSize: 12 }}
                      onClick={() => onSelectSplit(s.id)}
                    >
                      <span>
                        {s.label} ({s.count})
                      </span>
                    </button>
                  ))}
              </div>
            )}
          </div>
        ) : (
          groupedThreads.map((group) => (
            <section key={group.label}>
              <div className="inbox-group-header">
                <span>{group.label}</span>
                <span className="tabular-nums">{group.items.length}</span>
              </div>

              {group.items.map((t) => {
                const isSelected = t.id === selectedThreadId;
                const isFocused = !selectedThreadId && t.id === focusedThreadId;
                const isChecked = checkedIds.has(t.id);
                const threadAccount = accountMap.get(t.accountId);
                const rowSelfEmail = (threadAccount?.email || accountEmail || '').toLowerCase();
                const primarySender =
                  t.participants.find((p) => p.email.toLowerCase() !== rowSelfEmail) ||
                  t.participants[0];
                const rawName = primarySender?.name || primarySender?.email || 'Unknown';
                const senderLabel = mode === 'sent' || split === 'sent' ? `To: ${rawName}` : rawName;
                const preview = cleanInlinePreview(t);

                return (
                  <div
                    key={t.id}
                    data-thread-id={t.id}
                    className={`inbox-flow-row ${isSelected ? 'selected' : ''} ${isFocused ? 'focused' : ''} ${isChecked ? 'checked' : ''}`}
                    onMouseEnter={() => {
                      if (!selectedThreadId && focusedThreadId !== t.id) onFocusThread(t.id);
                    }}
                    onClick={() => onSelectThread(t.id)}
                    onDoubleClick={() => {
                      onSelectThread(t.id);
                      setReaderExpanded(true);
                    }}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectThread(t.id);
                      }
                    }}
                  >
                    {/* Left Gutter: Unread dot / Checkbox + Star */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <div
                        style={{
                          position: 'relative',
                          width: 16,
                          height: 16,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                        }}
                      >
                        {t.isUnread && !isChecked && (
                          <span
                            className="row-unread-dot"
                            style={{
                              width: 6.5,
                              height: 6.5,
                              borderRadius: 99,
                              background: 'var(--blue)',
                              transition: 'opacity 100ms ease',
                            }}
                          />
                        )}
                        <button
                          type="button"
                          className="row-checkbox"
                          onClick={(e) => toggleChecked(t.id, e)}
                          aria-label="Select conversation"
                          style={{
                            position: 'absolute',
                            inset: 0,
                            width: 16,
                            height: 16,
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
                          {isChecked && <Check size={10.5} strokeWidth={2.6} />}
                        </button>
                      </div>

                      <button
                        type="button"
                        className={`row-star-btn ${t.isStarred ? 'starred' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleStar(t.id);
                        }}
                        title={t.isStarred ? 'Unstar (S)' : 'Star (S)'}
                        aria-label={t.isStarred ? 'Unstar' : 'Star'}
                        style={{
                          width: 20,
                          height: 20,
                          border: 'none',
                          background: 'transparent',
                          padding: 0,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: t.isStarred ? 'var(--state-warning)' : 'var(--icon-arrow)',
                        }}
                      >
                        <Star
                          size={13.5}
                          fill={t.isStarred ? 'var(--state-warning)' : 'none'}
                          color={t.isStarred ? 'var(--state-warning)' : 'currentColor'}
                        />
                      </button>
                    </div>

                    {/* Sender Column */}
                    <div
                      className="inbox-row-sender-cell"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        minWidth: 0,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 13.5,
                          lineHeight: '19px',
                          letterSpacing: '-0.01em',
                          fontWeight: t.isUnread ? 610 : 450,
                          color: t.isUnread ? 'var(--text-primary)' : 'var(--text-secondary)',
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
                            fontSize: 11.5,
                            color: 'var(--text-tertiary)',
                            flexShrink: 0,
                          }}
                        >
                          {t.messageCount}
                        </span>
                      )}
                    </div>

                    {/* Subject + Inline Human Preview + Minimal Actionable Micro-badges */}
                    <div
                      className="inbox-row-body-cell"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        minWidth: 0,
                      }}
                    >
                      <div
                        style={{
                          flex: 1,
                          minWidth: 0,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          fontSize: 13.5,
                          lineHeight: '19px',
                        }}
                      >
                        {(t.aiDraft || mode === 'drafts') && (
                          <span
                            style={{
                              color: 'var(--state-warning)',
                              fontWeight: 560,
                              marginRight: 7,
                              fontSize: 12.5,
                            }}
                          >
                            Draft
                          </span>
                        )}
                        <span
                          style={{
                            fontWeight: t.isUnread ? 600 : 450,
                            color: t.isUnread ? 'var(--text-primary)' : 'var(--text-secondary)',
                            letterSpacing: '-0.008em',
                          }}
                        >
                          {t.subject || '(No subject)'}
                        </span>
                        {preview && (
                          <span
                            className="inbox-row-inline-preview"
                            style={{
                              color: 'var(--text-tertiary)',
                              fontWeight: 400,
                            }}
                          >
                            {' — '}
                            {preview}
                          </span>
                        )}
                      </div>

                      {/* High-utility inline chips: 2FA copy button, labels, archived/snooze first; mailbox badge anchored last so the column stays flush-aligned */}
                      {(t.otpCode || t.labels.length > 0 || t.snoozedUntil || (t.isArchived && split !== 'archived') || (showAccountBadges && threadAccount)) && (
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                          {t.otpCode && (
                            <button
                              type="button"
                              onClick={(e) => handleCopyOtp(t.id, t.otpCode!, e)}
                              className="chip-btn emphasis"
                              style={{
                                height: 21,
                                fontSize: 11,
                                padding: '0 7px',
                                gap: 4,
                                fontFamily: 'var(--font-family-code)',
                              }}
                              title="One-click copy verification code"
                            >
                              {copiedOtpId === t.id ? <Check size={10} /> : <Copy size={10} />}
                              <span>{copiedOtpId === t.id ? 'Copied' : t.otpCode}</span>
                            </button>
                          )}

                          {t.labels.slice(0, 2).map((lbl) => (
                            <span
                              key={lbl.id}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                height: 19,
                                padding: '0 6px',
                                borderRadius: 'var(--radius-6)',
                                border: '1px solid var(--border-subtle)',
                                background: 'var(--fill-bg)',
                                fontSize: 11,
                                fontWeight: 500,
                                color: 'var(--text-secondary)',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              <span style={{ width: 6, height: 6, borderRadius: 99, background: lbl.color }} />
                              <span>{lbl.name}</span>
                            </span>
                          ))}

                          {t.snoozedUntil && (
                            <span
                              className="tabular-nums"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                                fontSize: 11.5,
                                color: 'var(--state-warning)',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              <Clock size={11} />
                              <span>{formatShortTime(t.snoozedUntil)}</span>
                            </span>
                          )}

                          {t.isArchived && split !== 'archived' && (
                            <span
                              title="This thread is archived — hover and click Archive to move back to Inbox"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                height: 19,
                                padding: '0 6px',
                                borderRadius: 'var(--radius-6)',
                                border: '1px solid var(--border-subtle)',
                                background: 'var(--fill-bg)',
                                fontSize: 11,
                                fontWeight: 500,
                                color: 'var(--text-tertiary)',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              Archived
                            </span>
                          )}

                          {showAccountBadges && threadAccount && (
                            <span
                              title={`Mailbox: ${threadAccount.name ? `${threadAccount.name} (${threadAccount.email})` : threadAccount.email}`}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                height: 19,
                                padding: '0 6px',
                                borderRadius: 'var(--radius-6)',
                                border: '1px solid var(--border-subtle)',
                                background: 'var(--fill-bg)',
                                fontSize: 11,
                                fontWeight: 500,
                                color: 'var(--text-secondary)',
                                whiteSpace: 'nowrap',
                                maxWidth: 112,
                              }}
                            >
                              <span
                                style={{
                                  width: 6,
                                  height: 6,
                                  borderRadius: 99,
                                  background: getAccountColor(threadAccount.id, accounts),
                                  flexShrink: 0,
                                }}
                              />
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {getShortAccountLabel(threadAccount, accounts)}
                              </span>
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Right Column: Quiet glyphs + Time at rest, 4 Superhuman triage icons on hover */}
                    <div
                      className="inbox-row-right-cell"
                      style={{
                        position: 'relative',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'flex-end',
                        minWidth: 108,
                        height: 24,
                      }}
                    >
                      <div
                        className="row-rest-time"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          transition: 'opacity 100ms ease',
                        }}
                      >
                        {t.hasCalendarInvite && <Calendar size={12.5} style={{ color: 'var(--text-tertiary)' }} />}
                        {t.hasAttachments && <Paperclip size={12.5} style={{ color: 'var(--text-tertiary)' }} />}
                        <span
                          className="tabular-nums"
                          style={{
                            fontSize: 12,
                            fontWeight: t.isUnread ? 560 : 420,
                            color: t.isUnread ? 'var(--text-primary)' : 'var(--text-tertiary)',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {formatShortTime(t.lastMessageAt)}
                        </span>
                      </div>

                      <div
                        className="row-hover-actions"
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
                          style={{ width: 26, height: 26 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onArchive(t.id);
                          }}
                          title={t.isArchived ? 'Move to inbox' : 'Archive (E)'}
                          aria-label="Archive"
                        >
                          <Archive size={13.5} />
                        </button>

                        <button
                          type="button"
                          className="icon-btn row-hover-secondary"
                          style={{ width: 26, height: 26 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSnooze(t.id, tomorrowMorningIso());
                          }}
                          title="Snooze until tomorrow 9:00 AM"
                          aria-label="Snooze until tomorrow"
                        >
                          <Clock size={13.5} />
                        </button>

                        <button
                          type="button"
                          className="icon-btn row-hover-secondary"
                          style={{ width: 26, height: 26 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleUnread(t.id);
                          }}
                          title={t.isUnread ? 'Mark read (U)' : 'Mark unread (U)'}
                          aria-label={t.isUnread ? 'Mark read' : 'Mark unread'}
                        >
                          {t.isUnread ? <MailOpen size={13.5} /> : <Mail size={13.5} />}
                        </button>

                        <button
                          type="button"
                          className="icon-btn"
                          style={{ width: 26, height: 26 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onTrash(t.id);
                          }}
                          title="Move to Trash (#)"
                          aria-label="Move to Trash"
                        >
                          <Trash2 size={13.5} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </section>
          ))
        )}
      </div>

      {isPeekOpen && (
        <div className="inbox-peek-drawer">
          {!peekHintDismissed && (
            <div
              className="peek-only-desktop"
              style={{
                minHeight: 31,
                padding: '4px 16px 4px 20px',
                background: 'var(--fill-bg)',
                borderBottom: '1px solid var(--border-subtle)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                fontSize: 12,
                color: 'var(--text-secondary)',
                flexShrink: 0,
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                Click any row on the left to switch instantly · <strong style={{ fontWeight: 600, color: 'var(--text-primary)' }}>E</strong> archive ·{' '}
                <strong style={{ fontWeight: 600, color: 'var(--text-primary)' }}>\</strong> full width ·{' '}
                <strong style={{ fontWeight: 600, color: 'var(--text-primary)' }}>⌘K</strong> local agent
              </span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 22, height: 22 }}
                onClick={dismissPeekHint}
                title="Dismiss tip"
                aria-label="Dismiss tip"
              >
                <X size={12.5} />
              </button>
            </div>
          )}
          {renderReader(false)}
        </div>
      )}
      </div>
    </div>
  );
};
