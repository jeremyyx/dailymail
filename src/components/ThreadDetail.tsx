import React, { useEffect, useRef, useState } from 'react';
import {
  AlignLeft,
  Archive,
  BellOff,
  Calendar,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileSearch,
  Forward,
  GitCompare,
  Mail,
  MailWarning,
  Paperclip,
  RefreshCw,
  ReplyAll,
  ShieldAlert,
  Square,
  Star,
  Tag,
  Trash2,
  UserCheck,
  Video,
  X,
} from 'lucide-react';
import { api } from '../api';
import type {
  ActionItem,
  AttachmentDiffReport,
  CommitmentItem,
  ContractRedFlagReport,
  MailAttachment,
  MailMessage,
  MailThread,
  ThreadLabel,
} from '../types';
import { ComposerPanel, type ComposerMode } from './ComposerPanel';
import { EmailBody } from './EmailBody';
import { MarkdownText, renderInlineMarkdown } from './MarkdownText';

interface Props {
  thread: MailThread | null;
  messages: MailMessage[];
  accountEmail: string;
  internalDomains: string[];
  undoSendSeconds: number;
  labels: ThreadLabel[];
  onToggleThreadLabel: (threadId: string, labelId: string, attach: boolean) => Promise<void>;
  onCreateLabel: (name: string, color: string) => Promise<void>;
  loading: boolean;
  onUpdateThread: (thread: MailThread) => void;
  onMessagesUpdated: (messages: MailMessage[]) => void;
  onQueuedSend: (scheduledId: string, recipientLabel: string, isScheduledLater: boolean) => void;
  onArchive: (threadId: string) => void;
  onTrash: (threadId: string) => void;
  onSpam: (threadId: string) => void;
  onSnooze: (threadId: string, snoozedUntil: string | null) => void;
  onToast: (msg: string, actionLabel?: string, onAction?: () => void) => void;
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

function getSnoozeOptions(): Array<{ label: string; iso: string }> {
  const now = new Date();
  const laterToday = new Date(now.getTime() + 3 * 3600 * 1000);
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);

  const weekend = new Date(now);
  const daysToSat = ((6 - now.getDay() + 7) % 7) || 7;
  weekend.setDate(now.getDate() + daysToSat);
  weekend.setHours(10, 0, 0, 0);

  const nextWeek = new Date(now);
  const daysToMon = ((8 - now.getDay()) % 7) || 7;
  nextWeek.setDate(now.getDate() + daysToMon);
  nextWeek.setHours(9, 0, 0, 0);

  return [
    { label: 'Later today (+3h)', iso: laterToday.toISOString() },
    { label: 'Tomorrow · 9:00 AM', iso: tomorrow.toISOString() },
    { label: 'This weekend · Sat 10 AM', iso: weekend.toISOString() },
    { label: 'Next week · Mon 9:00 AM', iso: nextWeek.toISOString() },
  ];
}

