import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Loader2, MessageSquareText, Send, X } from 'lucide-react';
import { api } from '../api';
import type { AskInboxResponse } from '../types';
import { MarkdownText } from './MarkdownText';

interface Props {
  open: boolean;
  accountId: string | null;
  onClose: () => void;
  onOpenThread: (threadId: string) => void;
}

interface Exchange {
  question: string;
  response?: AskInboxResponse;
  error?: string;
  loading?: boolean;
}

const STARTER_QUESTIONS = [
  'What deadlines or time-sensitive items do I have this week?',
  'Which emails still need a reply from me?',
  'Are there any bills, receipts, or invoices I should review?',
  'Summarize my most recent important conversations',
];

export const AskInboxDrawer: React.FC<Props> = ({ open, accountId, onClose, onOpenThread }) => {
  const [query, setQuery] = useState('');
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [open]);

  if (!open) return null;

  const submitQuestion = async (q: string) => {
    if (!q.trim() || !accountId) return;
    const trimmed = q.trim();
    setQuery('');
    const idx = exchanges.length;
    setExchanges((prev) => [...prev, { question: trimmed, loading: true }]);
    try {
      const res = await api.askInbox(accountId, trimmed);
      setExchanges((prev) => prev.map((ex, i) => (i === idx ? { ...ex, loading: false, response: res } : ex)));
    } catch (err) {
      setExchanges((prev) =>
        prev.map((ex, i) =>
          i === idx
            ? { ...ex, loading: false, error: err instanceof Error ? err.message : 'Something went wrong' }
            : ex
        )
      );
    }
  };

  return (
    <div
      className="modal-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-panel" style={{ maxWidth: 640, maxHeight: '82vh' }}>
        {/* Header */}
        <div
          style={{
            padding: '14px 18px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <MessageSquareText size={16} style={{ color: 'var(--icon-primary)' }} />
            <span style={{ font: 'var(--Title2-Emphasized)' }}>Ask your inbox</span>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        {/* Conversation Area */}
        <div style={{ flex: 1, overflowY: 'auto', padding: 18, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {exchanges.length === 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ font: 'var(--Body2)', color: 'var(--text-secondary)' }}>
                Ask anything across your emails. Every answer cites the exact source threads.
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {STARTER_QUESTIONS.map((sq) => (
                  <button
                    key={sq}
                    onClick={() => submitQuestion(sq)}
                    style={{
                      textAlign: 'left',
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-12)',
                      border: '1px solid var(--border-subtle)',
                      background: 'var(--fill-input)',
                      color: 'var(--text-primary)',
                      font: 'var(--Body2)',
                      cursor: 'pointer',
                    }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--fill-hover)')}
                    onMouseLeave={(e) => (e.currentTarget.style.background = 'var(--fill-input)')}
                  >
                    {sq}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            exchanges.map((ex, i) => (
              <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div
                  style={{
                    alignSelf: 'flex-end',
                    background: 'var(--fill-primary)',
                    color: 'var(--text-primary-inverse)',
                    padding: '8px 14px',
                    borderRadius: 'var(--radius-16)',
                    font: 'var(--Body2)',
                    maxWidth: '85%',
                  }}
                >
                  {ex.question}
                </div>

                <div
                  style={{
                    background: 'var(--fill-input)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 'var(--radius-16)',
                    padding: '14px 16px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  {ex.loading ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-secondary)' }}>
                      <Loader2 size={14} className="spin" />
                      <span>Searching your emails…</span>
                    </div>
                  ) : ex.error ? (
                    <div style={{ color: 'var(--state-error)' }}>{ex.error}</div>
                  ) : (
                    <>
                      {ex.response?.answer && (
                        <MarkdownText
                          content={ex.response.answer}
                          onCitationClick={(refIdx) => {
                            const match = ex.response?.citations.find((c) => c.refIndex === refIdx);
                            if (match) {
                              onOpenThread(match.threadId);
                              onClose();
                            }
                          }}
                        />
                      )}

                      {ex.response && ex.response.citations.length > 0 && (
                        <div
                          style={{
                            borderTop: '1px solid var(--border-subtle)',
                            paddingTop: 10,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                          }}
                        >
                          <div style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>Sources</div>
                          {ex.response.citations.map((c) => (
                            <button
                              key={`${c.threadId}-${c.refIndex}`}
                              onClick={() => {
                                onOpenThread(c.threadId);
                                onClose();
                              }}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 10,
                                padding: '8px 10px',
                                borderRadius: 'var(--radius-10)',
                                border: '1px solid var(--border-subtle)',
                                background: 'var(--fill-bg)',
                                cursor: 'pointer',
                                textAlign: 'left',
                              }}
                              onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--fill-hover)')}
                              onMouseLeave={(e) => (e.currentTarget.style.background = 'var(--fill-bg)')}
                            >
                              <div style={{ minWidth: 0 }}>
                                <div style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-primary)' }}>
                                  [{c.refIndex}] {c.subject}
                                </div>
                                <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                                  {c.fromName} · {c.sentAt.slice(0, 10)}
                                </div>
                              </div>
                              <ArrowUpRight size={14} style={{ color: 'var(--icon-secondary)', flexShrink: 0 }} />
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Input bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitQuestion(query);
          }}
          style={{
            padding: '12px 16px',
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <input
            ref={inputRef}
            className="input input-glass"
            style={{ height: 40, borderRadius: 'var(--radius-12)' }}
            placeholder="Ask a question about your emails…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button
            type="submit"
            className="btn btn-solid btn-sm"
            style={{ height: 40, padding: '0 14px', borderRadius: 'var(--radius-12)' }}
            disabled={!query.trim()}
          >
            <Send size={14} />
          </button>
        </form>
      </div>
    </div>
  );
};
