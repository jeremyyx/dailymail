import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Bold,
  ChevronDown,
  ChevronUp,
  Clock,
  Forward,
  Italic,
  List,
  Paperclip,
  RefreshCw,
  Reply,
  ReplyAll,
  Send,
  Slash,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { MailAttachment, MailMessage, MailThread, ReplySnippet } from '../types';
import { RecipientInput, type RecipientChip } from './RecipientInput';

export type ComposerMode = 'reply' | 'replyAll' | 'forward';

interface Props {
  thread: MailThread;
  messages: MailMessage[];
  accountEmail: string;
  undoSendSeconds: number;
  initialMode?: ComposerMode;
  modeTriggerNonce?: number;
  onQueuedSend: (scheduledId: string, recipientLabel: string, isScheduledLater: boolean) => void;
  onDraftChanged: (thread: MailThread) => void;
  onToast: (msg: string, actionLabel?: string, onAction?: () => void) => void;
}

function markdownToSimpleHtml(text: string): string {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const withInline = escaped
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>');
  const lines = withInline.split('\n');
  let html = '';
  let inList = false;
  for (const line of lines) {
    if (/^[-•]\s+/.test(line)) {
      if (!inList) {
        html += '<ul>';
        inList = true;
      }
      html += `<li>${line.replace(/^[-•]\s+/, '')}</li>`;
    } else {
      if (inList) {
        html += '</ul>';
        inList = false;
      }
      html += line ? `<p>${line}</p>` : '<br/>';
    }
  }
  if (inList) html += '</ul>';
  return html;
}

function getSchedulePresets(): Array<{ label: string; iso: string }> {
  const now = new Date();
  const laterToday = new Date(now.getTime() + 2 * 3600 * 1000);
  const tomorrowMorning = new Date(now);
  tomorrowMorning.setDate(now.getDate() + 1);
  tomorrowMorning.setHours(9, 0, 0, 0);

  const tomorrowAfternoon = new Date(now);
  tomorrowAfternoon.setDate(now.getDate() + 1);
  tomorrowAfternoon.setHours(14, 0, 0, 0);

  const nextMonday = new Date(now);
  const daysToMon = ((8 - now.getDay()) % 7) || 7;
  nextMonday.setDate(now.getDate() + daysToMon);
  nextMonday.setHours(9, 0, 0, 0);

  return [
    { label: 'In 2 hours', iso: laterToday.toISOString() },
    { label: 'Tomorrow · 9:00 AM', iso: tomorrowMorning.toISOString() },
    { label: 'Tomorrow · 2:00 PM', iso: tomorrowAfternoon.toISOString() },
    { label: 'Next Monday · 9:00 AM', iso: nextMonday.toISOString() },
  ];
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}

