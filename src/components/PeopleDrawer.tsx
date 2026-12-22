import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Brain,
  Check,
  Clock,
  Copy,
  Download,
  FileText,
  Mail,
  Plus,
  Star,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { MemoryItem, PersonProfileData } from '../types';

interface Props {
  email: string | null;
  name?: string;
  currentThreadId?: string | null;
  onClose: () => void;
  onOpenThread: (threadId: string) => void;
  onToast: (msg: string) => void;
}

function formatShortDate(iso: string | null): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const now = new Date();
    const sameYear = d.getFullYear() === now.getFullYear();
    return d.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
    });
  } catch {
    return iso.slice(0, 10);
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getFileBadgeMeta(filename: string, contentType: string): { kind: 'pdf' | 'doc' | 'xls' | 'img' | 'other'; label: string } {
  const lower = filename.toLowerCase();
  const ctype = contentType.toLowerCase();
  if (lower.endsWith('.pdf') || ctype.includes('pdf')) return { kind: 'pdf', label: 'PDF' };
  if (lower.endsWith('.docx') || lower.endsWith('.doc') || ctype.includes('word')) return { kind: 'doc', label: 'DOC' };
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.csv') || ctype.includes('sheet') || ctype.includes('excel')) {
    return { kind: 'xls', label: 'XLS' };
  }
  if (ctype.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/.test(lower)) return { kind: 'img', label: 'IMG' };
  return { kind: 'other', label: 'FILE' };
}

