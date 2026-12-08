import React, { useState } from 'react';
import { Send, Sparkles, X } from 'lucide-react';
import { api } from '../api';
import type { MailThread } from '../types';

interface Props {
  open: boolean;
  accountId: string | null;
  onClose: () => void;
  onSent: (thread: MailThread) => void;
  onToast: (msg: string) => void;
}

export const ComposeModal: React.FC<Props> = ({ open, accountId, onClose, onSent, onToast }) => {
  const [to, setTo] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [aiNote, setAiNote] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [sending, setSending] = useState(false);

  if (!open || !accountId) return null;

  const handleAiDraft = async () => {
    if (!aiNote.trim()) return;
    setDrafting(true);
    try {
      const res = await api.composeWithAi({
        accountId,
        to,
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

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!to.trim() || !subject.trim() || !body.trim()) return;
    setSending(true);
    try {
      const recipients = to
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((email) => ({ email }));
      const res = await api.sendMessage({
        accountId,
        to: recipients,
        subject: subject.trim(),
        bodyText: body.trim(),
      });
      setTo('');
      setSubject('');
      setBody('');
      onSent(res.thread);
      onToast(`Email sent to ${recipients[0].email}`);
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
      <div className="modal-panel" style={{ maxWidth: 580 }}>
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

        <form onSubmit={handleSend} style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <input
            className="input input-compact"
            placeholder="To (e.g. sarah@northstarlabs.io)"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            required
          />
          <input
            className="input input-compact"
            placeholder="Subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            required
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
            onChange={(e) => setBody(e.target.value)}
            required
          />

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-solid btn-sm" disabled={sending || !to.trim() || !body.trim()}>
              <Send size={13} />
              <span>{sending ? 'Sending…' : 'Send'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
