import React, { useState } from 'react';
import {
  Archive,
  Calendar,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Mail,
  Paperclip,
  RefreshCw,
  Sparkles,
  Square,
  Star,
} from 'lucide-react';
import { api } from '../api';
import type { ActionItem, MailMessage, MailThread } from '../types';
import { ComposerPanel } from './ComposerPanel';
import { EmailBody } from './EmailBody';

interface Props {
  thread: MailThread | null;
  messages: MailMessage[];
  accountEmail: string;
  loading: boolean;
  onUpdateThread: (thread: MailThread) => void;
  onSent: (thread: MailThread, messages: MailMessage[]) => void;
  onArchive: (threadId: string) => void;
  onToast: (msg: string) => void;
}

function formatFullDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const ThreadDetail: React.FC<Props> = ({
  thread,
  messages,
  accountEmail,
  loading,
  onUpdateThread,
  onSent,
  onArchive,
  onToast,
}) => {
  const [briefOpen, setBriefOpen] = useState(true);
  const [triaging, setTriaging] = useState(false);

  if (loading) {
    return (
      <div className="thread-reader-col" style={{ padding: '20px 24px', gap: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 14, borderBottom: '1px solid var(--border-subtle)' }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <div className="tiiny-skeleton" style={{ width: 64, height: 22, borderRadius: 99 }} />
            <div className="tiiny-skeleton" style={{ width: 52, height: 22, borderRadius: 99 }} />
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <div className="tiiny-skeleton" style={{ width: 28, height: 28 }} />
            <div className="tiiny-skeleton" style={{ width: 78, height: 28 }} />
          </div>
        </div>
        <div style={{ maxWidth: 760, width: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="tiiny-skeleton" style={{ height: 24, width: '62%' }} />
          <div
            style={{
              background: 'var(--fill-bg)',
              borderRadius: 'var(--radius-16)',
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div className="tiiny-skeleton" style={{ height: 12, width: '28%' }} />
            <div className="tiiny-skeleton" style={{ height: 12, width: '88%' }} />
            <div className="tiiny-skeleton" style={{ height: 12, width: '74%' }} />
          </div>
          <div
            style={{
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-16)',
              padding: 18,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div className="tiiny-skeleton" style={{ width: 30, height: 30, borderRadius: 99 }} />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
                <div className="tiiny-skeleton" style={{ height: 13, width: '30%' }} />
                <div className="tiiny-skeleton" style={{ height: 10, width: '48%' }} />
              </div>
            </div>
            <div className="tiiny-skeleton" style={{ height: 13, width: '96%' }} />
            <div className="tiiny-skeleton" style={{ height: 13, width: '90%' }} />
            <div className="tiiny-skeleton" style={{ height: 13, width: '82%' }} />
            <div className="tiiny-skeleton" style={{ height: 13, width: '60%' }} />
          </div>
        </div>
      </div>
    );
  }

  if (!thread) {
    return (
      <div
        className="thread-reader-col"
        style={{
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          color: 'var(--text-tertiary)',
          padding: 32,
          textAlign: 'center',
        }}
      >
        <Mail size={28} strokeWidth={1.4} />
        <div style={{ font: 'var(--Title2-regular)', color: 'var(--text-secondary)' }}>Select a conversation</div>
        <div style={{ font: 'var(--Label-regular)' }}>Use J / K to navigate, E to archive, ⌘K to ask your inbox.</div>
      </div>
    );
  }

  const toggleStar = async () => {
    const res = await api.updateThread(thread.id, { isStarred: !thread.isStarred });
    onUpdateThread(res.thread);
  };

  const toggleUnread = async () => {
    const res = await api.updateThread(thread.id, { isUnread: !thread.isUnread });
    onUpdateThread(res.thread);
    onToast(res.thread.isUnread ? 'Marked as unread' : 'Marked as read');
  };

  const toggleActionItem = async (item: ActionItem) => {
    const updatedItems = thread.aiActionItems.map((a) => (a.id === item.id ? { ...a, done: !a.done } : a));
    const res = await api.updateThread(thread.id, { aiActionItems: updatedItems });
    onUpdateThread(res.thread);
  };

  const handleRetriage = async () => {
    setTriaging(true);
    try {
      const res = await api.triageThread(thread.id);
      onUpdateThread(res.thread);
      onToast('Updated AI summary & draft');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not analyze thread');
    } finally {
      setTriaging(false);
    }
  };

  const categoryLabel: Record<string, { label: string; cls: string }> = {
    priority: { label: 'Priority', cls: 'pill-blue' },
    waiting: { label: 'Waiting', cls: 'pill-orange' },
    fyi: { label: 'FYI', cls: 'pill-teal' },
    digest: { label: 'Digest', cls: 'pill-neutral' },
  };

  const cat = categoryLabel[thread.aiCategory] || categoryLabel.priority;

  return (
    <div className="thread-reader-col">
      {/* Top Action Bar */}
      <div
        style={{
          minHeight: 52,
          padding: '10px 20px',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: '1 1 200px', flexWrap: 'wrap' }}>
          <span className={`pill ${cat.cls}`}>{cat.label}</span>
          {thread.aiUrgency === 'high' && <span className="pill pill-orange">Urgent</span>}
          {thread.aiTags.map((tag) => (
            <span key={tag} className="pill pill-neutral">
              {tag}
            </span>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          <button className="icon-btn" onClick={handleRetriage} disabled={triaging} title="Refresh AI brief">
            <RefreshCw size={15} className={triaging ? 'spin' : ''} />
          </button>
          <button className="icon-btn" onClick={toggleStar} title={thread.isStarred ? 'Unstar' : 'Star'}>
            <Star
              size={15}
              fill={thread.isStarred ? 'var(--state-warning)' : 'none'}
              color={thread.isStarred ? 'var(--state-warning)' : 'currentColor'}
            />
          </button>
          <button className="icon-btn" onClick={toggleUnread} title={thread.isUnread ? 'Mark read' : 'Mark unread'}>
            <Mail size={15} />
          </button>
          <button
            className="btn btn-secondary btn-xs"
            style={{ height: 28, padding: '0 10px' }}
            onClick={() => onArchive(thread.id)}
            title="Archive (E)"
          >
            <Archive size={13} />
            <span>{thread.isArchived ? 'Move to inbox' : 'Archive'}</span>
          </button>
        </div>
      </div>

      {/* Scrollable Thread Content */}
      <div style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', padding: '20px 24px 36px 24px' }}>
        <div style={{ maxWidth: 760, width: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 18, minWidth: 0 }}>
          {/* Subject */}
          <h1 style={{ font: 'var(--Title1-Emphasized)', fontSize: 19, lineHeight: '26px', margin: 0 }}>
            {thread.subject}
          </h1>

          {/* AI Thread Brief Card */}
          {(thread.aiTriaged || thread.aiBrief.length > 0 || thread.aiActionItems.length > 0) && (
            <div
              style={{
                background: 'var(--fill-bg)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-16)',
                padding: '12px 14px',
              }}
            >
              <button
                onClick={() => setBriefOpen(!briefOpen)}
                style={{
                  width: '100%',
                  background: 'transparent',
                  border: 'none',
                  padding: 0,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  color: 'var(--text-primary)',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, font: 'var(--Label-Emphasized)' }}>
                  <Sparkles size={13} style={{ color: 'var(--icon-emphasis)' }} />
                  <span>AI thread brief</span>
                </span>
                {briefOpen ? (
                  <ChevronUp size={15} style={{ color: 'var(--icon-arrow)' }} />
                ) : (
                  <ChevronDown size={15} style={{ color: 'var(--icon-arrow)' }} />
                )}
              </button>

              {briefOpen && (
                <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {thread.aiBrief.length > 0 && (
                    <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {thread.aiBrief.map((bullet, i) => (
                        <li key={i} style={{ font: 'var(--Body2)', color: 'var(--text-secondary)' }}>
                          {bullet}
                        </li>
                      ))}
                    </ul>
                  )}

                  {thread.aiActionItems.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 4 }}>
                      <div style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>Action items</div>
                      {thread.aiActionItems.map((item) => (
                        <button
                          key={item.id}
                          onClick={() => toggleActionItem(item)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            background: 'transparent',
                            border: 'none',
                            padding: '2px 0',
                            cursor: 'pointer',
                            textAlign: 'left',
                            color: item.done ? 'var(--text-tertiary)' : 'var(--text-primary)',
                            textDecoration: item.done ? 'line-through' : 'none',
                            font: 'var(--Body2)',
                          }}
                        >
                          {item.done ? (
                            <CheckSquare size={15} style={{ color: 'var(--state-info)', flexShrink: 0 }} />
                          ) : (
                            <Square size={15} style={{ color: 'var(--icon-secondary)', flexShrink: 0 }} />
                          )}
                          <span>{item.text}</span>
                          {item.dueDate && (
                            <span className="pill pill-orange" style={{ marginLeft: 'auto' }}>
                              {item.dueDate}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}

                  {thread.aiDates.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingTop: 2 }}>
                      {thread.aiDates.map((d, i) => (
                        <span key={i} className="pill pill-blue">
                          <Calendar size={11} />
                          {d.label}: {d.date}
                        </span>
                      ))}
                    </div>
                  )}

                  {thread.aiMatchedRules.length > 0 && (
                    <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                      Matched rule: {thread.aiMatchedRules.map((r) => r.ruleName).join(', ')}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Message List */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {messages.map((m) => (
              <article
                key={m.id}
                style={{
                  background: m.isFromMe ? 'var(--fill-bg)' : 'var(--fill-input)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-16)',
                  padding: '16px 18px',
                  minWidth: 0,
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    marginBottom: 12,
                    minWidth: 0,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        width: 30,
                        height: 30,
                        borderRadius: 'var(--radius-full)',
                        background: m.isFromMe ? 'var(--fill-primary)' : 'var(--blue-10)',
                        color: m.isFromMe ? 'var(--text-primary-inverse)' : 'var(--state-info)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        font: 'var(--Label-Emphasized)',
                        flexShrink: 0,
                      }}
                    >
                      {(m.fromName || m.fromEmail).slice(0, 1).toUpperCase()}
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <span
                          style={{
                            font: 'var(--Title2-Emphasized)',
                            color: 'var(--text-primary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {m.fromName || m.fromEmail}
                        </span>
                        {m.isFromMe && <span className="pill pill-neutral">You</span>}
                      </div>
                      <div
                        style={{
                          font: 'var(--Label-regular)',
                          color: 'var(--text-tertiary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {m.fromEmail} → {m.to.map((r) => r.name || r.email).join(', ')}
                      </div>
                    </div>
                  </div>
                  <span style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)', flexShrink: 0, whiteSpace: 'nowrap' }}>
                    {formatFullDate(m.sentAt)}
                  </span>
                </div>

                <EmailBody bodyText={m.bodyText} bodyHtml={m.bodyHtml} />

                {m.attachments.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border-subtle)' }}>
                    {m.attachments.map((att, idx) => (
                      <div
                        key={idx}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '5px 10px',
                          borderRadius: 'var(--radius-8)',
                          background: 'var(--fill-bg)',
                          border: '1px solid var(--border-subtle)',
                          font: 'var(--Label-regular)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <Paperclip size={12} />
                        <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>{att.filename}</span>
                        <span>({formatBytes(att.size)})</span>
                      </div>
                    ))}
                  </div>
                )}
              </article>
            ))}
          </div>
        </div>
      </div>

      {/* Pinned Bottom-Right Personal AI Reply Dock (always visible without scrolling) */}
      <div
        style={{
          flexShrink: 0,
          padding: '10px 24px 14px 24px',
          borderTop: '1px solid var(--border-subtle)',
          background: 'var(--fill-app)',
        }}
      >
        <div style={{ maxWidth: 760, width: '100%', margin: '0 auto' }}>
          <ComposerPanel
            thread={thread}
            messages={messages}
            accountEmail={accountEmail}
            onSent={onSent}
            onDraftChanged={onUpdateThread}
            onToast={onToast}
          />
        </div>
      </div>
    </div>
  );
};
