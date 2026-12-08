import React, { useRef, useState } from 'react';
import { AlertTriangle, Bell, Clock, Paperclip, Send, Sparkles, X } from 'lucide-react';
import { api } from '../api';
import type { MailAttachment } from '../types';
import { RecipientInput, type RecipientChip } from './RecipientInput';

interface Props {
  open: boolean;
  accountId: string | null;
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
  undoSendSeconds,
  onClose,
  onQueuedSend,
  onToast,
}) => {
  const [toList, setToList] = useState<RecipientChip[]>([]);
  const [ccList, setCcList] = useState<RecipientChip[]>([]);
  const [bccList, setBccList] = useState<RecipientChip[]>([]);
  const [showCcBcc, setShowCcBcc] = useState(false);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [aiNote, setAiNote] = useState('');
  const [attachments, setAttachments] = useState<MailAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [forgotWarning, setForgotWarning] = useState(false);
  const [remindDays, setRemindDays] = useState<number | null>(null);
  const [scheduleTime, setScheduleTime] = useState('');
  const [showSchedule, setShowSchedule] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [sending, setSending] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  if (!open || !accountId) return null;

  const handleAiDraft = async () => {
    if (!aiNote.trim()) return;
    setDrafting(true);
    try {
      const res = await api.composeWithAi({
        accountId,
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

  const handleUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        const b64 = await readFileAsBase64(file);
        const res = await api.uploadAttachment({
          accountId,
          filename: file.name,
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

  const executeSend = async (sendAtIso?: string, bypassForgot = false) => {
    if (toList.length === 0 || !subject.trim() || !body.trim()) {
      onToast('Recipient, subject, and body are required');
      return;
    }
    const mentionsAtt = /\b(attached|attachment|attachments|enclosed)\b|附件/i.test(body);
    if (!bypassForgot && mentionsAtt && attachments.length === 0) {
      setForgotWarning(true);
      return;
    }
    setSending(true);
    try {
      const res = await api.queueSend({
        accountId,
        to: toList,
        cc: ccList,
        bcc: bccList,
        subject: subject.trim(),
        bodyText: body.trim(),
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
      <div className="modal-panel" style={{ maxWidth: 620 }}>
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <div style={{ flex: 1 }}>
              <RecipientInput
                accountId={accountId}
                label="To"
                value={toList}
                onChange={setToList}
                placeholder="Type a name or email…"
              />
            </div>
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setShowCcBcc((v) => !v)}>
              CC/BCC
            </button>
          </div>

          {showCcBcc && (
            <>
              <RecipientInput accountId={accountId} label="CC" value={ccList} onChange={setCcList} placeholder="Add CC…" />
              <RecipientInput accountId={accountId} label="BCC" value={bccList} onChange={setBccList} placeholder="Add BCC…" />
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
              <Sparkles size={13} style={{ color: 'var(--icon-emphasis)' }} />
              <span>{drafting ? 'Drafting…' : 'Draft'}</span>
            </button>
          </div>

          <textarea
            className="textarea"
            rows={8}
            placeholder="Write your email…"
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              setForgotWarning(false);
            }}
          />

          {attachments.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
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