export const ThreadDetail: React.FC<Props> = ({
  thread,
  messages,
  accountEmail,
  internalDomains,
  undoSendSeconds,
  labels,
  onToggleThreadLabel,
  onCreateLabel,
  loading,
  onUpdateThread,
  onMessagesUpdated,
  onQueuedSend,
  onArchive,
  onTrash,
  onSpam,
  onSnooze,
  onToast,
}) => {
  const [briefOpen, setBriefOpen] = useState(true);
  const [triaging, setTriaging] = useState(false);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [customSnooze, setCustomSnooze] = useState('');
  const [senderMenuOpen, setSenderMenuOpen] = useState(false);
  const [labelsOpen, setLabelsOpen] = useState(false);
  const [quickLabelName, setQuickLabelName] = useState('');
  const [copiedOtp, setCopiedOtp] = useState(false);
  const [unsubscribing, setUnsubscribing] = useState(false);
  const [analyzingAttId, setAnalyzingAttId] = useState<string | null>(null);
  const [redFlagBusyId, setRedFlagBusyId] = useState<string | null>(null);
  const [diffBusy, setDiffBusy] = useState(false);
  const [diffBaseId, setDiffBaseId] = useState<string>('');
  const [diffCompareId, setDiffCompareId] = useState<string>('');
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffReport, setDiffReport] = useState<AttachmentDiffReport | null>(null);
  const [rsvpBusy, setRsvpBusy] = useState<string | null>(null);
  const [selectedSlotIdx, setSelectedSlotIdx] = useState(0);
  const [creatingEvent, setCreatingEvent] = useState(false);
  const [composerMode, setComposerMode] = useState<ComposerMode>('reply');
  const [modeNonce, setModeNonce] = useState(0);
  const [threadCommitments, setThreadCommitments] = useState<CommitmentItem[]>([]);
  const [nudgingCommitmentId, setNudgingCommitmentId] = useState<string | null>(null);
  const topBarRef = useRef<HTMLDivElement>(null);

  // Close sender / snooze popovers & load open commitments for this thread
  useEffect(() => {
    setSnoozeOpen(false);
    setSenderMenuOpen(false);
    setLabelsOpen(false);
    setCopiedOtp(false);
    setSelectedSlotIdx(0);
    setThreadCommitments([]);
    setDiffOpen(false);
    setDiffReport(null);
    if (!thread?.id) return;
    let alive = true;
    void api
      .getCommitments(thread.accountId, thread.id)
      .then((res) => {
        if (!alive) return;
        setThreadCommitments([...res.madeByMe, ...res.waitingOnThem]);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [thread?.id, thread?.accountId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSnoozeOpen(false);
        setSenderMenuOpen(false);
        setLabelsOpen(false);
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key.toLowerCase() === 'h' && !e.metaKey && !e.ctrlKey && !e.altKey && thread) {
        e.preventDefault();
        setSnoozeOpen((v) => !v);
        setSenderMenuOpen(false);
        setLabelsOpen(false);
      } else if (e.key.toLowerCase() === 'l' && !e.metaKey && !e.ctrlKey && !e.altKey && thread) {
        e.preventDefault();
        setLabelsOpen((v) => !v);
        setSnoozeOpen(false);
        setSenderMenuOpen(false);
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      if (topBarRef.current && !topBarRef.current.contains(e.target as Node)) {
        setSnoozeOpen(false);
        setSenderMenuOpen(false);
        setLabelsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [thread]);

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
          <div style={{ background: 'var(--fill-bg)', borderRadius: 'var(--radius-16)', padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="tiiny-skeleton" style={{ height: 12, width: '28%' }} />
            <div className="tiiny-skeleton" style={{ height: 12, width: '88%' }} />
            <div className="tiiny-skeleton" style={{ height: 12, width: '74%' }} />
          </div>
          <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-16)', padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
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
        <div style={{ font: 'var(--Label-regular)' }}>Use J / K to navigate, E to archive, R to reply, ⌘K to ask your inbox.</div>
      </div>
    );
  }

  const primarySender =
    [...messages].reverse().find((m) => !m.isFromMe)?.fromEmail ||
    thread.participants.find((p) => p.email.toLowerCase() !== accountEmail.toLowerCase())?.email ||
    '';

  const unsubUrl = [...messages].reverse().find((m) => m.listUnsubscribe)?.listUnsubscribe || null;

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
      onToast('Updated AI summary');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not analyze thread');
    } finally {
      setTriaging(false);
    }
  };

  const handleSenderRule = async (opts: {
    forcedCategory?: 'priority' | 'fyi' | 'digest' | 'spam';
    isVip?: boolean;
    isMuted?: boolean;
    label: string;
  }) => {
    if (!primarySender) return;
    setSenderMenuOpen(false);
    try {
      await api.saveSenderPreference({
        emailOrDomain: primarySender,
        matchType: 'email',
        forcedCategory: opts.forcedCategory || null,
        isVip: Boolean(opts.isVip),
        isMuted: Boolean(opts.isMuted),
        applyExisting: true,
      });
      const refreshed = await api.getThread(thread.id);
      onUpdateThread(refreshed.thread);
      onToast(`${opts.label} (${primarySender})`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save sender preference');
    }
  };

  const handleUnsubscribe = async () => {
    setUnsubscribing(true);
    try {
      const res = await api.unsubscribeThread(thread.id, true);
      onUpdateThread(res.thread);
      if (res.url && !res.oneClickAttempted && /^https?:\/\//i.test(res.url)) {
        window.open(res.url, '_blank', 'noopener,noreferrer');
      }
      onToast('Unsubscribed & muted sender');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unsubscribe failed');
    } finally {
      setUnsubscribing(false);
    }
  };

  const handleAnalyzeAttachment = async (att: MailAttachment) => {
    setAnalyzingAttId(att.id);
    try {
      const res = await api.analyzeAttachment(att.id);
      onMessagesUpdated(
        messages.map((m) => ({
          ...m,
          attachments: m.attachments.map((a) => (a.id === att.id ? res.attachment : a)),
        }))
      );
      onToast(`Analyzed ${att.filename}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not analyze attachment');
    } finally {
      setAnalyzingAttId(null);
    }
  };

  const handleRedFlagCheck = async (att: MailAttachment) => {
    setRedFlagBusyId(att.id);
    try {
      const res = await api.redFlagAttachment(att.id, Boolean(att.redFlags));
      onMessagesUpdated(
        messages.map((m) => ({
          ...m,
          attachments: m.attachments.map((a) => (a.id === att.id ? res.attachment : a)),
        }))
      );
      onToast(`Red-flag check complete (${res.report.overallRisk.toUpperCase()} risk · ${res.report.redFlags.length} flags)`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Red-flag check failed');
    } finally {
      setRedFlagBusyId(null);
    }
  };

  const allThreadAttachments = messages.flatMap((m) => m.attachments.filter((a) => Boolean(a.downloadUrl)));

  const handleRunDiff = async () => {
    if (!diffBaseId || !diffCompareId || diffBaseId === diffCompareId) {
      onToast('Select two different attachments to compare');
      return;
    }
    setDiffBusy(true);
    try {
      const res = await api.diffAttachments(diffBaseId, diffCompareId);
      setDiffReport(res.diff);
      onToast(`Compared versions — ${res.diff.changes.length} material changes found`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not compare documents');
    } finally {
      setDiffBusy(false);
    }
  };

  const handleRsvp = async (messageId: string, status: 'accepted' | 'tentative' | 'declined') => {
    setRsvpBusy(`${messageId}-${status}`);
    try {
      const res = await api.rsvpThread(thread.id, messageId, status);
      onUpdateThread(res.thread);
      onMessagesUpdated(res.messages);
      onToast(`Invitation ${status}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'RSVP failed');
    } finally {
      setRsvpBusy(null);
    }
  };

  const categoryLabel: Record<string, { label: string; cls: string }> = {
    priority: { label: 'Priority', cls: 'pill-blue' },
    waiting: { label: 'Waiting', cls: 'pill-orange' },
    fyi: { label: 'FYI', cls: 'pill-teal' },
    digest: { label: 'Digest', cls: 'pill-neutral' },
  };
  const cat = !thread.aiTriaged
    ? { label: 'New', cls: 'pill-neutral' }
    : categoryLabel[thread.aiCategory] || categoryLabel.priority;

  return (
    <div className="thread-reader-col">
      {/* Top Action Bar */}
      <div
        ref={topBarRef}
        className="chrome-bar"
        style={{
          minHeight: 48,
          padding: '8px 20px',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
          position: 'relative',
          zIndex: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: '1 1 180px', flexWrap: 'wrap', position: 'relative' }}>
          <button
            type="button"
            className={`pill ${cat.cls}`}
            style={{ border: 'none', cursor: 'pointer' }}
            onClick={() => setSenderMenuOpen((v) => !v)}
            title="Change category or set VIP / Mute guardrail for this sender"
          >
            <span>{cat.label}</span>
            <ChevronDown size={10} />
          </button>

          {thread.aiUrgency === 'high' && <span className="pill pill-orange">Urgent</span>}
          {thread.snoozedUntil && (
            <span className="pill pill-purple">
              <Clock size={10} />
              Snoozed until {formatFullDate(thread.snoozedUntil)}
            </span>
          )}
          {thread.otpCode && (
            <button
              type="button"
              className="chip-btn emphasis"
              style={{ height: 22, fontSize: 11, fontFamily: 'var(--font-family-code)', gap: 4 }}
              onClick={() => {
                void navigator.clipboard?.writeText(thread.otpCode!).catch(() => {});
                setCopiedOtp(true);
                onToast(`Copied verification code ${thread.otpCode}`);
                setTimeout(() => setCopiedOtp(false), 2200);
              }}
              title="One-click copy verification code"
            >
              {copiedOtp ? <Check size={11} /> : <Copy size={11} />}
              <span>{copiedOtp ? `Copied ${thread.otpCode}` : `Code ${thread.otpCode}`}</span>
            </button>
          )}
          {thread.labels.map((lbl) => (
            <span key={lbl.id} className="pill pill-neutral" style={{ gap: 4 }}>
              <span style={{ width: 6, height: 6, borderRadius: 99, background: lbl.color }} />
              <span>{lbl.name}</span>
            </span>
          ))}
          {thread.aiTags.slice(0, 2).map((tag) => (
            <span key={tag} className="pill pill-neutral">
              {tag}
            </span>
          ))}

          {/* Deterministic Sender Guardrail Menu */}
          {senderMenuOpen && primarySender && (
            <div
              className="popover-menu"
              style={{
                position: 'absolute',
                left: 0,
                top: 'calc(100% + 6px)',
                width: 264,
                zIndex: 80,
                transformOrigin: 'top left',
                padding: 5,
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
              }}
            >
              <div style={{ padding: '4px 8px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                Always remember: {primarySender}
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                style={{ justifyContent: 'flex-start', height: 30 }}
                onClick={() => handleSenderRule({ isVip: true, forcedCategory: 'priority', label: 'Marked VIP (Always Priority)' })}
              >
                <UserCheck size={13} style={{ color: 'var(--state-info)' }} />
                <span>Mark VIP (Always Priority)</span>
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                style={{ justifyContent: 'flex-start', height: 30 }}
                onClick={() => handleSenderRule({ forcedCategory: 'fyi', label: 'Always route to FYI' })}
              >
                <Mail size={13} />
                <span>Always route to FYI</span>
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                style={{ justifyContent: 'flex-start', height: 30 }}
                onClick={() => handleSenderRule({ forcedCategory: 'digest', label: 'Always route to Digests' })}
              >
                <Archive size={13} />
                <span>Always route to Digests</span>
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                style={{ justifyContent: 'flex-start', height: 30, color: 'var(--state-error)' }}
                onClick={() => handleSenderRule({ isMuted: true, forcedCategory: 'digest', label: 'Muted sender' })}
              >
                <BellOff size={13} />
                <span>Mute sender (auto-archive)</span>
              </button>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 3, flexWrap: 'wrap', justifyContent: 'flex-end', position: 'relative' }}>
          <button
            className="icon-btn"
            onClick={() => {
              setComposerMode('replyAll');
              setModeNonce((n) => n + 1);
            }}
            title="Reply all"
          >
            <ReplyAll size={15} />
          </button>
          <button
            className="icon-btn"
            onClick={() => {
              setComposerMode('forward');
              setModeNonce((n) => n + 1);
            }}
            title="Forward (F)"
          >
            <Forward size={15} />
          </button>

          {/* Custom Labels Picker */}
          <button
            className={`icon-btn ${labelsOpen || thread.labels.length > 0 ? 'active' : ''}`}
            onClick={() => {
              setLabelsOpen((v) => !v);
              setSnoozeOpen(false);
            }}
            title="Apply project labels"
          >
            <Tag size={15} />
          </button>

          {labelsOpen && (
            <div
              className="popover-menu"
              style={{
                position: 'absolute',
                right: 120,
                top: 'calc(100% + 6px)',
                width: 230,
                zIndex: 80,
                padding: 6,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div style={{ padding: '3px 8px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>
                Labels
              </div>
              {labels.map((lbl) => {
                const attached = thread.labels.some((x) => x.id === lbl.id);
                return (
                  <button
                    key={lbl.id}
                    type="button"
                    onClick={() => void onToggleThreadLabel(thread.id, lbl.id, !attached)}
                    style={{
                      width: '100%',
                      border: 'none',
                      background: attached ? 'var(--fill-hover)' : 'transparent',
                      borderRadius: 'var(--radius-8)',
                      padding: '6px 8px',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      font: 'var(--Body2)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                      <span style={{ width: 8, height: 8, borderRadius: 99, background: lbl.color }} />
                      <span>{lbl.name}</span>
                    </span>
                    {attached && <Check size={13} style={{ color: 'var(--state-info)' }} />}
                  </button>
                );
              })}
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!quickLabelName.trim()) return;
                  await onCreateLabel(quickLabelName.trim(), '#0088FF');
                  setQuickLabelName('');
                }}
                style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 6, display: 'flex', gap: 4 }}
              >
                <input
                  className="input input-compact"
                  style={{ height: 26, fontSize: 12 }}
                  placeholder="New label…"
                  value={quickLabelName}
                  onChange={(e) => setQuickLabelName(e.target.value)}
                />
                <button type="submit" className="btn btn-solid btn-xs" style={{ height: 26 }}>
                  Add
                </button>
              </form>
            </div>
          )}

          {/* Snooze button + popover */}
          <button
            className={`icon-btn ${snoozeOpen || thread.snoozedUntil ? 'active' : ''}`}
            onClick={() => setSnoozeOpen((v) => !v)}
            title="Snooze (H)"
          >
            <Clock size={15} />
          </button>

          {snoozeOpen && (
            <div
              className="popover-menu"
              style={{
                position: 'absolute',
                right: 90,
                top: 'calc(100% + 6px)',
                width: 248,
                zIndex: 80,
                padding: 6,
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
              }}
            >
              <div style={{ padding: '4px 8px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>
                Snooze until
              </div>
              {thread.snoozedUntil && (
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  style={{ justifyContent: 'flex-start', height: 28, marginBottom: 4 }}
                  onClick={() => {
                    setSnoozeOpen(false);
                    onSnooze(thread.id, null);
                  }}
                >
                  Unsnooze now
                </button>
              )}
              {getSnoozeOptions().map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => {
                    setSnoozeOpen(false);
                    onSnooze(thread.id, opt.iso);
                  }}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    border: 'none',
                    background: 'transparent',
                    borderRadius: 'var(--radius-8)',
                    padding: '7px 8px',
                    cursor: 'pointer',
                    font: 'var(--Body2)',
                    color: 'var(--text-primary)',
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--fill-hover)')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  {opt.label}
                </button>
              ))}
              <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 6, marginTop: 2, display: 'flex', gap: 4 }}>
                <input
                  type="datetime-local"
                  className="input input-compact"
                  style={{ fontSize: 11, height: 28 }}
                  value={customSnooze}
                  onChange={(e) => setCustomSnooze(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-solid btn-xs"
                  style={{ height: 28 }}
                  disabled={!customSnooze}
                  onClick={() => {
                    if (!customSnooze) return;
                    setSnoozeOpen(false);
                    onSnooze(thread.id, new Date(customSnooze).toISOString());
                  }}
                >
                  Set
                </button>
              </div>
            </div>
          )}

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
          <button className="icon-btn" onClick={() => onSpam(thread.id)} title={thread.isSpam ? 'Not spam' : 'Report spam'}>
            <ShieldAlert size={15} />
          </button>
          <button className="icon-btn" onClick={() => onTrash(thread.id)} title={thread.isTrashed ? 'Restore from trash' : 'Move to trash'}>
            <Trash2 size={15} />
          </button>
          <button
            className="btn btn-secondary btn-xs"
            style={{ height: 28, padding: '0 10px', marginLeft: 2 }}
            onClick={() => onArchive(thread.id)}
            title="Archive (E)"
          >
            <Archive size={13} />
            <span>{thread.isArchived ? 'Move to inbox' : 'Archive'}</span>
          </button>
        </div>
      </div>

      {/* Scrollable Thread Content */}
      <div style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', padding: '22px 26px 28px 26px' }}>
        <div style={{ maxWidth: 748, width: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
          {/* Subject */}
          <h1
            style={{
              fontSize: 20,
              lineHeight: '27px',
              fontWeight: 650,
              letterSpacing: '-0.026em',
              color: 'var(--text-primary)',
              margin: '0 0 2px 0',
            }}
          >
            {thread.subject}
          </h1>

          {/* Open Commitment Radar Strip for this thread */}
          {threadCommitments.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {threadCommitments.map((cmt) => {
                const isWaiting = cmt.direction === 'waiting_on_them';
                const busy = nudgingCommitmentId === cmt.id;
                return (
                  <div
                    key={cmt.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      flexWrap: 'wrap',
                      padding: '9px 13px',
                      borderRadius: 'var(--radius-12)',
                      background: cmt.isOverdue ? 'var(--red-10)' : 'var(--fill-container)',
                      border: `1px solid ${cmt.isOverdue ? 'rgba(229, 72, 77, 0.25)' : 'var(--border-default)'}`,
                      boxShadow: cmt.isOverdue ? 'none' : 'var(--shadow-xs)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1, flexWrap: 'wrap' }}>
                      <span className={`pill ${isWaiting ? 'pill-orange' : 'pill-blue'}`}>
                        {isWaiting ? 'Waiting on them' : 'Promise I made'}
                      </span>
                      {cmt.isOverdue && (
                        <span className="pill pill-red tabular-nums">Overdue {cmt.daysOverdue}d</span>
                      )}
                      <span style={{ fontSize: 13, fontWeight: 540, color: 'var(--text-primary)' }}>
                        {cmt.summary}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="btn btn-outline btn-xs"
                        style={{ height: 24 }}
                        disabled={busy}
                        onClick={async () => {
                          setNudgingCommitmentId(cmt.id);
                          try {
                            const res = await api.nudgeCommitment(cmt.id, 'gentle');
                            onUpdateThread({ ...thread, aiDraft: res.draft });
                            onToast(isWaiting ? 'Gentle nudge draft ready below' : 'Follow-through draft ready below');
                          } catch (err) {
                            onToast(err instanceof Error ? err.message : 'Could not draft follow-up');
                          } finally {
                            setNudgingCommitmentId(null);
                          }
                        }}
                      >
                        <span>{busy ? 'Drafting…' : isWaiting ? 'Gentle nudge' : 'Draft update'}</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        style={{ height: 24 }}
                        onClick={() => {
                          setThreadCommitments((prev) => prev.filter((x) => x.id !== cmt.id));
                          void api.updateCommitment(cmt.id, { status: 'done' }).catch(() => {});
                          onToast('Commitment marked done');
                        }}
                      >
                        <Check size={12} />
                        <span>Done</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* One-Click Unsubscribe Banner (RFC 8058) */}
          {unsubUrl && !thread.unsubscribed && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '9px 14px',
                borderRadius: 'var(--radius-12)',
                background: 'var(--fill-bg)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, font: 'var(--Label-regular)', color: 'var(--text-secondary)' }}>
                <MailWarning size={14} />
                <span>This looks like a mailing list or automated newsletter.</span>
              </div>
              <button
                type="button"
                className="btn btn-outline btn-xs"
                onClick={handleUnsubscribe}
                disabled={unsubscribing}
              >
                {unsubscribing ? 'Unsubscribing…' : 'Unsubscribe & mute'}
              </button>
            </div>
          )}

          {/* AI Thread Brief Card */}
          {(thread.aiTriaged || thread.aiBrief.length > 0 || thread.aiActionItems.length > 0) && (
            <div
              style={{
                background: 'var(--fill-bg)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-12)',
                padding: '11px 14px',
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
                  <AlignLeft size={13} style={{ color: 'var(--icon-secondary)' }} />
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
                          {renderInlineMarkdown(bullet)}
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

          {/* Proactive Instant Event Card (detected meeting/scheduling intent) */}
          {thread.aiSuggestedEvent && (
            <div
              style={{
                background: thread.aiSuggestedEvent.createdEventId ? 'var(--green-10)' : 'var(--fill-container)',
                border: `1px solid ${thread.aiSuggestedEvent.createdEventId ? 'rgba(24, 152, 90, 0.25)' : 'var(--border-default)'}`,
                boxShadow: thread.aiSuggestedEvent.createdEventId ? 'none' : 'var(--shadow-card)',
                borderRadius: 'var(--radius-12)',
                padding: '12px 15px',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: 'var(--radius-8)',
                      background: thread.aiSuggestedEvent.createdEventId ? 'var(--state-success)' : 'var(--blue-05)',
                      color: thread.aiSuggestedEvent.createdEventId ? '#fff' : 'var(--state-info)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {thread.aiSuggestedEvent.createdEventId ? <Check size={14} strokeWidth={2.5} /> : <Calendar size={14} />}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ font: 'var(--Title2-Emphasized)', color: 'var(--text-primary)' }}>
                        {thread.aiSuggestedEvent.title}
                      </span>
                      <span className="pill pill-neutral" style={{ height: 18, fontSize: 10.5 }}>
                        {thread.aiSuggestedEvent.durationMin}m
                      </span>
                      <span
                        className={`pill ${thread.aiSuggestedEvent.createdEventId ? 'pill-green' : 'pill-blue'}`}
                        style={{ height: 18, fontSize: 10.5 }}
                      >
                        {thread.aiSuggestedEvent.createdEventId
                          ? thread.aiSuggestedEvent.createdProvider === 'google'
                            ? 'Added to Google Calendar'
                            : thread.aiSuggestedEvent.createdProvider === 'outlook'
                              ? 'Added to Outlook Calendar'
                              : 'Added to Daily Mail Calendar'
                          : 'Instant Event'}
                      </span>
                    </div>
                    <div style={{ font: 'var(--Label-regular)', color: 'var(--text-secondary)', marginTop: 2 }}>
                      {thread.aiSuggestedEvent.attendees.length > 0
                        ? `With ${thread.aiSuggestedEvent.attendees.map((a) => a.name || a.email).join(', ')}`
                        : 'Suggested from email scheduling intent'}
                      {thread.aiSuggestedEvent.preferredTimeHint
                        ? ` · Mentioned: ${thread.aiSuggestedEvent.preferredTimeHint}`
                        : ''}
                    </div>
                  </div>
                </div>

                {!thread.aiSuggestedEvent.createdEventId && (
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 24, height: 24 }}
                    title="Dismiss suggested event"
                    onClick={async () => {
                      await api.dismissSuggestedEvent(thread.id).catch(() => {});
                      onUpdateThread({ ...thread, aiSuggestedEvent: null });
                    }}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              {!thread.aiSuggestedEvent.createdEventId && thread.aiSuggestedEvent.proposedSlots.length > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {thread.aiSuggestedEvent.proposedSlots.map((slot, idx) => {
                      const active = selectedSlotIdx === idx;
                      return (
                        <button
                          key={slot.startIso}
                          type="button"
                          onClick={() => setSelectedSlotIdx(idx)}
                          className={`chip-btn ${active ? 'emphasis' : ''}`}
                          style={{
                            height: 26,
                            fontSize: 11.5,
                            fontWeight: active ? 600 : 500,
                            border: active ? '1.5px solid var(--state-info)' : undefined,
                          }}
                        >
                          <Clock size={11} />
                          <span>
                            {slot.dayLabel} · {slot.timeRange}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    className="btn btn-solid btn-xs"
                    style={{ height: 28, padding: '0 12px', flexShrink: 0 }}
                    disabled={creatingEvent}
                    onClick={async () => {
                      const ev = thread.aiSuggestedEvent;
                      if (!ev) return;
                      const slot = ev.proposedSlots[Math.min(selectedSlotIdx, ev.proposedSlots.length - 1)];
                      if (!slot) return;
                      setCreatingEvent(true);
                      try {
                        const res = await api.createInstantEvent({
                          threadId: thread.id,
                          accountId: thread.accountId,
                          title: ev.title,
                          startIso: slot.startIso,
                          endIso: slot.endIso,
                          location: ev.location || undefined,
                          attendees: ev.attendees,
                        });
                        if (res.suggestedEvent) {
                          onUpdateThread({ ...thread, aiSuggestedEvent: res.suggestedEvent });
                        }
                        if (res.provider === 'google') {
                          onToast(`Created "${ev.title}" on Google Calendar & invited attendees`);
                        } else if (res.provider === 'outlook') {
                          onToast(`Created "${ev.title}" on Outlook Calendar & invited attendees`);
                        } else {
                          onToast(res.fallbackReason || `Added "${ev.title}" to Daily Mail Calendar`);
                        }
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : 'Could not create calendar event');
                      } finally {
                        setCreatingEvent(false);
                      }
                    }}
                  >
                    <Calendar size={12} />
                    <span>{creatingEvent ? 'Creating…' : 'Create event'}</span>
                  </button>
                </div>
              )}

              {thread.aiSuggestedEvent.createdEventId && thread.aiSuggestedEvent.createdStartIso && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <span style={{ font: 'var(--Label-Emphasized)', color: 'var(--state-success)' }}>
                    Scheduled for{' '}
                    {new Date(thread.aiSuggestedEvent.createdStartIso).toLocaleString('en-US', {
                      weekday: 'short',
                      month: 'short',
                      day: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                    })}
                  </span>
                  <button
                    type="button"
                    className="btn btn-outline btn-xs"
                    onClick={() => {
                      setComposerMode('reply');
                      setModeNonce((n) => n + 1);
                    }}
                  >
                    <span>Confirm in reply</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Local Document Version Diff Card */}
          {diffOpen && allThreadAttachments.length >= 2 && (
            <div
              style={{
                background: 'var(--fill-container)',
                border: '1px solid var(--border-default)',
                boxShadow: 'var(--shadow-card)',
                borderRadius: 'var(--radius-12)',
                padding: '12px 14px',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <GitCompare size={14} style={{ color: 'var(--state-info)' }} />
                  <span style={{ font: 'var(--Title2-Emphasized)' }}>Compare document versions (100% Local)</span>
                </div>
                <button type="button" className="icon-btn" style={{ width: 22, height: 22 }} onClick={() => setDiffOpen(false)}>
                  <X size={13} />
                </button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <select
                  className="input input-compact"
                  style={{ flex: '1 1 180px', height: 28, fontSize: 12 }}
                  value={diffBaseId}
                  onChange={(e) => setDiffBaseId(e.target.value)}
                >
                  {allThreadAttachments.map((a) => (
                    <option key={a.id} value={a.id}>
                      Base (v1): {a.filename}
                    </option>
                  ))}
                </select>
                <span style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>→</span>
                <select
                  className="input input-compact"
                  style={{ flex: '1 1 180px', height: 28, fontSize: 12 }}
                  value={diffCompareId}
                  onChange={(e) => setDiffCompareId(e.target.value)}
                >
                  {allThreadAttachments.map((a) => (
                    <option key={a.id} value={a.id}>
                      Revised (v2): {a.filename}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-solid btn-xs"
                  style={{ height: 28 }}
                  disabled={diffBusy || !diffBaseId || !diffCompareId || diffBaseId === diffCompareId}
                  onClick={() => void handleRunDiff()}
                >
                  {diffBusy ? <RefreshCw size={11} className="spin" /> : <GitCompare size={11} />}
                  <span>{diffBusy ? 'Comparing…' : 'Run diff'}</span>
                </button>
              </div>

              {diffReport && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 4, borderTop: '1px solid var(--border-subtle)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span
                      className={`pill ${
                        diffReport.overallImpact === 'riskier'
                          ? 'pill-red'
                          : diffReport.overallImpact === 'favorable'
                            ? 'pill-green'
                            : 'pill-neutral'
                      }`}
                    >
                      {diffReport.overallImpact.toUpperCase()}
                    </span>
                    <span style={{ font: 'var(--Body2)', color: 'var(--text-primary)' }}>{diffReport.summary}</span>
                  </div>
                  {diffReport.changes.map((ch, idx) => (
                    <div
                      key={idx}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 'var(--radius-8)',
                        background: 'var(--fill-bg)',
                        border: '1px solid var(--border-subtle)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span className={`pill ${ch.severity === 'high' ? 'pill-red' : ch.severity === 'medium' ? 'pill-orange' : 'pill-neutral'}`}>
                          {ch.severity.toUpperCase()}
                        </span>
                        <span style={{ font: 'var(--Label-Emphasized)' }}>{ch.section}</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        <span style={{ color: 'var(--state-error)', textDecoration: 'line-through', marginRight: 8 }}>{ch.before}</span>
                        <span style={{ color: 'var(--state-success)', fontWeight: 550 }}>{ch.after}</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{ch.impact}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Message List */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {messages.map((m) => (
              <article
                key={m.id}
                style={{
                  background: m.isFromMe ? 'var(--fill-bg)' : 'var(--fill-container)',
                  border: '1px solid var(--border-default)',
                  boxShadow: m.isFromMe ? 'none' : 'var(--shadow-xs)',
                  borderRadius: 'var(--radius-12)',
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
                        width: 28,
                        height: 28,
                        borderRadius: 'var(--radius-full)',
                        background: m.isFromMe ? 'var(--fill-primary)' : 'var(--fill-bg)',
                        color: m.isFromMe ? 'var(--text-primary-inverse)' : 'var(--text-primary)',
                        border: m.isFromMe ? 'none' : '1px solid var(--border-default)',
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
                        {m.cc.length > 0 ? ` · CC: ${m.cc.map((r) => r.name || r.email).join(', ')}` : ''}
                      </div>
                    </div>
                  </div>
                  <span
                    className="tabular-nums"
                    style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)', flexShrink: 0, whiteSpace: 'nowrap' }}
                  >
                    {formatFullDate(m.sentAt)}
                  </span>
                </div>

                {/* Native Calendar Invitation Card (.ics) */}
                {m.calendarInvite && (
                  <div
                    style={{
                      marginBottom: 14,
                      padding: '12px 14px',
                      borderRadius: 'var(--radius-12)',
                      background: 'var(--blue-05)',
                      border: '1px solid var(--blue-20)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                        <Calendar size={18} style={{ color: 'var(--state-info)', marginTop: 2, flexShrink: 0 }} />
                        <div>
                          <div style={{ font: 'var(--Title2-Emphasized)', color: 'var(--text-primary)' }}>
                            {m.calendarInvite.summary}
                          </div>
                          <div style={{ font: 'var(--Label-regular)', color: 'var(--text-secondary)' }}>
                            {formatFullDate(m.calendarInvite.start)}
                            {m.calendarInvite.end ? ` – ${formatFullDate(m.calendarInvite.end)}` : ''}
                            {m.calendarInvite.location ? ` · ${m.calendarInvite.location}` : ''}
                          </div>
                          {m.calendarInvite.attendees.length > 0 && (
                            <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)', marginTop: 2 }}>
                              Attendees: {m.calendarInvite.attendees.map((a) => a.name || a.email).slice(0, 4).join(', ')}
                              {m.calendarInvite.attendees.length > 4 ? ` +${m.calendarInvite.attendees.length - 4}` : ''}
                            </div>
                          )}
                        </div>
                      </div>

                      {m.calendarInvite.meetingUrl && (
                        <a
                          href={m.calendarInvite.meetingUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="btn btn-solid btn-xs"
                          style={{ textDecoration: 'none', height: 28, padding: '0 10px' }}
                        >
                          <Video size={12} />
                          <span>Join meeting</span>
                          <ExternalLink size={11} />
                        </a>
                      )}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)', marginRight: 4 }}>
                        Going?
                      </span>
                      {(
                        [
                          { id: 'accepted', label: 'Yes' },
                          { id: 'tentative', label: 'Maybe' },
                          { id: 'declined', label: 'No' },
                        ] as const
                      ).map((opt) => {
                        const isSelected = m.calendarInvite?.rsvpStatus === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            className={`btn btn-xs ${isSelected ? 'btn-solid' : 'btn-outline'}`}
                            disabled={rsvpBusy === `${m.id}-${opt.id}`}
                            onClick={() => handleRsvp(m.id, opt.id)}
                          >
                            {isSelected && <Check size={11} />}
                            <span>{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <EmailBody bodyText={m.bodyText} bodyHtml={m.bodyHtml} />

                {/* Downloadable Attachments + AI Vision/PDF Analysis */}
                {m.attachments.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border-subtle)' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {m.attachments.map((att) => {
                        const canAnalyze = Boolean(att.downloadUrl);
                        return (
                          <div
                            key={att.id}
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 6,
                              padding: '8px 10px',
                              borderRadius: 'var(--radius-10)',
                              background: 'var(--fill-bg)',
                              border: '1px solid var(--border-subtle)',
                              maxWidth: '100%',
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <Paperclip size={13} style={{ color: 'var(--icon-secondary)' }} />
                              <span style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-primary)' }}>
                                {att.filename}
                              </span>
                              <span style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                                ({formatBytes(att.size)})
                              </span>
                              {att.downloadUrl && (
                                <a
                                  href={`${att.downloadUrl}?download=1`}
                                  className="btn btn-ghost btn-xs"
                                  style={{ textDecoration: 'none', height: 22, padding: '0 6px' }}
                                  title="Download attachment"
                                >
                                  <Download size={12} />
                                  <span>Download</span>
                                </a>
                              )}
                              {canAnalyze && (
                                <>
                                  <button
                                    type="button"
                                    className="btn btn-outline btn-xs"
                                    style={{ height: 22, padding: '0 8px' }}
                                    disabled={analyzingAttId === att.id}
                                    onClick={() => handleAnalyzeAttachment(att)}
                                  >
                                    <FileSearch size={11} style={{ color: 'var(--icon-primary)' }} />
                                    <span>{analyzingAttId === att.id ? 'Reading…' : att.aiSummary ? 'Re-analyze' : 'AI summary'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-outline btn-xs"
                                    style={{ height: 22, padding: '0 8px' }}
                                    disabled={redFlagBusyId === att.id}
                                    onClick={() => void handleRedFlagCheck(att)}
                                    title="100% local contract & quote red-flag scan (auto-renewal, liability cap, payment terms)"
                                  >
                                    <ShieldAlert size={11} style={{ color: 'var(--state-warning)' }} />
                                    <span>{redFlagBusyId === att.id ? 'Scanning…' : att.redFlags ? 'Re-scan risks' : 'Red-flag check'}</span>
                                  </button>
                                  {allThreadAttachments.length >= 2 && (
                                    <button
                                      type="button"
                                      className="btn btn-ghost btn-xs"
                                      style={{ height: 22, padding: '0 7px' }}
                                      onClick={() => {
                                        const other = allThreadAttachments.find((x) => x.id !== att.id);
                                        setDiffBaseId(other?.id || att.id);
                                        setDiffCompareId(att.id);
                                        setDiffOpen(true);
                                      }}
                                      title="Compare two attachment versions in this thread"
                                    >
                                      <GitCompare size={11} />
                                      <span>Diff</span>
                                    </button>
                                  )}
                                </>
                              )}
                            </div>

                            {att.aiSummary && (
                              <div
                                style={{
                                  background: 'var(--fill-input)',
                                  padding: '9px 12px',
                                  borderRadius: 'var(--radius-8)',
                                  border: '1px solid var(--border-subtle)',
                                }}
                              >
                                <MarkdownText content={att.aiSummary} compact />
                              </div>
                            )}

                            {/* Local Contract / Quote Red-Flag Audit Card */}
                            {att.redFlags && (
                              <div
                                style={{
                                  background: 'var(--fill-container)',
                                  padding: '10px 12px',
                                  borderRadius: 'var(--radius-10)',
                                  border: `1px solid ${
                                    att.redFlags.overallRisk === 'high'
                                      ? 'rgba(229, 72, 77, 0.35)'
                                      : att.redFlags.overallRisk === 'medium'
                                        ? 'rgba(217, 119, 6, 0.3)'
                                        : 'var(--border-default)'
                                  }`,
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 8,
                                }}
                              >
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                    <ShieldAlert
                                      size={13}
                                      style={{
                                        color:
                                          att.redFlags.overallRisk === 'high'
                                            ? 'var(--state-error)'
                                            : att.redFlags.overallRisk === 'medium'
                                              ? 'var(--state-warning)'
                                              : 'var(--state-success)',
                                      }}
                                    />
                                    <span style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-primary)' }}>
                                      Red-Flag Audit · {att.redFlags.documentType}
                                    </span>
                                    <span
                                      className={`pill ${
                                        att.redFlags.overallRisk === 'high'
                                          ? 'pill-red'
                                          : att.redFlags.overallRisk === 'medium'
                                            ? 'pill-orange'
                                            : 'pill-green'
                                      }`}
                                    >
                                      {att.redFlags.overallRisk.toUpperCase()} RISK
                                    </span>
                                  </div>
                                  <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                                    100% Local · {att.redFlags.parseMethod}
                                  </span>
                                </div>

                                <div style={{ font: 'var(--Body2)', color: 'var(--text-secondary)' }}>
                                  {att.redFlags.executiveSummary}
                                </div>

                                {att.redFlags.keyTerms.length > 0 && (
                                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                    {att.redFlags.keyTerms.map((kt, idx) => (
                                      <span
                                        key={idx}
                                        style={{
                                          fontSize: 11.5,
                                          padding: '3px 8px',
                                          borderRadius: 'var(--radius-6)',
                                          background: 'var(--fill-bg)',
                                          border: '1px solid var(--border-subtle)',
                                          color: 'var(--text-primary)',
                                        }}
                                      >
                                        <strong style={{ color: 'var(--text-tertiary)', fontWeight: 600 }}>{kt.label}:</strong>{' '}
                                        {kt.value}
                                      </span>
                                    ))}
                                  </div>
                                )}

                                {att.redFlags.redFlags.length > 0 && (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                    {att.redFlags.redFlags.map((rf, idx) => (
                                      <div
                                        key={idx}
                                        style={{
                                          padding: '8px 10px',
                                          borderRadius: 'var(--radius-8)',
                                          background: rf.severity === 'high' ? 'var(--red-10)' : 'var(--fill-bg)',
                                          border: '1px solid var(--border-subtle)',
                                          display: 'flex',
                                          flexDirection: 'column',
                                          gap: 3,
                                        }}
                                      >
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                          <span
                                            className={`pill ${
                                              rf.severity === 'high'
                                                ? 'pill-red'
                                                : rf.severity === 'medium'
                                                  ? 'pill-orange'
                                                  : 'pill-neutral'
                                            }`}
                                          >
                                            {rf.severity.toUpperCase()}
                                          </span>
                                          <span style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-primary)' }}>
                                            {rf.clause}
                                          </span>
                                        </div>
                                        {rf.excerpt && (
                                          <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)', fontStyle: 'italic' }}>
                                            “{rf.excerpt}”
                                          </div>
                                        )}
                                        <div style={{ font: 'var(--Body2)', color: 'var(--text-primary)' }}>{rf.risk}</div>
                                        {rf.suggestion && (
                                          <div style={{ fontSize: 12, color: 'var(--state-info)' }}>
                                            <strong>Suggested redline:</strong> {rf.suggestion}
                                          </div>
                                        )}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </article>
            ))}
          </div>
        </div>
      </div>

      {/* Pinned Bottom-Right Personal AI Reply Dock */}
      <div
        className="chrome-bar"
        style={{
          flexShrink: 0,
          padding: '10px 26px 13px 26px',
          borderTop: '1px solid var(--border-subtle)',
        }}
      >
        <div style={{ maxWidth: 748, width: '100%', margin: '0 auto' }}>
          <ComposerPanel
            thread={thread}
            messages={messages}
            accountEmail={accountEmail}
            internalDomains={internalDomains}
            undoSendSeconds={undoSendSeconds}
            initialMode={composerMode}
            modeTriggerNonce={modeNonce}
            onQueuedSend={onQueuedSend}
            onDraftChanged={onUpdateThread}
            onToast={onToast}
          />
        </div>
      </div>
    </div>
  );
};