export const PeopleDrawer: React.FC<Props> = ({
  email,
  name,
  currentThreadId,
  onClose,
  onOpenThread,
  onToast,
}) => {
  const [data, setData] = useState<PersonProfileData | null>(null);
  const [loading, setLoading] = useState(false);
  const [addingNote, setAddingNote] = useState(false);
  const [noteInput, setNoteInput] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [togglingVip, setTogglingVip] = useState(false);
  const [copiedEmail, setCopiedEmail] = useState(false);
  const noteInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!email) {
      setData(null);
      return;
    }
    let alive = true;
    setLoading(true);
    setAddingNote(false);
    setNoteInput('');
    setCopiedEmail(false);
    void api
      .getPersonProfile(email, name)
      .then((res) => {
        if (alive) setData(res.person);
      })
      .catch(() => {
        if (alive) onToast('Could not load contact card');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [email, name, onToast]);

  useEffect(() => {
    if (!email) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (addingNote) {
          setAddingNote(false);
          setNoteInput('');
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [email, addingNote, onClose]);

  useEffect(() => {
    if (addingNote) {
      setTimeout(() => noteInputRef.current?.focus(), 20);
    }
  }, [addingNote]);

  if (!email) return null;

  const displayName = data?.name || name || email.split('@')[0];
  const firstName = displayName.split(/\s+/)[0] || displayName;
  const isVip = Boolean(data?.preference?.isVip);

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteInput.trim() || savingNote) return;
    setSavingNote(true);
    try {
      const res = await api.createMemory({
        category: 'contact',
        scopeKey: email.toLowerCase(),
        content: noteInput.trim(),
      });
      setData((prev) =>
        prev
          ? { ...prev, memories: [res.memory, ...prev.memories.filter((m) => m.id !== res.memory.id)] }
          : prev
      );
      setNoteInput('');
      setAddingNote(false);
      onToast('Saved contact memory');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save note');
    } finally {
      setSavingNote(false);
    }
  };

  const handleDeleteMemory = async (mem: MemoryItem) => {
    setData((prev) => (prev ? { ...prev, memories: prev.memories.filter((m) => m.id !== mem.id) } : prev));
    try {
      await api.deleteMemory(mem.id);
      onToast(mem.source === 'auto' ? 'Memory deleted — won’t be re-learned' : 'Memory deleted');
    } catch {
      onToast('Could not delete memory');
    }
  };

  const handleToggleVip = async () => {
    if (togglingVip) return;
    setTogglingVip(true);
    try {
      const nextVip = !isVip;
      const res = await api.saveSenderPreference({
        emailOrDomain: email.toLowerCase(),
        matchType: 'email',
        isVip: nextVip,
        forcedCategory: nextVip ? 'priority' : null,
        applyExisting: false,
      });
      setData((prev) => (prev ? { ...prev, preference: res.preference } : prev));
      onToast(nextVip ? `Marked ${displayName} as VIP` : `Removed VIP status for ${displayName}`);
    } catch {
      onToast('Could not update VIP status');
    } finally {
      setTogglingVip(false);
    }
  };

  const handleCompleteCommitment = async (id: string) => {
    setData((prev) => (prev ? { ...prev, commitments: prev.commitments.filter((c) => c.id !== id) } : prev));
    try {
      await api.updateCommitment(id, { status: 'done' });
      onToast('Follow-up marked done');
    } catch {
      onToast('Could not update follow-up');
    }
  };

  const handleCopyEmail = () => {
    void navigator.clipboard?.writeText(email);
    setCopiedEmail(true);
    setTimeout(() => setCopiedEmail(false), 1500);
  };

  const metaParts: string[] = [];
  if (data) {
    metaParts.push(`${data.stats.totalThreads} thread${data.stats.totalThreads === 1 ? '' : 's'}`);
    metaParts.push(`${data.stats.receivedCount} in · ${data.stats.sentCount} sent`);
    if (data.behaviorHint?.dominantLanguage) {
      const langMap: Record<string, string> = {
        en: 'English',
        zh: 'Chinese',
        nl: 'Dutch',
        de: 'German',
        fr: 'French',
        es: 'Spanish',
        ja: 'Japanese',
        ko: 'Korean',
      };
      const langLabel = langMap[data.behaviorHint.dominantLanguage] || data.behaviorHint.dominantLanguage;
      metaParts.push(
        `Usually ${langLabel}${
          data.behaviorHint.commonGreeting ? ` (“${data.behaviorHint.commonGreeting}”)` : ''
        }`
      );
    }
  }

  return (
    <div
      className="people-drawer-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        className="people-drawer-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={`Contact card for ${displayName}`}
      >
        {/* Editorial Identity Header */}
        <div
          style={{
            padding: '16px 18px 14px 18px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
              <div
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 'var(--radius-full)',
                  background: isVip ? 'var(--orange-10)' : 'var(--fill-bg)',
                  color: isVip ? 'var(--state-warning)' : 'var(--text-primary)',
                  border: isVip ? '1px solid rgba(255, 141, 40, 0.25)' : '1px solid var(--border-default)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 15,
                  fontWeight: 650,
                  letterSpacing: '-0.02em',
                  flexShrink: 0,
                }}
              >
                {displayName.slice(0, 1).toUpperCase()}
              </div>
              <div style={{ minWidth: 0 }}>
                <h2
                  style={{
                    margin: 0,
                    fontSize: 16,
                    lineHeight: '21px',
                    fontWeight: 650,
                    letterSpacing: '-0.02em',
                    color: 'var(--text-primary)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {displayName}
                </h2>
                <button
                  type="button"
                  onClick={handleCopyEmail}
                  title="Copy email address"
                  style={{
                    marginTop: 1,
                    border: 'none',
                    background: 'transparent',
                    padding: 0,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    maxWidth: '100%',
                    color: copiedEmail ? 'var(--state-success)' : 'var(--text-tertiary)',
                    fontSize: 12,
                    transition: 'color 140ms ease',
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {copiedEmail ? 'Copied email' : email}
                  </span>
                  {copiedEmail ? <Check size={11.5} style={{ flexShrink: 0 }} /> : <Copy size={11} style={{ flexShrink: 0, opacity: 0.75 }} />}
                </button>
              </div>
            </div>

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              <button
                type="button"
                className={`btn btn-xs ${isVip ? 'btn-secondary' : 'btn-ghost'}`}
                style={{
                  height: 28,
                  padding: '0 8px',
                  gap: 4,
                  color: isVip ? 'var(--state-warning)' : 'var(--text-secondary)',
                  border: isVip ? '1px solid rgba(255, 141, 40, 0.25)' : '1px solid var(--border-subtle)',
                }}
                disabled={togglingVip}
                onClick={() => void handleToggleVip()}
                aria-pressed={isVip}
                title={isVip ? 'Remove VIP status' : 'Mark as VIP sender'}
              >
                <Star size={12} fill={isVip ? 'currentColor' : 'none'} />
                <span>{isVip ? 'VIP' : 'VIP'}</span>
              </button>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                onClick={onClose}
                aria-label="Close contact card"
              >
                <X size={15} />
              </button>
            </div>
          </div>

          {metaParts.length > 0 && (
            <div
              className="tabular-nums"
              style={{
                fontSize: 12,
                lineHeight: '17px',
                color: 'var(--text-tertiary)',
              }}
            >
              {metaParts.join(' · ')}
            </div>
          )}
        </div>

        {/* Scrollable Content Ledger */}
        <div style={{ flex: 1, overflowY: 'auto', paddingBottom: 18 }}>
          {loading && !data ? (
            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="tiiny-skeleton" style={{ height: 12, width: '38%' }} />
              <div className="tiiny-skeleton" style={{ height: 54, width: '100%' }} />
              <div className="tiiny-skeleton" style={{ height: 12, width: '32%', marginTop: 8 }} />
              <div className="tiiny-skeleton" style={{ height: 48, width: '100%' }} />
            </div>
          ) : data ? (
            <>
              {/* 1. Role & Memory */}
              <section className="people-drawer-section">
                <div className="people-drawer-section-head">
                  <span className="people-drawer-section-title">
                    <Brain size={13} style={{ color: 'var(--text-tertiary)' }} />
                    <span>Role &amp; Memory</span>
                  </span>
                  {!addingNote && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      style={{ height: 22, padding: '0 6px', fontSize: 11.5, color: 'var(--text-secondary)', gap: 3 }}
                      onClick={() => setAddingNote(true)}
                    >
                      <Plus size={12} />
                      <span>Add note</span>
                    </button>
                  )}
                </div>

                {data.memories.length === 0 && !addingNote ? (
                  <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)', lineHeight: '18px' }}>
                    No saved context for {firstName} yet.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {data.memories.map((m) => (
                      <div key={m.id} className="people-drawer-memory-note">
                        <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <div style={{ fontSize: 13, lineHeight: '18.5px', color: 'var(--text-primary)' }}>
                            {m.content}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)', lineHeight: '15px' }}>
                            <span>{m.source === 'explicit' ? 'Manual note' : 'Auto-learned'}</span>
                            {m.evidenceQuote ? (
                              <span style={{ fontStyle: 'italic' }}>
                                {' '}
                                · “{m.evidenceQuote.slice(0, 68)}
                                {m.evidenceQuote.length > 68 ? '…' : ''}”
                              </span>
                            ) : null}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="icon-btn people-drawer-hover-action"
                          style={{ width: 22, height: 22, flexShrink: 0, color: 'var(--text-tertiary)' }}
                          title="Delete memory (won’t be re-learned)"
                          aria-label="Delete memory"
                          onClick={() => void handleDeleteMemory(m)}
                        >
                          <X size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {addingNote && (
                  <form onSubmit={handleAddNote} style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 2 }}>
                    <input
                      ref={noteInputRef}
                      className="input input-compact"
                      style={{ height: 32, fontSize: 12.5 }}
                      placeholder={`Role, team, or context for ${firstName}…`}
                      value={noteInput}
                      onChange={(e) => setNoteInput(e.target.value)}
                    />
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        style={{ height: 26 }}
                        onClick={() => {
                          setAddingNote(false);
                          setNoteInput('');
                        }}
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="btn btn-solid btn-xs"
                        style={{ height: 26 }}
                        disabled={savingNote || !noteInput.trim()}
                      >
                        {savingNote ? 'Saving…' : 'Save note'}
                      </button>
                    </div>
                  </form>
                )}
              </section>

              {/* 2. Open Follow-ups */}
              <section className="people-drawer-section">
                <div className="people-drawer-section-head">
                  <span className="people-drawer-section-title">
                    <Clock size={13} style={{ color: 'var(--text-tertiary)' }} />
                    <span>Open Follow-ups</span>
                  </span>
                  <span className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                    {data.commitments.length}
                  </span>
                </div>

                {data.commitments.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
                    All caught up with {firstName}.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {data.commitments.map((c) => (
                      <div key={c.id} className="people-drawer-row" style={{ alignItems: 'flex-start' }}>
                        <button
                          type="button"
                          onClick={() => {
                            onOpenThread(c.threadId);
                            onClose();
                          }}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            border: 'none',
                            background: 'transparent',
                            padding: 0,
                            textAlign: 'left',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: 9,
                          }}
                        >
                          <span
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 99,
                              marginTop: 6,
                              flexShrink: 0,
                              background: c.isOverdue
                                ? 'var(--state-error)'
                                : c.direction === 'made_by_me'
                                  ? 'var(--blue)'
                                  : 'var(--state-warning)',
                            }}
                          />
                          <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <span style={{ fontSize: 13, lineHeight: '18.5px', color: 'var(--text-primary)' }}>
                              {c.summary}
                            </span>
                            <span style={{ fontSize: 11.5, color: c.isOverdue ? 'var(--state-error)' : 'var(--text-tertiary)' }}>
                              {c.direction === 'made_by_me' ? 'You owe' : 'Waiting on them'}
                              {c.isOverdue
                                ? ` · ${c.daysOverdue}d overdue`
                                : c.dueLabel || c.dueDate
                                  ? ` · Due ${c.dueLabel || c.dueDate}`
                                  : ''}
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          style={{
                            width: 24,
                            height: 24,
                            borderRadius: 'var(--radius-full)',
                            border: '1px solid var(--border-subtle)',
                            flexShrink: 0,
                            color: 'var(--text-tertiary)',
                          }}
                          title="Mark follow-up done"
                          aria-label="Mark follow-up done"
                          onClick={() => void handleCompleteCommitment(c.id)}
                        >
                          <Check size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* 3. Shared Files */}
              <section className="people-drawer-section">
                <div className="people-drawer-section-head">
                  <span className="people-drawer-section-title">
                    <FileText size={13} style={{ color: 'var(--text-tertiary)' }} />
                    <span>Shared Files</span>
                  </span>
                  <span className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                    {data.attachments.length}
                  </span>
                </div>

                {data.attachments.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>No shared files yet.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {data.attachments.map((att) => {
                      const badge = getFileBadgeMeta(att.filename, att.contentType);
                      return (
                        <div key={att.id} className="people-drawer-row" style={{ alignItems: 'center' }}>
                          <button
                            type="button"
                            onClick={() => {
                              onOpenThread(att.threadId);
                              onClose();
                            }}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              border: 'none',
                              background: 'transparent',
                              padding: 0,
                              textAlign: 'left',
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                            }}
                          >
                            <span className={`people-drawer-file-badge ${badge.kind}`}>{badge.label}</span>
                            <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                              <span
                                style={{
                                  fontSize: 13,
                                  fontWeight: 520,
                                  color: 'var(--text-primary)',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                                title={att.filename}
                              >
                                {att.filename}
                              </span>
                              <span className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                                {formatBytes(att.size)} · {formatShortDate(att.createdAt)}
                              </span>
                            </span>
                          </button>
                          <a
                            href={att.downloadUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="icon-btn"
                            style={{ width: 26, height: 26, flexShrink: 0, color: 'var(--text-tertiary)' }}
                            title="Download file"
                            aria-label={`Download ${att.filename}`}
                          >
                            <Download size={13} />
                          </a>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* 4. Recent Conversations */}
              <section className="people-drawer-section">
                <div className="people-drawer-section-head">
                  <span className="people-drawer-section-title">
                    <Mail size={13} style={{ color: 'var(--text-tertiary)' }} />
                    <span>Recent Conversations</span>
                  </span>
                  <span className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                    {data.recentThreads.length}
                  </span>
                </div>

                {data.recentThreads.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>No conversations found.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {data.recentThreads.map((t) => {
                      const isCurrent = currentThreadId === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          className={`people-drawer-row ${isCurrent ? 'is-current' : ''}`}
                          onClick={() => {
                            onOpenThread(t.id);
                            onClose();
                          }}
                          style={{ flexDirection: 'column', gap: 2, paddingLeft: isCurrent ? 13 : 10 }}
                        >
                          <div style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                                minWidth: 0,
                                fontSize: 13,
                                fontWeight: t.isUnread ? 620 : 520,
                                color: 'var(--text-primary)',
                              }}
                            >
                              {t.isUnread && (
                                <span
                                  style={{
                                    width: 6,
                                    height: 6,
                                    borderRadius: 99,
                                    background: 'var(--blue)',
                                    flexShrink: 0,
                                  }}
                                />
                              )}
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {t.subject || '(No subject)'}
                              </span>
                            </span>
                            <span
                              className="tabular-nums"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                                fontSize: 11.5,
                                color: 'var(--text-tertiary)',
                                flexShrink: 0,
                              }}
                            >
                              <span>{formatShortDate(t.lastMessageAt)}</span>
                              <ArrowUpRight size={11} style={{ opacity: 0.6 }} />
                            </span>
                          </div>
                          {t.snippet && (
                            <div
                              style={{
                                width: '100%',
                                fontSize: 12,
                                lineHeight: '17px',
                                color: 'var(--text-tertiary)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {t.snippet}
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          ) : null}
        </div>
      </aside>
    </div>
  );
};
