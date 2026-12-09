import React from 'react';
import { X } from 'lucide-react';

export interface ToastMessage {
  id: string;
  text: string;
  actionLabel?: string;
  onAction?: () => void;
}

interface Props {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}

export const ToastStack: React.FC<Props> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;
  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {toasts.slice(0, 2).map((t) => (
        <div key={t.id} className="toast-item">
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.text}</span>
          {t.actionLabel && t.onAction && (
            <button
              className="btn btn-xs"
              style={{
                background: 'rgba(128, 128, 140, 0.22)',
                color: 'var(--text-primary-inverse)',
                borderColor: 'transparent',
                height: 22,
                padding: '0 8px',
                borderRadius: 'var(--radius-6)',
                fontWeight: 600,
              }}
              onClick={() => {
                t.onAction?.();
                onDismiss(t.id);
              }}
            >
              {t.actionLabel}
            </button>
          )}
          <button
            onClick={() => onDismiss(t.id)}
            aria-label="Dismiss"
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--icon-primary-inverse)',
              opacity: 0.7,
              cursor: 'pointer',
              display: 'inline-flex',
              padding: 2,
            }}
          >
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
};
