import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Bold,
  Brain,
  Calendar,
  ChevronDown,
  ChevronUp,
  Clock,
  CornerDownRight,
  Forward,
  Italic,
  Link2,
  List,
  Maximize2,
  MessageSquareText,
  Minimize2,
  Paperclip,
  PenLine,
  Quote,
  RefreshCw,
  Reply,
  ReplyAll,
  Send,
  ShieldAlert,
  Slash,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { FreeSlot, MailAccount, MailAttachment, MailMessage, MailThread, MemoryItem, ReplySnippet } from '../types';
import { composeEmailPayload, resolveAccountSignature } from '../utils/emailHtml';
import { findExternalRecipients, isRecipientExternal } from '../utils/externalGuard';
import { RecipientInput, type RecipientChip } from './RecipientInput';

export type ComposerMode = 'reply' | 'replyAll' | 'forward';

interface Props {
  thread: MailThread;
  messages: MailMessage[];
  account?: MailAccount | null;
  accountEmail: string;
  internalDomains?: string[];
  undoSendSeconds: number;
  initialMode?: ComposerMode;
  modeTriggerNonce?: number;
  onQueuedSend: (scheduledId: string, recipientLabel: string, isScheduledLater: boolean) => void;
  onDraftChanged: (thread: MailThread) => void;
  onToast: (msg: string, actionLabel?: string, onAction?: () => void) => void;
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
  account,
  accountEmail,
  internalDomains = [],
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
  const [dragOver, setDragOver] = useState(false);
  const [forgotAttWarning, setForgotAttWarning] = useState(false);
  const [externalConfirmOpen, setExternalConfirmOpen] = useState(false);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [freeSlots, setFreeSlots] = useState<FreeSlot[]>([]);
  const [inviteTitle, setInviteTitle] = useState('');
  const [inviteStart, setInviteStart] = useState('');
  const [inviteDuration, setInviteDuration] = useState(30);
  const [inviteLocation, setInviteLocation] = useState('');
  const [creatingInvite, setCreatingInvite] = useState(false);

  const [snippets, setSnippets] = useState<ReplySnippet[]>([]);
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [customSchedule, setCustomSchedule] = useState('');
  const [remindDays, setRemindDays] = useState<number | null>(null);

  const [generating, setGenerating] = useState(false);
  const [usedMemories, setUsedMemories] = useState<MemoryItem[]>([]);
  const [memoriesExpanded, setMemoriesExpanded] = useState(false);
  const [includeSignature, setIncludeSignature] = useState(true);
  const [sigPreviewOpen, setSigPreviewOpen] = useState(false);
  const [includeQuote, setIncludeQuote] = useState(true);
  const [quotePreviewOpen, setQuotePreviewOpen] = useState(false);
  const [sending, setSending] = useState(false);

  const accountSignature = resolveAccountSignature(account);

  useEffect(() => {
    setUsedMemories([]);
    setMemoriesExpanded(false);
    setIncludeSignature(true);
    setSigPreviewOpen(false);
    setIncludeQuote(true);
    setQuotePreviewOpen(false);
  }, [thread.id]);
  const [draftSavedHint, setDraftSavedHint] = useState(false);
  const [poppedOut, setPoppedOut] = useState(false);
  const [manualHeight, setManualHeight] = useState<number | null>(null);
  const [resizing, setResizing] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedDraftRef = useRef<string>(thread.aiDraft || '');
  const composerRef = useRef<HTMLDivElement>(null);
  const resizeOriginRef = useRef<{ startY: number; startHeight: number; latestHeight: number } | null>(null);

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
    setPoppedOut(false);
    setManualHeight(null);
    setShowRecipients(false);
    setShowBcc(false);
    setBccList([]);
    setAttachments([]);
    setDragOver(false);
    setForgotAttWarning(false);
    setExternalConfirmOpen(false);
    setInviteOpen(false);
    setScheduleOpen(false);
    setSnippetsOpen(false);
    setRemindDays(null);
    setInviteTitle(thread.subject.replace(/^(re|fwd?):\s*/i, '').trim() || 'Meeting');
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

  // Auto-grow reply textarea cleanly with content up to a fixed 260px ceiling
  useEffect(() => {
    if (!expanded || poppedOut || manualHeight !== null) return;
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const next = Math.max(110, Math.min(el.scrollHeight, 260));
    el.style.height = `${next}px`;
  }, [draft, expanded, poppedOut, manualHeight]);

