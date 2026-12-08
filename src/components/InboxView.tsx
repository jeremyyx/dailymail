import React from 'react';
import { Archive, FileEdit, RefreshCw, Search, Sparkles, Star, X } from 'lucide-react';
import type { InboxSplit, MailMessage, MailThread, OrganizeStatus, ThreadCounts } from '../types';
import { ThreadDetail } from './ThreadDetail';

interface Props {
  mode: 'inbox' | 'drafts';
  split: InboxSplit;
  onSelectSplit: (split: InboxSplit) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  threads: MailThread[];
  loadingThreads: boolean;
  archivingBulk: boolean;
  counts: ThreadCounts;
  selectedThreadId: string | null;
  selectedThread: MailThread | null;
  selectedMessages: MailMessage[];
  loadingDetail: boolean;
  accountEmail: string;
  syncing: boolean;
  organizeStatus: OrganizeStatus | null;
  onSync: () => void;
  onSelectThread: (id: string) => void;
  onUpdateThread: (t: MailThread) => void;
  onSent: (t: MailThread, msgs: MailMessage[]) => void;
  onArchive: (id: string) => void;
  onBulkArchive: (ids: string[]) => void;
  onRunOrganize: (forceAll?: boolean) => void;
  onToast: (msg: string) => void;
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
  threads,
  loadingThreads,
  archivingBulk,
  counts,
  selectedThreadId,
  selectedThread,
  selectedMessages,
  loadingDetail,
  accountEmail,
  syncing,
  organizeStatus,
  onSync,
  onSelectThread,
  onUpdateThread,
  onSent,
  onArchive,
  onBulkArchive,
  onRunOrganize,
  onToast,
}) => {
  const primarySplits: Array<{ id: InboxSplit; label: string; count?: number }> = [
    { id: 'priority', label: 'Priority', count: counts.priority },
    { id: 'waiting', label: 'Waiting', count: counts.waiting },
    { id: 'fyi', label: 'FYI', count: counts.fyi },
    { id: 'digest', label: 'Digests', count: counts.digest },
  ];

  const secondarySplits: Array<{ id: InboxSplit; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'starred', label: 'Starred' },
    { id: 'sent', label: 'Sent' },
    { id: 'archived', label: 'Archived' },
  ];

  const isOrganizing = Boolean(organizeStatus?.running);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      {/* Top Toolbar */}
      <div
        style={{
          minHeight: 52,
          padding: '10px 16px',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        {mode === 'drafts' ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1 style={{ font: 'var(--Title1-Emphasized)', margin: 0 }}>AI-ready drafts</h1>
            <span className="pill pill-green">{threads.length} ready to review</span>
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

            <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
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

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {/* Search Input */}
          <div style={{ position: 'relative', width: 220 }}>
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
              placeholder="Search mail…"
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
              <Sparkles size={13} style={{ color: 'var(--icon-emphasis)' }} />
              <span>{isOrganizing ? 'Organizing…' : `Organize (${counts.untriaged})`}</span>
            </button>
          )}
        </div>
      </div>

      {/* Master-Detail Split */}
      <div className="split-pane">
        {/* Thread list column */}
        <div className="thread-list-col">
          <div style={{ flex: 1, overflowY: 'auto' }}>
            {loadingThreads && threads.length === 0 ? (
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
            ) : threads.length === 0 ? (
              <div
                style={{
                  padding: '48px 20px',
                  textAlign: 'center',
                  color: 'var(--text-tertiary)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ font: 'var(--Title2-regular)', color: 'var(--text-secondary)' }}>
                  {searchQuery
                    ? 'No matching emails'
                    : mode === 'drafts'
                      ? 'No drafts waiting'
                      : `All clear in ${split}`}
                </div>
                <div style={{ font: 'var(--Label-regular)' }}>
                  {searchQuery
                    ? 'Try a different keyword or use Ask Inbox (⌘K).'
                    : 'Your personal AI keeps this space quiet.'}
                </div>
              </div>
            ) : (
              threads.map((t) => {
                const isSelected = t.id === selectedThreadId;
                const primarySender =
                  t.participants.find((p) => p.email.toLowerCase() !== accountEmail.toLowerCase()) ||
                  t.participants[0];
                const senderLabel = primarySender?.name || primarySender?.email || 'Unknown';
                return (
                  <div
                    key={t.id}
                    className={`thread-row ${isSelected ? 'selected' : ''}`}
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
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        {t.isUnread && (
                          <span
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 99,
                              background: 'var(--state-info)',
                              flexShrink: 0,
                            }}
                          />
                        )}
                        <span
                          style={{
                            font: t.isUnread ? 'var(--Title2-Emphasized)' : 'var(--Title2-regular)',
                            color: 'var(--text-primary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {senderLabel}
                        </span>
                        {t.messageCount > 1 && (
                          <span style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                            {t.messageCount}
                          </span>
                        )}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                        {t.isStarred && <Star size={12} fill="var(--state-warning)" color="var(--state-warning)" />}
                        <span style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                          {formatShortTime(t.lastMessageAt)}
                        </span>
                      </div>
                    </div>

                    <div
                      style={{
                        font: 'var(--Body2)',
                        fontWeight: t.isUnread ? 500 : 400,
                        color: 'var(--text-primary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {t.subject}
                    </div>

                    <div
                      style={{
                        font: 'var(--Label-regular)',
                        color: 'var(--text-secondary)',
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                      }}
                    >
                      {t.aiSummary || t.snippet}
                    </div>

                    {(t.aiDraft || t.aiUrgency === 'high' || t.aiDates.length > 0) && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 3, flexWrap: 'wrap' }}>
                        {t.aiDraft && (
                          <span className="pill pill-green" style={{ height: 18, fontSize: 11 }}>
                            <FileEdit size={10} />
                            Draft ready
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
          loading={loadingDetail}
          onUpdateThread={onUpdateThread}
          onSent={onSent}
          onArchive={onArchive}
          onToast={onToast}
        />
      </div>
    </div>
  );
};
