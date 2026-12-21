import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Bold,
  Clock,
  Italic,
  Link2,
  List,
  Paperclip,
  PenLine,
  Quote,
  Send,
  ShieldAlert,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { MailAccount, MailAttachment } from '../types';
import { composeEmailPayload, resolveAccountSignature } from '../utils/emailHtml';
import { findExternalRecipients, isRecipientExternal } from '../utils/externalGuard';
import { RecipientInput, type RecipientChip } from './RecipientInput';

interface Props {
  open: boolean;
  accountId: string | null;
  accountEmail?: string;
  accounts?: MailAccount[];
  internalDomains?: string[];
  undoSendSeconds: number;
  onClose: () => void;
  onQueuedSend: (scheduledId: string, recipientLabel: string, isScheduledLater: boolean) => void;
  onToast: (msg: string) => void;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}

export const ComposeModal: React.FC<Props> = ({
  open,
  accountId,
  accountEmail = '',
  accounts = [],
  internalDomains = [],
  undoSendSeconds,
  onClose,
  onQueuedSend,
  onToast,
}) => {
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(accountId);
  const [toList, setToList] = useState<RecipientChip[]>([]);
  const [ccList, setCcList] = useState<RecipientChip[]>([]);
  const [bccList, setBccList] = useState<RecipientChip[]>([]);
  const [showCcBcc, setShowCcBcc] = useState(false);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [aiNote, setAiNote] = useState('');
  const [attachments, setAttachments] = useState<MailAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [forgotWarning, setForgotWarning] = useState(false);
  const [externalConfirmOpen, setExternalConfirmOpen] = useState(false);
  const [includeSignature, setIncludeSignature] = useState(true);
  const [sigPreviewOpen, setSigPreviewOpen] = useState(false);
  const [remindDays, setRemindDays] = useState<number | null>(null);
  const [scheduleTime, setScheduleTime] = useState('');
  const [showSchedule, setShowSchedule] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [sending, setSending] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) {
      setSelectedAccountId(accountId || accounts[0]?.id || null);
      setIncludeSignature(true);
      setSigPreviewOpen(false);
    }
  }, [open, accountId, accounts]);

  const activeAccounts = accounts.filter((a) => a.isActive);
  const sendingAccount =
    activeAccounts.find((a) => a.id === selectedAccountId) ||
    activeAccounts.find((a) => a.id === accountId) ||
    activeAccounts[0] ||
    null;
  const effectiveAccountId = sendingAccount?.id || accountId;
  const effectiveAccountEmail = sendingAccount?.email || accountEmail;
  const accountSignature = resolveAccountSignature(sendingAccount);

  if (!open || !effectiveAccountId) return null;

  const wrapSelection = (before: string, after = before) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = body.slice(start, end) || 'text';
    const next = body.slice(0, start) + before + selected + after + body.slice(end);
    setBody(next);
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + before.length, start + before.length + selected.length);
    }, 10);
  };

  const handleAiDraft = async () => {
    if (!aiNote.trim()) return;
    setDrafting(true);
    try {
      const res = await api.composeWithAi({
        accountId: effectiveAccountId,
        to: toList.map((r) => r.email).join(', '),
        subject,
        instruction: aiNote.trim(),
      });
      if (!subject.trim()) setSubject(res.subject);
      setBody(res.body);
      setAiNote('');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not draft email');
    } finally {
      setDrafting(false);
    }
  };

  const handleUpload = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        const b64 = await readFileAsBase64(file);
        const res = await api.uploadAttachment({
          accountId: effectiveAccountId,
          filename: file.name || `screenshot-${Date.now()}.png`,
          contentType: file.type || 'application/octet-stream',
          contentBase64: b64,
        });
        setAttachments((prev) => [...prev, res.attachment]);
        setForgotWarning(false);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Upload failed');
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
          files.push(
            f.name && f.name !== 'image.png'
              ? f
              : new File([f], `screenshot-${stamp}.${ext}`, { type: f.type || 'image/png' })
          );
        }
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void handleUpload(files);
      onToast(`Pasted ${files.length} image${files.length > 1 ? 's' : ''} as attachment`);
    }
  };

  const externalRecipients = findExternalRecipients([...toList, ...ccList, ...bccList], effectiveAccountEmail, internalDomains);
  const checkExternalEmail = (email: string) => isRecipientExternal(email, effectiveAccountEmail, internalDomains);

  const executeSend = async (sendAtIso?: string, bypassForgot = false, bypassExternal = false) => {
    if (toList.length === 0 || !subject.trim() || !body.trim()) {
      onToast('Recipient, subject, and body are required');
      return;
    }
    const mentionsAtt = /\b(attached|attachment|attachments|enclosed)\b|附件/i.test(body);
    if (!bypassForgot && mentionsAtt && attachments.length === 0) {
      setForgotWarning(true);
      return;
    }
    if (!bypassExternal && externalRecipients.length > 0) {
      setExternalConfirmOpen(true);
      return;
    }
    setSending(true);
    setExternalConfirmOpen(false);
    try {
      const { bodyText, bodyHtml } = composeEmailPayload({
        body,
        signature: accountSignature,
        includeSignature,
        mode: 'new',
      });
      const res = await api.queueSend({
        accountId: effectiveAccountId,
        to: toList,
        cc: ccList,
        bcc: bccList,
        subject: subject.trim(),
        bodyText,
        bodyHtml,
        attachmentIds: attachments.map((a) => a.id),
        sendAt: sendAtIso,
        undoSeconds: sendAtIso ? undefined : undoSendSeconds,
        remindIfNoReplyDays: remindDays,
      });
      const label = toList[0].name || toList[0].email;
      setToList([]);
      setCcList([]);
      setBccList([]);
      setSubject('');
      setBody('');
      setAttachments([]);
      setScheduleTime('');
      setShowSchedule(false);
      setForgotWarning(false);
      onQueuedSend(res.scheduled.id, label, Boolean(sendAtIso));
      onClose();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to send email');
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal-panel"
        style={{ maxWidth: 620, position: 'relative' }}
        onPaste={handlePaste}
        onDragOver={(e) => {
          e.preventDefault();
          if (!dragOver) setDragOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (e.dataTransfer?.files?.length) void handleUpload(e.dataTransfer.files);
        }}
      >
        {dragOver && (
          <div
            style={{
              position: 'absolute',
              inset: 8,
              zIndex: 90,
              borderRadius: 'var(--radius-16)',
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
        <div
          style={{
            padding: '14px 18px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span style={{ font: 'var(--Title2-Emphasized)' }}>New message</span>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto' }}>
          {activeAccounts.length > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)', width: 32 }}>From</span>
              <select
                className="input input-compact"
                style={{ flex: 1, height: 32, fontSize: 13 }}
                value={effectiveAccountId}
                onChange={(e) => {
                  setSelectedAccountId(e.target.value);
                  setIncludeSignature(true);
                  setSigPreviewOpen(false);
                }}
              >
                {activeAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name ? `${acc.name} <${acc.email}>` : acc.email}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <div style={{ flex: 1 }}>
              <RecipientInput
                accountId={effectiveAccountId}
                label="To"
                value={toList}
                onChange={setToList}
                placeholder="Type a name or email…"
                isExternalEmail={checkExternalEmail}
              />
            </div>
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setShowCcBcc((v) => !v)}>
              CC/BCC
            </button>
          </div>

          {showCcBcc && (
            <>
              <RecipientInput accountId={effectiveAccountId} label="CC" value={ccList} onChange={setCcList} placeholder="Add CC…" isExternalEmail={checkExternalEmail} />
              <RecipientInput accountId={effectiveAccountId} label="BCC" value={bccList} onChange={setBccList} placeholder="Add BCC…" isExternalEmail={checkExternalEmail} />
            </>
          )}

          <input
            className="input input-compact"
            placeholder="Subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
          />

          {/* AI Assist bar */}
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              className="input input-compact"
              style={{ background: 'var(--fill-bg)', borderColor: 'transparent' }}
              placeholder="Draft with Personal AI… (e.g. “Ask Marco to send his W-9 by Friday”)"
              value={aiNote}
              onChange={(e) => setAiNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleAiDraft();
                }
              }}
            />
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={handleAiDraft}
              disabled={drafting || !aiNote.trim()}
            >
              <PenLine size={13} style={{ color: 'var(--icon-primary)' }} />
              <span>{drafting ? 'Drafting…' : 'Draft'}</span>
            </button>
          </div>

          {/* Compact Rich-Text Toolbar */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
            <button type="button" className="icon-btn" style={{ width: 26, height: 26 }} onClick={() => wrapSelection('**')} title="Bold">
              <Bold size={12.5} />
            </button>
            <button type="button" className="icon-btn" style={{ width: 26, height: 26 }} onClick={() => wrapSelection('*')} title="Italic">
              <Italic size={12.5} />
            </button>
            <button type="button" className="icon-btn" style={{ width: 26, height: 26 }} onClick={() => wrapSelection('- ', '')} title="Bullet list">
              <List size={12.5} />
            </button>
            <button type="button" className="icon-btn" style={{ width: 26, height: 26 }} onClick={() => wrapSelection('[', '](https://)')} title="Insert link">
              <Link2 size={12.5} />
            </button>
            <button type="button" className="icon-btn" style={{ width: 26, height: 26 }} onClick={() => wrapSelection('> ', '')} title="Blockquote">
              <Quote size={12.5} />
            </button>
          </div>

          <textarea
            ref={textareaRef}
            className="textarea"
            rows={8}
            placeholder="Write your email… (Paste screenshots with ⌘V, drop files to attach, ⌘Enter to send)"
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              setForgotWarning(false);
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void executeSend();
              }
            }}
          />

          {accountSignature && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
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
                      if (!includeSignature) setIncludeSignature(true);
                      else setSigPreviewOpen((v) => !v);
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
                      title="Omit signature on this email"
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
              </div>
              {includeSignature && sigPreviewOpen && (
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
            </div>
          )}

          {attachments.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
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
                    <span>{att.filename}</span>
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

          {externalRecipients.length > 0 && (
            <div
              style={{
                padding: '8px 12px',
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
                <ShieldAlert size={14} />
                External recipient{externalRecipients.length > 1 ? 's' : ''}:{' '}
                {externalRecipients.slice(0, 2).map((r) => r.email).join(', ')}
                {externalRecipients.length > 2 ? ` +${externalRecipients.length - 2}` : ''}
              </span>
              {externalConfirmOpen && (
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="btn btn-outline btn-xs" onClick={() => setExternalConfirmOpen(false)}>
                    Review
                  </button>
                  <button type="button" className="btn btn-solid btn-xs" onClick={() => executeSend(undefined, true, true)}>
                    Confirm &amp; send externally
                  </button>
                </div>
              )}
            </div>
          )}

          {forgotWarning && (
            <div
              style={{
                padding: '8px 12px',
                borderRadius: 'var(--radius-10)',
                background: 'var(--orange-10)',
                color: 'var(--state-warning)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                font: 'var(--Label-Emphasized)',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <AlertTriangle size={14} />
                Looks like you mentioned an attachment without attaching a file.
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button type="button" className="btn btn-outline btn-xs" onClick={() => fileRef.current?.click()}>
                  Attach
                </button>
                <button type="button" className="btn btn-solid btn-xs" onClick={() => executeSend(undefined, true)}>
                  Send anyway
                </button>
              </div>
            </div>
          )}

          {showSchedule && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'var(--fill-bg)', padding: '8px 10px', borderRadius: 'var(--radius-10)' }}>
              <Clock size={14} style={{ color: 'var(--icon-secondary)' }} />
              <input
                type="datetime-local"
                className="input input-compact"
                style={{ width: 210 }}
                value={scheduleTime}
                onChange={(e) => setScheduleTime(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-solid btn-xs"
                style={{ height: 28 }}
                disabled={!scheduleTime || sending}
                onClick={() => scheduleTime && executeSend(new Date(scheduleTime).toISOString())}
              >
                Schedule send
              </button>
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input
                ref={fileRef}
                type="file"
                multiple
                style={{ display: 'none' }}
                onChange={(e) => {
                  void handleUpload(e.target.files);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                className="btn btn-outline btn-xs"
                style={{ height: 28 }}
                onClick={() => fileRef.current?.click()}
                disabled={uploading}
              >
                <Paperclip size={12} />
                <span>{uploading ? 'Uploading…' : 'Attach'}</span>
              </button>
              <button
                type="button"
                className={`chip-btn ${remindDays ? 'emphasis' : ''}`}
                onClick={() => setRemindDays((d) => (d ? null : 3))}
              >
                <Bell size={11} />
                <span>{remindDays ? `Remind in ${remindDays}d` : 'Remind'}</span>
              </button>
              <button
                type="button"
                className={`chip-btn ${showSchedule ? 'emphasis' : ''}`}
                onClick={() => setShowSchedule((v) => !v)}
              >
                <Clock size={11} />
                <span>Schedule</span>
              </button>
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-solid btn-sm"
                disabled={sending || toList.length === 0 || !body.trim()}
                onClick={() => executeSend()}
              >
                <Send size={13} />
                <span>{sending ? 'Sending…' : 'Send'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