export const ComposerPanel: React.FC<Props> = ({
  thread,
  messages,
  accountEmail,
  undoSendSeconds,
  initialMode = 'reply',
  modeTriggerNonce = 0,
  onQueuedSend,
  onDraftChanged,
  onToast,
}) => {
  const [mode, setMode] = useState<ComposerMode>(initialMode);
  const [draft, setDraft] = useState(thread.aiDraft || '');
  const [shorthand, setShorthand] = useState('');
  const [expanded, setExpanded] = useState<boolean>(Boolean(thread.aiDraft));
  const [showRecipients, setShowRecipients] = useState<boolean>(false);
  const [toList, setToList] = useState<RecipientChip[]>([]);
  const [ccList, setCcList] = useState<RecipientChip[]>([]);
  const [bccList, setBccList] = useState<RecipientChip[]>([]);
  const [showBcc, setShowBcc] = useState(false);

  const [attachments, setAttachments] = useState<MailAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [forgotAttWarning, setForgotAttWarning] = useState(false);

  const [snippets, setSnippets] = useState<ReplySnippet[]>([]);
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [customSchedule, setCustomSchedule] = useState('');
  const [remindDays, setRemindDays] = useState<number | null>(null);

  const [generating, setGenerating] = useState(false);
  const [sending, setSending] = useState(false);
  const [draftSavedHint, setDraftSavedHint] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedDraftRef = useRef<string>(thread.aiDraft || '');
  const composerRef = useRef<HTMLDivElement>(null);

  const myEmail = accountEmail.toLowerCase();

  const computeRecipientsForMode = (targetMode: ComposerMode) => {
    const latestOther = [...messages].reverse().find((m) => !m.isFromMe && m.fromEmail.toLowerCase() !== myEmail);
    const latestMsg = messages[messages.length - 1];
    const primaryRecipient = latestOther
      ? { name: latestOther.fromName, email: latestOther.fromEmail }
      : thread.participants.find((p) => p.email.toLowerCase() !== myEmail) || thread.participants[0];

    if (targetMode === 'forward') {
      return { to: [] as RecipientChip[], cc: [] as RecipientChip[] };
    }
    if (targetMode === 'replyAll') {
      const to = primaryRecipient ? [primaryRecipient] : [];
      const toSet = new Set([myEmail, ...to.map((r) => r.email.toLowerCase())]);
      const ccCandidates = [
        ...(latestMsg?.to || []),
        ...(latestMsg?.cc || []),
        ...thread.participants,
      ].filter((p) => {
        const e = p.email.toLowerCase();
        if (toSet.has(e)) return false;
        toSet.add(e);
        return true;
      });
      return { to, cc: ccCandidates };
    }
    return { to: primaryRecipient ? [primaryRecipient] : [], cc: [] as RecipientChip[] };
  };

  useEffect(() => {
    void api.getSnippets().then((r) => setSnippets(r.snippets)).catch(() => {});
  }, []);

  useEffect(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const initialDraft = thread.aiDraft || '';
    lastSavedDraftRef.current = initialDraft;
    setDraft(initialDraft);
    setShorthand('');
    setMode('reply');
    setExpanded(Boolean(initialDraft));
    setShowRecipients(false);
    setShowBcc(false);
    setBccList([]);
    setAttachments([]);
    setForgotAttWarning(false);
    setScheduleOpen(false);
    setSnippetsOpen(false);
    setRemindDays(null);
    const recips = computeRecipientsForMode('reply');
    setToList(recips.to);
    setCcList(recips.cc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread.id]);

  // Sync external AI draft updates (e.g. Refresh AI brief) without clobbering active mode/attachments
  useEffect(() => {
    const incoming = thread.aiDraft || '';
    if (incoming !== lastSavedDraftRef.current) {
      lastSavedDraftRef.current = incoming;
      if (mode !== 'forward') {
        setDraft(incoming);
      }
    }
  }, [thread.aiDraft, mode]);

  // Close popovers on outside click or Escape
  useEffect(() => {
    if (!snippetsOpen && !scheduleOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (composerRef.current && !composerRef.current.contains(e.target as Node)) {
        setSnippetsOpen(false);
        setScheduleOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSnippetsOpen(false);
        setScheduleOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [snippetsOpen, scheduleOpen]);

  // React to external Reply All / Forward triggers from ThreadDetail header
  useEffect(() => {
    if (modeTriggerNonce === 0) return;
    switchMode(initialMode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modeTriggerNonce]);

  const switchMode = (nextMode: ComposerMode) => {
    setMode(nextMode);
    setExpanded(true);
    const recips = computeRecipientsForMode(nextMode);
    setToList(recips.to);
    setCcList(recips.cc);
    setShowRecipients(nextMode === 'replyAll' || nextMode === 'forward');

    if (nextMode === 'forward') {
      const latest = messages[messages.length - 1];
      if (latest && !draft.includes('---------- Forwarded message ----------')) {
        const fwdBlock = [
          '',
          '---------- Forwarded message ----------',
          `From: ${latest.fromName} <${latest.fromEmail}>`,
          `Date: ${new Date(latest.sentAt).toLocaleString('en-US')}`,
          `Subject: ${latest.subject}`,
          '',
          latest.bodyText,
        ].join('\n');
        setDraft(fwdBlock);
        // Carry over downloadable attachments on Forward
        const downloadable = latest.attachments.filter((a) => Boolean(a.downloadUrl));
        if (downloadable.length > 0) setAttachments(downloadable);
      }
    }
    setTimeout(() => textareaRef.current?.focus(), 40);
  };

  // Debounced draft auto-save to SQLite (never lose typed text when switching threads)
  const handleDraftInput = (nextVal: string) => {
    setDraft(nextVal);
    setForgotAttWarning(false);
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    const targetThreadId = thread.id;
    saveTimerRef.current = setTimeout(() => {
      if (mode === 'forward') return;
      lastSavedDraftRef.current = nextVal;
      void api
        .updateThread(targetThreadId, { aiDraft: nextVal || null })
        .then((res) => {
          onDraftChanged(res.thread);
          setDraftSavedHint(true);
          setTimeout(() => setDraftSavedHint(false), 1400);
        })
        .catch(() => {});
    }, 750);
  };

  // Keyboard shortcut: press R to expand reply
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key.toLowerCase() === 'r' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setExpanded(true);
        setTimeout(() => textareaRef.current?.focus(), 40);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const recipientLabel = toList[0]?.name || toList[0]?.email || 'recipient';

  const handleGenerate = async (options: {
    intent?: string;
    shorthand?: string;
    tone?: 'shorter' | 'warmer' | 'more_formal' | 'direct';
  }) => {
    setExpanded(true);
    setGenerating(true);
    try {
      const res = await api.generateDraft(thread.id, {
        ...options,
        existingDraft: options.tone ? draft : undefined,
      });
      setDraft(res.draft);
      onDraftChanged(res.thread);
      if (options.shorthand) setShorthand('');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not generate draft');
    } finally {
      setGenerating(false);
    }
  };

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        const b64 = await readFileAsBase64(file);
        const res = await api.uploadAttachment({
          accountId: thread.accountId,
          filename: file.name,
          contentType: file.type || 'application/octet-stream',
          contentBase64: b64,
        });
        setAttachments((prev) => [...prev, res.attachment]);
        setForgotAttWarning(false);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Attachment upload failed');
    } finally {
      setUploading(false);
    }
  };

  const wrapSelection = (before: string, after = before) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = draft.slice(start, end) || 'text';
    const next = draft.slice(0, start) + before + selected + after + draft.slice(end);
    handleDraftInput(next);
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + before.length, start + before.length + selected.length);
    }, 10);
  };

  const insertSnippet = (content: string) => {
    const next = draft.trim() ? `${draft.trim()}\n\n${content}` : content;
    handleDraftInput(next);
    setSnippetsOpen(false);
    setTimeout(() => textareaRef.current?.focus(), 20);
  };

  const executeSend = async (sendAtIso?: string, bypassForgotCheck = false) => {
    if (!draft.trim()) return;
    if (toList.length === 0) {
      setShowRecipients(true);
      onToast('Please add at least one recipient');
      return;
    }

    // Smart "Forgot Attachment?" guard
    const mentionsAttachment = /\b(attached|attachment|attachments|enclosing|enclosed)\b|附件/i.test(draft);
    if (!bypassForgotCheck && mentionsAttachment && attachments.length === 0) {
      setForgotAttWarning(true);
      return;
    }

    setSending(true);
    setForgotAttWarning(false);
    setScheduleOpen(false);
    try {
      const subject =
        mode === 'forward'
          ? /^fwd?:/i.test(thread.subject)
            ? thread.subject
            : `Fwd: ${thread.subject}`
          : /^re:/i.test(thread.subject)
            ? thread.subject
            : `Re: ${thread.subject}`;
      const latestMsg = messages[messages.length - 1];
      const hasFormatting = /\*\*|\*|^[-•]\s+/m.test(draft);
      const bodyHtml = hasFormatting ? markdownToSimpleHtml(draft.trim()) : null;

      const res = await api.queueSend({
        accountId: thread.accountId,
        to: toList,
        cc: ccList,
        bcc: bccList,
        subject,
        bodyText: draft.trim(),
        bodyHtml,
        threadId: mode === 'forward' ? null : thread.id,
        inReplyTo: mode === 'forward' ? null : latestMsg?.messageIdHeader || null,
        attachmentIds: attachments.map((a) => a.id),
        sendAt: sendAtIso,
        undoSeconds: sendAtIso ? undefined : undoSendSeconds,
        remindIfNoReplyDays: remindDays,
      });

      setDraft('');
      setAttachments([]);
      setExpanded(false);
      onQueuedSend(res.scheduled.id, recipientLabel, Boolean(sendAtIso));
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to queue send');
    } finally {
      setSending(false);
    }
  };

  const handleDiscard = async () => {
    setDraft('');
    setAttachments([]);
    setExpanded(false);
    try {
      const res = await api.updateThread(thread.id, { aiDraft: null });
      onDraftChanged(res.thread);
    } catch {
      // ignore
    }
  };

  // Compact docked bar when minimized
  if (!expanded) {
    return (
      <div className="composer-card" style={{ boxShadow: 'var(--shadow-composer-lift)' }}>
        <div
          style={{
            padding: '8px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <button
            type="button"
            onClick={() => {
              setExpanded(true);
              setTimeout(() => textareaRef.current?.focus(), 40);
            }}
            style={{
              flex: '1 1 180px',
              minWidth: 0,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              background: 'transparent',
              border: 'none',
              padding: '4px 4px',
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <Sparkles size={15} style={{ color: 'var(--icon-emphasis)', flexShrink: 0 }} />
            <span style={{ font: 'var(--Title2-regular)', color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
              {draft ? 'Continue draft' : `Reply to ${recipientLabel}`}
            </span>
            {draft ? (
              <span className="pill pill-green" style={{ height: 18, fontSize: 11 }}>
                Draft saved
              </span>
            ) : (
              <span
                style={{
                  font: 'var(--Label-regular)',
                  color: 'var(--text-placeholder)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                Click or press R…
              </span>
            )}
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              style={{ height: 28 }}
              onClick={() => switchMode('replyAll')}
              title="Reply all"
            >
              <ReplyAll size={13} />
              <span>Reply all</span>
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              style={{ height: 28 }}
              onClick={() => switchMode('forward')}
              title="Forward"
            >
              <Forward size={13} />
              <span>Forward</span>
            </button>
            <button
              type="button"
              className="btn btn-solid btn-xs"
              style={{ height: 28, padding: '0 12px', borderRadius: 'var(--radius-10)' }}
              onClick={() => handleGenerate({})}
              disabled={generating}
            >
              <Sparkles size={12} />
              <span>{generating ? 'Drafting…' : 'Draft with AI'}</span>
            </button>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 28, height: 28 }}
              onClick={() => {
                setExpanded(true);
                setTimeout(() => textareaRef.current?.focus(), 40);
              }}
              title="Expand reply box (R)"
              aria-label="Expand reply box"
            >
              <ChevronUp size={15} />
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={composerRef} className="composer-card" style={{ position: 'relative' }}>
      {/* Header strip with Mode Switcher (Reply / Reply All / Forward) */}
      <div
        style={{
          padding: '8px 14px',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
          background: 'var(--fill-bg)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 200px', flexWrap: 'wrap' }}>
          <div className="segment-control" style={{ padding: 2 }}>
            {(
              [
                { id: 'reply', label: 'Reply', icon: <Reply size={12} /> },
                { id: 'replyAll', label: 'Reply all', icon: <ReplyAll size={12} /> },
                { id: 'forward', label: 'Forward', icon: <Forward size={12} /> },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                className={`segment-item ${mode === m.id ? 'selected' : ''}`}
                style={{ height: 24, padding: '0 8px' }}
                onClick={() => switchMode(m.id)}
              >
                {m.icon}
                <span>{m.label}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn btn-ghost btn-xs"
            style={{ color: 'var(--text-tertiary)', padding: '0 6px' }}
            onClick={() => setShowRecipients((v) => !v)}
          >
            {toList.length > 0 ? `To ${recipientLabel}${ccList.length > 0 ? ` +${ccList.length} CC` : ''}` : 'Add recipients'}
          </button>

          {draftSavedHint && (
            <span style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>Saved</span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0, marginLeft: 'auto' }}>
          <button
            className="btn btn-ghost btn-xs"
            onClick={() => handleGenerate({})}
            disabled={generating}
            title="Generate a fresh AI draft"
          >
            <RefreshCw size={12} className={generating ? 'spin' : ''} />
            <span>{generating ? 'Drafting…' : draft ? 'Regenerate' : 'Draft with AI'}</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 26, height: 26 }}
            onClick={() => setExpanded(false)}
            title="Minimize reply box"
            aria-label="Minimize reply box"
          >
            <ChevronDown size={15} />
          </button>
        </div>
      </div>

      {/* Editable To / CC / BCC section */}
      {(showRecipients || mode === 'forward' || mode === 'replyAll') && (
        <div
          style={{
            padding: '8px 14px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <div style={{ flex: 1 }}>
              <RecipientInput
                accountId={thread.accountId}
                label="To"
                value={toList}
                onChange={setToList}
                placeholder="Type a name or email…"
              />
            </div>
            {!showBcc && (
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => setShowBcc(true)}>
                BCC
              </button>
            )}
          </div>
          <RecipientInput
            accountId={thread.accountId}
            label="CC"
            value={ccList}
            onChange={setCcList}
            placeholder="Add CC…"
          />
          {showBcc && (
            <RecipientInput
              accountId={thread.accountId}
              label="BCC"
              value={bccList}
              onChange={setBccList}
              placeholder="Add BCC…"
            />
          )}
        </div>
      )}

      {/* Contextual Intent Chips */}
      {mode !== 'forward' && thread.aiIntentChips.length > 0 && (
        <div style={{ padding: '8px 14px 2px 14px', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {thread.aiIntentChips.map((chip) => (
            <button
              key={chip}
              className="chip-btn emphasis"
              onClick={() => handleGenerate({ intent: chip })}
              disabled={generating}
            >
              <Sparkles size={11} />
              <span>{chip}</span>
            </button>
          ))}
        </div>
      )}

      {/* Shorthand-to-email quick bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (shorthand.trim() && !generating) {
            void handleGenerate({ shorthand: shorthand.trim() });
          }
        }}
        style={{ padding: '8px 14px 0 14px', display: 'flex', alignItems: 'center', gap: 8 }}
      >
        <div style={{ position: 'relative', flex: 1 }}>
          <Wand2
            size={13}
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
            className="input input-compact"
            style={{ paddingLeft: 30, background: 'var(--fill-bg)', borderColor: 'transparent' }}
            placeholder="Tell your AI what to say… (e.g. “Thursday 2pm works, loop in Marcus”)"
            value={shorthand}
            onChange={(e) => setShorthand(e.target.value)}
            disabled={generating}
          />
        </div>
        {shorthand.trim() && (
          <button type="submit" className="btn btn-secondary btn-xs" style={{ height: 32 }} disabled={generating}>
            Expand
          </button>
        )}
      </form>

      {/* Main Editable Reply Body */}
      <div style={{ padding: '8px 14px' }}>
        <textarea
          ref={textareaRef}
          className="textarea"
          rows={4}
          style={{
            border: 'none',
            padding: 0,
            background: 'transparent',
            minHeight: 86,
            maxHeight: 220,
            resize: 'vertical',
            boxShadow: 'none',
          }}
          placeholder="Write your reply, pick an intent chip above, or type a quick instruction…"
          value={draft}
          onChange={(e) => handleDraftInput(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void executeSend();
            }
          }}
        />
      </div>

      {/* Attached files chips */}
      {attachments.length > 0 && (
        <div style={{ padding: '0 14px 8px 14px', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {attachments.map((att) => (
            <span
              key={att.id}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '3px 8px',
                borderRadius: 'var(--radius-8)',
                background: 'var(--fill-bg)',
                border: '1px solid var(--border-subtle)',
                font: 'var(--Label-regular)',
              }}
            >
              <Paperclip size={11} />
              <span>{att.filename}</span>
              <button
                type="button"
                onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                style={{ border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', color: 'var(--icon-secondary)', display: 'inline-flex' }}
              >
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Smart "Forgot Attachment?" inline guard */}
      {forgotAttWarning && (
        <div
          style={{
            margin: '0 14px 8px 14px',
            padding: '8px 12px',
            borderRadius: 'var(--radius-10)',
            background: 'var(--orange-10)',
            color: 'var(--state-warning)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
            font: 'var(--Label-Emphasized)',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangle size={14} />
            You mentioned an attachment, but no file is attached yet.
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn btn-outline btn-xs" onClick={() => fileInputRef.current?.click()}>
              Attach file
            </button>
            <button type="button" className="btn btn-solid btn-xs" onClick={() => executeSend(undefined, true)}>
              Send anyway
            </button>
          </div>
        </div>
      )}

      {/* Footer: Formatting, Snippets, Attachments, Tone adjusters, Reminder & Split Send */}
      <div
        style={{
          padding: '8px 14px',
          borderTop: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', position: 'relative' }}>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              void handleUploadFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            className="icon-btn"
            style={{ width: 28, height: 28 }}
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            title="Attach files"
          >
            <Paperclip size={14} className={uploading ? 'spin' : ''} />
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 28, height: 28 }}
            onClick={() => wrapSelection('**')}
            title="Bold"
          >
            <Bold size={13} />
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 28, height: 28 }}
            onClick={() => wrapSelection('*')}
            title="Italic"
          >
            <Italic size={13} />
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 28, height: 28 }}
            onClick={() => wrapSelection('- ', '')}
            title="Bullet list"
          >
            <List size={13} />
          </button>
          <button
            type="button"
            className={`icon-btn ${snippetsOpen ? 'active' : ''}`}
            style={{ width: 28, height: 28 }}
            onClick={() => setSnippetsOpen((v) => !v)}
            title="Insert snippet (/)"
          >
            <Slash size={13} />
          </button>

          {snippetsOpen && (
            <div
              style={{
                position: 'absolute',
                left: 0,
                bottom: 'calc(100% + 8px)',
                width: 260,
                zIndex: 70,
                background: 'var(--floating-glass-bg)',
                backdropFilter: 'blur(60px)',
                WebkitBackdropFilter: 'blur(60px)',
                borderRadius: 'var(--radius-12)',
                boxShadow: 'var(--shadow-dropdown)',
                padding: 5,
              }}
            >
              <div style={{ padding: '4px 8px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>
                Quick snippets
              </div>
              {snippets.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => insertSnippet(s.content)}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    border: 'none',
                    background: 'transparent',
                    borderRadius: 'var(--radius-8)',
                    padding: '6px 8px',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 1,
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--fill-hover)')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  <span style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-primary)' }}>
                    /{s.shortcut} · {s.title}
                  </span>
                  <span style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {s.content}
                  </span>
                </button>
              ))}
            </div>
          )}

          <span style={{ width: 1, height: 16, background: 'var(--border-default)', margin: '0 4px' }} />

          {(
            [
              { id: 'shorter', label: 'Shorter' },
              { id: 'warmer', label: 'Warmer' },
              { id: 'more_formal', label: 'Formal' },
              { id: 'direct', label: 'Direct' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              className="chip-btn"
              onClick={() => handleGenerate({ tone: t.id })}
              disabled={generating || !draft.trim()}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, position: 'relative' }}>
          <button
            type="button"
            className={`chip-btn ${remindDays ? 'emphasis' : ''}`}
            onClick={() => setRemindDays((d) => (d ? null : 3))}
            title="Surface reminder if recipient does not reply in 3 days"
          >
            <Bell size={11} />
            <span>{remindDays ? `Remind in ${remindDays}d` : 'Remind'}</span>
          </button>

          {draft && (
            <button className="icon-btn" style={{ width: 28, height: 28 }} onClick={handleDiscard} title="Discard draft">
              <Trash2 size={14} />
            </button>
          )}

          {/* Split Send + Schedule Send */}
          <div style={{ display: 'inline-flex', alignItems: 'center' }}>
            <button
              className="btn btn-solid btn-sm"
              style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0, paddingRight: 10 }}
              onClick={() => executeSend()}
              disabled={sending || !draft.trim()}
              title={`Send (${undoSendSeconds}s undo window · Cmd+Enter)`}
            >
              <Send size={13} />
              <span>{sending ? 'Sending…' : 'Send'}</span>
            </button>
            <button
              type="button"
              className="btn btn-solid btn-sm"
              style={{
                borderTopLeftRadius: 0,
                borderBottomLeftRadius: 0,
                borderLeft: '1px solid var(--border-inverse-strong)',
                padding: '0 7px',
              }}
              onClick={() => setScheduleOpen((v) => !v)}
              disabled={sending || !draft.trim()}
              title="Schedule send"
              aria-label="Schedule send"
            >
              <Clock size={13} />
            </button>
          </div>

          {scheduleOpen && (
            <div
              style={{
                position: 'absolute',
                right: 0,
                bottom: 'calc(100% + 8px)',
                width: 248,
                zIndex: 70,
                background: 'var(--floating-glass-bg)',
                backdropFilter: 'blur(60px)',
                WebkitBackdropFilter: 'blur(60px)',
                borderRadius: 'var(--radius-12)',
                boxShadow: 'var(--shadow-dropdown)',
                padding: 6,
                display: 'flex',
                flexDirection: 'column',
                gap: 3,
              }}
            >
              <div style={{ padding: '4px 8px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>
                Schedule send
              </div>
              {getSchedulePresets().map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => executeSend(p.iso)}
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
                  {p.label}
                </button>
              ))}
              <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 6, marginTop: 2, display: 'flex', gap: 4 }}>
                <input
                  type="datetime-local"
                  className="input input-compact"
                  style={{ fontSize: 11, height: 28 }}
                  value={customSchedule}
                  onChange={(e) => setCustomSchedule(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-solid btn-xs"
                  style={{ height: 28 }}
                  disabled={!customSchedule}
                  onClick={() => customSchedule && executeSend(new Date(customSchedule).toISOString())}
                >
                  Set
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
