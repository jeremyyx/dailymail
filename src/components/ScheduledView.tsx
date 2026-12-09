import React from 'react';
import { Clock, RotateCcw, Send } from 'lucide-react';
import type { ScheduledSend } from '../types';

interface Props {
  items: ScheduledSend[];
  onCancel: (id: string) => void;
  onRefresh: () => void;
}

export const ScheduledView: React.FC<Props> = ({ items, onCancel, onRefresh }) => {
  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: '28px 36px 48px 36px', background: 'var(--fill-bg)' }}>
      <div style={{ maxWidth: 740, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <h1 style={{ font: 'var(--Large-Title-Emphasized)', margin: '0 0 4px 0' }}>Scheduled sends</h1>
            <p style={{ font: 'var(--Body2)', color: 'var(--text-secondary)', margin: 0 }}>
              Outgoing emails queued for later delivery. Cancel anytime to move back to drafts.
            </p>
          </div>
          <button className="btn btn-outline btn-sm" onClick={onRefresh}>
            Refresh
          </button>
        </div>

        {items.length === 0 ? (
          <div
            style={{
              background: 'var(--fill-container)',
              border: '1px solid var(--border-default)',
              boxShadow: 'var(--shadow-card)',
              borderRadius: 'var(--radius-12)',
              padding: '44px 20px',
              textAlign: 'center',
              color: 'var(--text-tertiary)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <Send size={24} strokeWidth={1.5} />
            <div style={{ font: 'var(--Title2-regular)', color: 'var(--text-secondary)' }}>No scheduled emails</div>
            <div style={{ font: 'var(--Label-regular)' }}>
              Use the clock icon next to Send in any reply or new message to schedule delivery.
            </div>
          </div>
        ) : (
          <div className="setting-list">
            {items.map((item) => (
              <div key={item.id} className="setting-row" style={{ alignItems: 'flex-start', padding: '14px 0' }}>
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ font: 'var(--Title2-Emphasized)', color: 'var(--text-primary)' }}>{item.subject}</span>
                    <span className={`pill ${item.status === 'failed' ? 'pill-red' : 'pill-blue'}`}>
                      <Clock size={10} />
                      {item.status === 'failed'
                        ? 'Failed'
                        : new Date(item.sendAt).toLocaleString('en-US', {
                            month: 'short',
                            day: 'numeric',
                            hour: 'numeric',
                            minute: '2-digit',
                          })}
                    </span>
                  </div>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-secondary)' }}>
                    To: {item.to.map((r) => r.email).join(', ')}
                    {item.cc.length > 0 ? ` · CC: ${item.cc.map((r) => r.email).join(', ')}` : ''}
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
                    {item.bodyText}
                  </div>
                  {item.error && (
                    <div style={{ font: 'var(--Label-Emphasized)', color: 'var(--state-error)' }}>{item.error}</div>
                  )}
                </div>

                {item.status === 'pending' && (
                  <button className="btn btn-outline btn-xs" style={{ height: 28 }} onClick={() => onCancel(item.id)}>
                    <RotateCcw size={12} />
                    <span>Cancel send</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
