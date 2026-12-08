import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, RefreshCw, Send, Sparkles, Trash2, Wand2 } from 'lucide-react';
import { api } from '../api';
import type { MailMessage, MailThread } from '../types';

interface Props {
  thread: MailThread;
  messages: MailMessage[];
  accountEmail: string;
  onSent: (thread: MailThread, messages: MailMessage[]) => void;
  onDraftChanged: (thread: MailThread) => void;
  onToast: (msg: string) => void;
}

export const ComposerPanel: React.FC<Props> = ({
  thread,
  messages,
  accountEmail,
  onSent,
  onDraftChanged,
  onToast,
}) => {
  const [draft, setDraft] = useState(thread.aiDraft || '');
  const [shorthand, setShorthand] = useState('');
  const [expanded, setExpanded] = useState<boolean>(Boolean(thread.aiDraft || thread.aiNeedsReply));
  const [generating, setGenerating] = useState(false);
  const [sending, setSending] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setDraft(thread.aiDraft || '');
    setShorthand('');
    setExpanded(Boolean(thread.aiDraft));
  }, [thread.id, thread.aiDraft]);

  // Keyboard shortcut: press R to expand & focus reply dock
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

  // Determine reply recipient (prefer someone other than the user's own email)
  const myEmail = accountEmail.toLowerCase();
  const latestOther = [...messages].reverse().find((m) => !m.isFromMe && m.fromEmail.toLowerCase() !== myEmail);
  const replyRecipient = latestOther
    ? { name: latestOther.fromName, email: latestOther.fromEmail }
    : thread.participants.find((p) => p.email.toLowerCase() !== myEmail) ||
      messages[messages.length - 1]?.to.find((p) => p.email.toLowerCase() !== myEmail) ||
      thread.participants[0];

  const recipientLabel = replyRecipient?.name || replyRecipient?.email || 'sender';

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

  const handleSend = async () => {
    if (!draft.trim() || !replyRecipient) return;
    setSending(true);
    try {
      const replySubject = /^re:/i.test(thread.subject) ? thread.subject : `Re: ${thread.subject}`;
      const latestMsg = messages[messages.length - 1];
      const res = await api.sendMessage({
        accountId: thread.accountId,
        to: [replyRecipient],
        subject: replySubject,
        bodyText: draft.trim(),
        threadId: thread.id,
        inReplyTo: latestMsg?.messageIdHeader || undefined,
      });
      setDraft('');
      setExpanded(false);
      onSent(res.thread, res.messages);
      onToast(`Reply sent to ${recipientLabel}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to send reply');
    } finally {
      setSending(false);
    }
  };

  const handleDiscard = async () => {
    setDraft('');
    setExpanded(false);
    try {
      const res = await api.updateThread(thread.id, { aiDraft: null });
      onDraftChanged(res.thread);
    } catch {
      // ignore
    }
  };

  // Compact docked bar when minimized — always pinned at bottom-right so user can draft/reply immediately
  if (!expanded) {
    return (
      <div className="composer-card" style={{ boxShadow: 'var(--shadow-composer-lift)' }}>
        <div
          style={{
            padding: '8px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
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
                Click or press R to write…
              </span>
            )}
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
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
    <div className="composer-card">
      {/* Header strip */}
      <div
        style={{
          padding: '8px 14px',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
          background: 'var(--fill-bg)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 160px' }}>
          <Sparkles size={14} style={{ color: 'var(--icon-emphasis)', flexShrink: 0 }} />
          <span style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
            {draft ? 'Personal AI draft' : 'Reply'}
          </span>
          {replyRecipient && (
            <span
              style={{
                font: 'var(--Label-regular)',
                color: 'var(--text-tertiary)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              to {recipientLabel}
            </span>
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

      {/* Contextual Intent Chips */}
      {thread.aiIntentChips.length > 0 && (
        <div
          style={{
            padding: '8px 14px 2px 14px',
            display: 'flex',
            flexWrap: 'wrap',
            gap: 6,
          }}
        >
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
        style={{
          padding: '8px 14px 0 14px',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}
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
            placeholder="Tell your AI what to say… (e.g. “Thursday 2pm works, ask for details”)"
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
            minHeight: 88,
            maxHeight: 220,
            resize: 'vertical',
            boxShadow: 'none',
          }}
          placeholder="Write your reply, pick an intent chip above, or type a quick instruction…"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void handleSend();
            }
          }}
        />
      </div>

      {/* Footer: Tone adjusters + Human-in-the-loop Send */}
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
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

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {draft && (
            <button className="icon-btn" onClick={handleDiscard} title="Discard draft" aria-label="Discard draft">
              <Trash2 size={15} />
            </button>
          )}
          <button
            className="btn btn-solid btn-sm"
            onClick={handleSend}
            disabled={sending || !draft.trim()}
            title="Send email (Cmd+Enter)"
          >
            <Send size={13} />
            <span>{sending ? 'Sending…' : 'Send'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
