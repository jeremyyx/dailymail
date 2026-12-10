import React from 'react';
import { Keyboard, X } from 'lucide-react';

interface Props {
  open: boolean;
  onClose: () => void;
}

const GROUPS: Array<{ title: string; items: Array<{ keys: string[]; label: string }> }> = [
  {
    title: 'Command & Navigation',
    items: [
      { keys: ['⌘', 'K'], label: 'Command Palette & Ask AI (Tab to switch)' },
      { keys: ['J', 'K'], label: 'Move cursor / step next & previous conversation' },
      { keys: ['↵'], label: 'Open side-peek preview (double-click for full width)' },
      { keys: ['\\'], label: 'Toggle side-peek split ↔ full-width reader' },
      { keys: ['Esc'], label: 'Close side-peek / return to full-width stream' },
      { keys: ['G', 'I'], label: 'Go to Inbox stream' },
      { keys: ['G', 'T'], label: 'Go to Today briefing' },
      { keys: ['G', 'X'], label: 'Go to Expenses & Invoices' },
      { keys: ['G', 'D'], label: 'Go to Drafts' },
      { keys: ['G', 'S'], label: 'Go to Snoozed' },
      { keys: ['?'], label: 'Show / hide keyboard shortcuts' },
    ],
  },
  {
    title: 'Instant Actions (0ms Optimistic)',
    items: [
      { keys: ['E'], label: 'Archive & auto-advance to next email' },
      { keys: ['S'], label: 'Star / unstar conversation' },
      { keys: ['U'], label: 'Mark unread / read' },
      { keys: ['H'], label: 'Snooze conversation' },
      { keys: ['L'], label: 'Add or remove labels' },
      { keys: ['#'], label: 'Move to Trash & auto-advance' },
      { keys: ['Z'], label: 'Undo last archive, trash, or snooze' },
    ],
  },
  {
    title: 'Reply & Compose',
    items: [
      { keys: ['C'], label: 'Compose new email' },
      { keys: ['R'], label: 'Reply to sender (or edit ready draft)' },
      { keys: ['A'], label: 'Reply all' },
      { keys: ['F'], label: 'Forward conversation' },
      { keys: ['⌘', 'Enter'], label: 'Send email (works directly on ready drafts)' },
      { keys: ['⌘', 'V'], label: 'Paste screenshot directly as attachment' },
    ],
  },
];

export const ShortcutsModal: React.FC<Props> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div
      className="modal-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-panel" style={{ maxWidth: 520 }}>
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
            <Keyboard size={16} />
            <span style={{ font: 'var(--Title2-Emphasized)' }}>Keyboard shortcuts</span>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 16, overflowY: 'auto' }}>
          {GROUPS.map((group) => (
            <div key={group.title} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>{group.title}</div>
              <div
                style={{
                  background: 'var(--fill-bg)',
                  borderRadius: 'var(--radius-12)',
                  border: '1px solid var(--border-subtle)',
                  overflow: 'hidden',
                }}
              >
                {group.items.map((item, idx) => (
                  <div
                    key={item.label}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '8px 12px',
                      borderTop: idx > 0 ? '1px solid var(--border-subtle)' : 'none',
                    }}
                  >
                    <span style={{ font: 'var(--Body2)', color: 'var(--text-primary)' }}>{item.label}</span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      {item.keys.map((k) => (
                        <kbd
                          key={k}
                          style={{
                            minWidth: 22,
                            height: 22,
                            padding: '0 6px',
                            borderRadius: 'var(--radius-6)',
                            background: 'var(--fill-control-surface)',
                            border: '1px solid var(--border-default)',
                            boxShadow: '0 1px 0 var(--border-subtle)',
                            font: 'var(--Label-Emphasized)',
                            color: 'var(--text-primary)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          {k}
                        </kbd>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