  // Escape collapses expanded modal back to inline dock
  useEffect(() => {
    if (!poppedOut) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !snippetsOpen && !scheduleOpen && !inviteOpen) {
        e.preventDefault();
        e.stopPropagation();
        setPoppedOut(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [poppedOut, snippetsOpen, scheduleOpen, inviteOpen]);

  // Dragging the top edge of the bottom-docked composer upward tracks the pointer 1:1
  // directly on the DOM (zero React re-renders per frame, pointer-captured so email iframes
  // above the composer never swallow mousemove/mouseup events).
  const handleTopEdgePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = textareaRef.current;
    if (!el) return;

    const currentH = el.getBoundingClientRect().height || 110;
    resizeOriginRef.current = { startY: e.clientY, startHeight: currentH, latestHeight: currentH };
    setResizing(true);
    document.body.classList.add('is-resizing-composer');

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture unavailable
    }
  };

  const handleTopEdgePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const origin = resizeOriginRef.current;
    const el = textareaRef.current;
    if (!origin || !el) return;

    const deltaY = origin.startY - e.clientY;
    const maxH = Math.min(420, Math.max(220, window.innerHeight - 320));
    const clamped = Math.round(Math.max(110, Math.min(maxH, origin.startHeight + deltaY)));
    origin.latestHeight = clamped;
    el.style.height = `${clamped}px`;
  };

  const finishTopEdgeResize = (e: React.PointerEvent<HTMLDivElement>) => {
    const origin = resizeOriginRef.current;
    if (!origin) return;
    resizeOriginRef.current = null;
    document.body.classList.remove('is-resizing-composer');
    setResizing(false);
    setManualHeight(origin.latestHeight);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
  };

  // Cleanup body class if unmounted mid-drag
  useEffect(() => {
    return () => {
      document.body.classList.remove('is-resizing-composer');
    };
  }, []);

  // Close popovers on outside click or Escape
  useEffect(() => {
    if (!snippetsOpen && !scheduleOpen && !inviteOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (composerRef.current && !composerRef.current.contains(e.target as Node)) {
        setSnippetsOpen(false);
        setScheduleOpen(false);
        setInviteOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSnippetsOpen(false);
        setScheduleOpen(false);
        setInviteOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [snippetsOpen, scheduleOpen, inviteOpen]);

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

  // Keyboard shortcuts: R = Reply, A = Reply All, F = Forward
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'r') {
        e.preventDefault();
        setExpanded(true);
        setTimeout(() => textareaRef.current?.focus(), 40);
      } else if (k === 'a') {
        e.preventDefault();
        switchMode('replyAll');
      } else if (k === 'f') {
        e.preventDefault();
        switchMode('forward');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread.id, messages]);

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
      setUsedMemories(res.usedMemories || []);
      setMemoriesExpanded(false);
      onDraftChanged(res.thread);
      if (options.shorthand) setShorthand('');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not generate draft');
    } finally {
      setGenerating(false);
    }
  };

  const handleUploadFiles = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        const b64 = await readFileAsBase64(file);
        const res = await api.uploadAttachment({
          accountId: thread.accountId,
          filename: file.name || `screenshot-${Date.now()}.png`,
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

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) {
          const stamp = new Date().toISOString().replace(/[:.T]/g, '-').slice(0, 19);
          const ext = f.type === 'image/jpeg' ? 'jpg' : f.type === 'image/webp' ? 'webp' : 'png';
          const named =
            f.name && f.name !== 'image.png'
              ? f
              : new File([f], `screenshot-${stamp}.${ext}`, { type: f.type || 'image/png' });
          files.push(named);
        }
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void handleUploadFiles(files);
      onToast(`Pasted ${files.length} image${files.length > 1 ? 's' : ''} as attachment`);
    }
  };

  const existingThreadEmails = thread.participants.map((p) => p.email.toLowerCase());
  const allRecipients = [...toList, ...ccList, ...bccList];
  const externalRecipients = findExternalRecipients(allRecipients, accountEmail, internalDomains, existingThreadEmails);
  const checkExternalEmail = (email: string) =>
    isRecipientExternal(email, accountEmail, internalDomains, existingThreadEmails);

  const openInvitePopover = () => {
    const next = !inviteOpen;
    setInviteOpen(next);
    if (next) {
      setSnippetsOpen(false);
      setScheduleOpen(false);
      void api
        .getCalendarAvailability(5, inviteDuration)
        .then((res) => {
          setFreeSlots(res.freeSlots);
          if (!inviteStart && res.freeSlots[0]) {
            const d = new Date(res.freeSlots[0].startIso);
            const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
            setInviteStart(local);
          }
        })
        .catch(() => {});
    }
  };

  const handleAttachCalendarInvite = async () => {
    if (!inviteStart) return;
    setCreatingInvite(true);
    try {
      const startIso = new Date(inviteStart).toISOString();
      const endIso = new Date(new Date(inviteStart).getTime() + inviteDuration * 60000).toISOString();
      const res = await api.createMeetingInvite({
        accountId: thread.accountId,
        summary: inviteTitle.trim() || thread.subject.replace(/^(re|fwd?):\s*/i, '') || 'Meeting',
        startIso,
        endIso,
        location: inviteLocation.trim() || undefined,
        attendees: [...toList, ...ccList],
      });
      setAttachments((prev) => [...prev, res.attachment]);
      setInviteOpen(false);
      onToast(`Attached calendar invite (${res.event.summary})`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not create calendar invite');
    } finally {
      setCreatingInvite(false);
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

  const executeSend = async (sendAtIso?: string, bypassForgotCheck = false, bypassExternalCheck = false) => {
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

    // External Recipient Guard (require 1-click confirmation if external recipients are added on Reply All/Forward or outside internal domain)
    const hasNewExternal =
      externalRecipients.length > 0 &&
      (mode === 'replyAll' ||
        mode === 'forward' ||
        externalRecipients.some((r) => !existingThreadEmails.includes(r.email.toLowerCase())));
    if (!bypassExternalCheck && hasNewExternal) {
      setExternalConfirmOpen(true);
      return;
    }

    setSending(true);
    setForgotAttWarning(false);
    setExternalConfirmOpen(false);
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
      const shouldAppendQuote =
        mode === 'forward'
          ? includeQuote && !draft.includes('---------- Forwarded message')
          : includeQuote && Boolean(latestMsg);
      const { bodyText, bodyHtml } = composeEmailPayload({
        body: draft,
        signature: accountSignature,
        includeSignature,
        quotedMessage: latestMsg || null,
        includeQuote: shouldAppendQuote,
        mode,
      });

      const res = await api.queueSend({
        accountId: thread.accountId,
        to: toList,
        cc: ccList,
        bcc: bccList,
        subject,
        bodyText,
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

  // Quick Cmd+Enter send when a proactive AI draft is ready in the docked preview bar
  useEffect(() => {
    if (expanded || !draft.trim() || sending) return;
    const onQuickSend = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        void executeSend();
      }
    };
    window.addEventListener('keydown', onQuickSend);
    return () => window.removeEventListener('keydown', onQuickSend);
  });

  // Compact docked bar when minimized
  if (!expanded) {
    const hasReadyDraft = Boolean(draft.trim());
    return (
      <div className="composer-card" style={{ boxShadow: 'var(--shadow-composer-lift)' }}>
        {hasReadyDraft && (
          <div
            style={{
              padding: '10px 14px 8px 14px',
              borderBottom: '1px solid var(--border-subtle)',
              background: 'var(--fill-bg)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="pill pill-green" style={{ height: 19, fontSize: 11 }}>
                  Draft ready
                </span>
                <span style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                  Prepared for {recipientLabel} · Press ⌘Enter to send or R to edit
                </span>
              </div>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 22, height: 22 }}
                onClick={handleDiscard}
                title="Dismiss draft"
                aria-label="Dismiss draft"
              >
                <X size={12} />
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setExpanded(true);
                setTimeout(() => textareaRef.current?.focus(), 40);
              }}
              style={{
                background: 'transparent',
                border: 'none',
                padding: 0,
                textAlign: 'left',
                cursor: 'pointer',
                font: 'var(--Body2)',
                color: 'var(--text-primary)',
                display: '-webkit-box',
                WebkitLineClamp: 2,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
                lineHeight: '19px',
              }}
            >
              {draft.trim()}
            </button>
          </div>
        )}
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
              flex: '1 1 160px',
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
            <Reply size={14} style={{ color: 'var(--icon-secondary)', flexShrink: 0 }} />
            <span style={{ font: 'var(--Title2-regular)', color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
              {hasReadyDraft ? 'Edit draft' : `Reply to ${recipientLabel}`}
            </span>
            {!hasReadyDraft && (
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
              title="Reply all (A)"
            >
              <ReplyAll size={13} />
              <span>Reply all</span>
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              style={{ height: 28 }}
              onClick={() => switchMode('forward')}
              title="Forward (F)"
            >
              <Forward size={13} />
              <span>Forward</span>
            </button>
            {hasReadyDraft ? (
              <button
                type="button"
                className="btn btn-solid btn-xs"
                style={{ height: 28, padding: '0 11px', borderRadius: 'var(--radius-8)' }}
                onClick={() => void executeSend()}
                disabled={sending}
                title="Send ready draft (⌘Enter)"
              >
                <Send size={12} />
                <span>{sending ? 'Sending…' : 'Send'}</span>
                <kbd
                  style={{
                    fontFamily: 'var(--font-family-code)',
                    fontSize: 10,
                    opacity: 0.7,
                    marginLeft: 2,
                  }}
                >
                  ⌘↵
                </kbd>
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-solid btn-xs"
                style={{ height: 28, padding: '0 11px', borderRadius: 'var(--radius-8)' }}
                onClick={() => handleGenerate({})}
                disabled={generating}
              >
                <PenLine size={12} />
                <span>{generating ? 'Drafting…' : 'Draft with AI'}</span>
              </button>
            )}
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

  const cardNode = (
    <div
      ref={composerRef}
      className={`composer-card${poppedOut ? ' composer-card-popout' : ''}`}
      style={{
        position: 'relative',
        borderColor: dragOver ? 'var(--border-focus)' : undefined,
      }}
      onClick={(e) => {
        if (poppedOut) e.stopPropagation();
      }}
      onPaste={handlePaste}
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setDragOver(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer?.files?.length) {
          void handleUploadFiles(e.dataTransfer.files);
        }
      }}
    >
      {/* Top drag-to-resize handle (drag upward to enlarge reply editor; double-click to reset) */}
      {!poppedOut && (
        <div
          className={`composer-resize-handle${resizing ? ' active' : ''}`}
          onPointerDown={handleTopEdgePointerDown}
          onPointerMove={handleTopEdgePointerMove}
          onPointerUp={finishTopEdgeResize}
          onPointerCancel={finishTopEdgeResize}
          onDoubleClick={() => setManualHeight(null)}
          title="Drag up to enlarge reply box · Double-click to auto-fit"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize reply editor"
        >
          <span className="composer-resize-pill" />
        </div>
      )}
      {dragOver && (
        <div
          style={{
            position: 'absolute',
            inset: 6,
            zIndex: 90,
            borderRadius: 'var(--radius-12)',
            border: '2px dashed var(--border-focus)',
            background: 'var(--floating-glass-bg)',
            backdropFilter: 'blur(14px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            font: 'var(--Title2-Emphasized)',
            color: 'var(--state-info)',
            pointerEvents: 'none',
          }}
        >
          <Paperclip size={16} />
          <span>Drop files or screenshots to attach</span>
        </div>
      )}
      {/* Header strip with Mode Switcher (Reply / Reply All / Forward) */}
      <div
        style={{
          padding: '8px 14px',
          borderBottom: '1px solid var(--border-subtle)',
          borderTopLeftRadius: 'var(--radius-12)',
          borderTopRightRadius: 'var(--radius-12)',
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
            onClick={() => {
              setPoppedOut((v) => !v);
              setTimeout(() => textareaRef.current?.focus(), 40);
            }}
            title={poppedOut ? 'Exit full editor (Esc)' : 'Expand reply editor'}
            aria-label={poppedOut ? 'Exit full editor' : 'Expand reply editor'}
          >
            {poppedOut ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 26, height: 26 }}
            onClick={() => {
              setPoppedOut(false);
              setExpanded(false);
            }}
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
                isExternalEmail={checkExternalEmail}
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
            isExternalEmail={checkExternalEmail}
          />
          {showBcc && (
            <RecipientInput
              accountId={thread.accountId}
              label="BCC"
              value={bccList}
              onChange={setBccList}
              placeholder="Add BCC…"
              isExternalEmail={checkExternalEmail}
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
              <CornerDownRight size={11} />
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
          <MessageSquareText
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
      <div
        style={{
          padding: '8px 14px',
          ...(poppedOut ? { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } : {}),
        }}
      >
        <textarea
          ref={textareaRef}
          className="textarea"
          rows={5}
          style={{
            border: 'none',
            padding: 0,
            background: 'transparent',
            minHeight: poppedOut ? '100%' : 110,
            height: poppedOut ? '100%' : manualHeight !== null ? `${manualHeight}px` : undefined,
            maxHeight: poppedOut ? 'none' : 420,
            flex: poppedOut ? 1 : undefined,
            resize: 'none',
            boxShadow: 'none',
            lineHeight: 1.55,
          }}
          placeholder="Write your reply… (Paste screenshots with ⌘V, drop files, ⌘Enter to send)"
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

      {/* Attached files & pasted screenshot thumbnails */}
      {(accountSignature || (mode !== 'forward' && messages.length > 0)) && (
        <div
          style={{
            padding: '0 14px 8px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {accountSignature && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '2px 8px',
                  borderRadius: 'var(--radius-6)',
                  border: '1px solid var(--border-subtle)',
                  background: includeSignature ? 'var(--fill-bg)' : 'transparent',
                  color: includeSignature ? 'var(--text-secondary)' : 'var(--text-tertiary)',
                  fontSize: 11.5,
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (!includeSignature) {
                      setIncludeSignature(true);
                    } else {
                      setSigPreviewOpen((v) => !v);
                    }
                  }}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    padding: 0,
                    cursor: 'pointer',
                    color: 'inherit',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    fontSize: 11.5,
                  }}
                  title={includeSignature ? 'Preview signature' : 'Re-enable signature'}
                >
                  <PenLine size={11} />
                  <span>
                    {includeSignature
                      ? `Signature · ${accountSignature.split('\n')[0].slice(0, 28)}`
                      : '+ Add signature'}
                  </span>
                </button>
                {includeSignature && (
                  <button
                    type="button"
                    onClick={() => {
                      setIncludeSignature(false);
                      setSigPreviewOpen(false);
                    }}
                    title="Omit signature on this reply"
                    style={{
                      border: 'none',
                      background: 'transparent',
                      padding: 0,
                      cursor: 'pointer',
                      color: 'var(--text-tertiary)',
                      display: 'inline-flex',
                    }}
                  >
                    <X size={11} />
                  </button>
                )}
              </span>
            )}

            {mode !== 'forward' && messages.length > 0 && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '2px 8px',
                  borderRadius: 'var(--radius-6)',
                  border: '1px solid var(--border-subtle)',
                  background: includeQuote ? 'var(--fill-bg)' : 'transparent',
                  color: includeQuote ? 'var(--text-secondary)' : 'var(--text-tertiary)',
                  fontSize: 11.5,
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (!includeQuote) {
                      setIncludeQuote(true);
                    } else {
                      setQuotePreviewOpen((v) => !v);
                    }
                  }}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    padding: 0,
                    cursor: 'pointer',
                    color: 'inherit',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    fontSize: 11.5,
                  }}
                  title={includeQuote ? 'Preview quoted original message' : 'Include quoted original message'}
                >
                  <Quote size={11} />
                  <span>{includeQuote ? '··· Quoted reply' : '+ Include quoted reply'}</span>
                </button>
                {includeQuote && (
                  <button
                    type="button"
                    onClick={() => {
                      setIncludeQuote(false);
                      setQuotePreviewOpen(false);
                    }}
                    title="Send without quoting original email"
                    style={{
                      border: 'none',
                      background: 'transparent',
                      padding: 0,
                      cursor: 'pointer',
                      color: 'var(--text-tertiary)',
                      display: 'inline-flex',
                    }}
                  >
                    <X size={11} />
                  </button>
                )}
              </span>
            )}
          </div>

          {accountSignature && includeSignature && sigPreviewOpen && (
            <div
              style={{
                padding: '7px 10px',
                borderRadius: 'var(--radius-8)',
                border: '1px solid var(--border-subtle)',
                background: 'var(--fill-bg)',
                fontSize: 12,
                lineHeight: 1.5,
                color: 'var(--text-secondary)',
                whiteSpace: 'pre-wrap',
              }}
            >
              {accountSignature}
            </div>
          )}

          {mode !== 'forward' && includeQuote && quotePreviewOpen && messages.length > 0 && (
            <div
              style={{
                padding: '7px 10px',
                borderRadius: 'var(--radius-8)',
                borderLeft: '2px solid var(--border-default)',
                background: 'var(--fill-bg)',
                fontSize: 11.5,
                lineHeight: 1.45,
                color: 'var(--text-tertiary)',
                maxHeight: 110,
                overflowY: 'auto',
                whiteSpace: 'pre-wrap',
              }}
            >
              {`On ${new Date(messages[messages.length - 1].sentAt).toLocaleString('en-US')}, ${messages[messages.length - 1].fromName || messages[messages.length - 1].fromEmail} wrote:\n${(messages[messages.length - 1].bodyText || '').slice(0, 420)}${(messages[messages.length - 1].bodyText || '').length > 420 ? '…' : ''}`}
            </div>
          )}
        </div>
      )}

      {usedMemories.length > 0 && (
        <div
          style={{
            padding: '0 14px 8px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <button
            type="button"
            onClick={() => setMemoriesExpanded((v) => !v)}
            style={{
              alignSelf: 'flex-start',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '2px 8px',
              borderRadius: 'var(--radius-6)',
              border: '1px solid var(--border-subtle)',
              background: 'var(--fill-bg)',
              color: 'var(--text-tertiary)',
              fontSize: 11.5,
              cursor: 'pointer',
            }}
          >
            <Brain size={11.5} />
            <span>
              Used {usedMemories.length} memor{usedMemories.length === 1 ? 'y' : 'ies'}
            </span>
            {memoriesExpanded ? <ChevronUp size={11.5} /> : <ChevronDown size={11.5} />}
          </button>
          {memoriesExpanded && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {usedMemories.map((m) => (
                <div
                  key={m.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '5px 8px',
                    borderRadius: 'var(--radius-6)',
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--fill-bg)',
                    fontSize: 12,
                    color: 'var(--text-secondary)',
                  }}
                >
                  <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {m.scopeKey ? <strong style={{ fontWeight: 550 }}>{m.scopeKey}: </strong> : null}
                    {m.content}
                  </span>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 20, height: 20, flexShrink: 0, color: 'var(--text-tertiary)' }}
                    title="Delete memory (won’t be re-learned)"
                    onClick={async () => {
                      setUsedMemories((prev) => prev.filter((x) => x.id !== m.id));
                      try {
                        await api.deleteMemory(m.id);
                        onToast('Memory deleted — won’t be re-learned');
                      } catch {
                        onToast('Could not delete memory');
                      }
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {attachments.length > 0 && (
        <div style={{ padding: '0 14px 8px 14px', display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
          {attachments.map((att) => {
            const isImg = /^image\//i.test(att.contentType) && Boolean(att.downloadUrl);
            return (
              <span
                key={att.id}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: isImg ? '3px 8px 3px 4px' : '3px 8px',
                  borderRadius: 'var(--radius-8)',
                  background: 'var(--fill-bg)',
                  border: '1px solid var(--border-subtle)',
                  font: 'var(--Label-regular)',
                }}
              >
                {isImg && att.downloadUrl ? (
                  <img
                    src={att.downloadUrl}
                    alt={att.filename}
                    style={{ width: 28, height: 28, objectFit: 'cover', borderRadius: 'var(--radius-4)' }}
                  />
                ) : (
                  <Paperclip size={11} />
                )}
                <span style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {att.filename}
                </span>
                <button
                  type="button"
                  onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                  style={{ border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', color: 'var(--icon-secondary)', display: 'inline-flex' }}
                >
                  <X size={11} />
                </button>
              </span>
            );
          })}
        </div>
      )}

      {/* External Recipient Guard Banner */}
      {externalRecipients.length > 0 && (
        <div
          style={{
            margin: '0 14px 8px 14px',
            padding: '7px 11px',
            borderRadius: 'var(--radius-10)',
            background: 'var(--orange-10)',
            color: 'var(--state-warning)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
            font: 'var(--Label-Emphasized)',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <ShieldAlert size={13} />
            External recipient{externalRecipients.length > 1 ? 's' : ''}:{' '}
            {externalRecipients
              .slice(0, 2)
              .map((r) => r.email)
              .join(', ')}
            {externalRecipients.length > 2 ? ` +${externalRecipients.length - 2}` : ''}
          </span>
          {externalConfirmOpen && (
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="btn btn-outline btn-xs" onClick={() => setExternalConfirmOpen(false)}>
                Review
              </button>
              <button
                type="button"
                className="btn btn-solid btn-xs"
                onClick={() => executeSend(undefined, true, true)}
              >
                Confirm &amp; send externally
              </button>
            </div>
          )}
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
            className="icon-btn"
            style={{ width: 28, height: 28 }}
            onClick={() => wrapSelection('[', '](https://)')}
            title="Insert link"
          >
            <Link2 size={13} />
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 28, height: 28 }}
            onClick={() => wrapSelection('> ', '')}
            title="Blockquote"
          >
            <Quote size={13} />
          </button>
          <button
            type="button"
            className={`icon-btn ${snippetsOpen ? 'active' : ''}`}
            style={{ width: 28, height: 28 }}
            onClick={() => {
              setSnippetsOpen((v) => !v);
              setInviteOpen(false);
            }}
            title="Insert snippet (/)"
          >
            <Slash size={13} />
          </button>

          <button
            type="button"
            className={`icon-btn ${inviteOpen ? 'active' : ''}`}
            style={{ width: 28, height: 28 }}
            onClick={openInvitePopover}
            title="Insert free times or attach .ics calendar invite"
          >
            <Calendar size={13} />
          </button>

          {inviteOpen && (
            <div
              className="popover-menu"
              style={{
                position: 'absolute',
                left: 0,
                bottom: 'calc(100% + 8px)',
                width: 'min(300px, calc(100vw - 48px))',
                maxHeight: 380,
                overflowY: 'auto',
                zIndex: 75,
                transformOrigin: 'bottom left',
                padding: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-primary)' }}>
                Real calendar availability &amp; .ics invite
              </div>
              {freeSlots.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                    Click a free slot to select or insert:
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, maxHeight: 74, overflowY: 'auto' }}>
                    {freeSlots.slice(0, 6).map((slot) => (
                      <button
                        key={slot.startIso}
                        type="button"
                        className="chip-btn"
                        style={{ fontSize: 11, height: 22 }}
                        onClick={() => {
                          const d = new Date(slot.startIso);
                          const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
                          setInviteStart(local);
                        }}
                      >
                        {slot.dayLabel} · {slot.timeRange.split('–')[0].trim()}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    style={{ alignSelf: 'flex-start' }}
                    onClick={() => {
                      const lines = freeSlots.slice(0, 3).map((s) => `- ${s.dayLabel}: ${s.timeRange}`).join('\n');
                      const insertion = `Here are a few times that work on my calendar:\n${lines}`;
                      handleDraftInput(draft.trim() ? `${draft.trim()}\n\n${insertion}` : insertion);
                      setInviteOpen(false);
                    }}
                  >
                    Insert free times into reply
                  </button>
                </div>
              )}

              <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>
                  Attach .ics meeting invite
                </div>
                <input
                  className="input input-compact"
                  placeholder="Meeting title"
                  value={inviteTitle}
                  onChange={(e) => setInviteTitle(e.target.value)}
                />
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    type="datetime-local"
                    className="input input-compact"
                    style={{ fontSize: 11, flex: 1 }}
                    value={inviteStart}
                    onChange={(e) => setInviteStart(e.target.value)}
                  />
                  <select
                    className="input input-compact"
                    style={{ width: 72, fontSize: 11 }}
                    value={inviteDuration}
                    onChange={(e) => setInviteDuration(Number(e.target.value))}
                  >
                    <option value={15}>15m</option>
                    <option value={30}>30m</option>
                    <option value={45}>45m</option>
                    <option value={60}>60m</option>
                  </select>
                </div>
                <input
                  className="input input-compact"
                  placeholder="Meeting link or location (optional)"
                  value={inviteLocation}
                  onChange={(e) => setInviteLocation(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-solid btn-xs"
                  disabled={creatingInvite || !inviteStart}
                  onClick={handleAttachCalendarInvite}
                >
                  {creatingInvite ? 'Creating…' : 'Attach invite.ics'}
                </button>
              </div>
            </div>
          )}

          {snippetsOpen && (
            <div
              className="popover-menu"
              style={{
                position: 'absolute',
                left: 0,
                bottom: 'calc(100% + 8px)',
                width: 260,
                zIndex: 70,
                transformOrigin: 'bottom left',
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
              className="popover-menu"
              style={{
                position: 'absolute',
                right: 0,
                bottom: 'calc(100% + 8px)',
                width: 248,
                zIndex: 70,
                transformOrigin: 'bottom right',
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

  if (poppedOut) {
    return (
      <div className="composer-popout-backdrop" onClick={() => setPoppedOut(false)}>
        {cardNode}
      </div>
    );
  }

  return cardNode;
};
