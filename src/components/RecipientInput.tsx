import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { api } from '../api';
import type { ContactItem } from '../types';

export interface RecipientChip {
  name?: string;
  email: string;
}

interface Props {
  accountId: string;
  label: string;
  value: RecipientChip[];
  onChange: (next: RecipientChip[]) => void;
  placeholder?: string;
  isExternalEmail?: (email: string) => boolean;
}

export const RecipientInput: React.FC<Props> = ({
  accountId,
  label,
  value,
  onChange,
  placeholder,
  isExternalEmail,
}) => {
  const [text, setText] = useState('');
  const [suggestions, setSuggestions] = useState<ContactItem[]>([]);
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open && !text.trim()) return;
    let alive = true;
    const t = setTimeout(() => {
      void api
        .getContacts(accountId, text.trim())
        .then((res) => {
          if (!alive) return;
          const existing = new Set(value.map((v) => v.email.toLowerCase()));
          setSuggestions(res.contacts.filter((c) => !existing.has(c.email.toLowerCase())));
          setActiveIdx(0);
        })
        .catch(() => {});
    }, 100);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [accountId, text, open, value]);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, []);

  const addRecipient = (item: RecipientChip) => {
    const cleanEmail = item.email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) return;
    if (value.some((v) => v.email.toLowerCase() === cleanEmail)) {
      setText('');
      return;
    }
    onChange([...value, { name: item.name, email: cleanEmail }]);
    setText('');
    setOpen(false);
  };

  const commitRawText = () => {
    const trimmed = text.trim().replace(/[,;]+$/, '');
    if (trimmed && trimmed.includes('@')) {
      addRecipient({ email: trimmed });
    }
  };

  return (
    <div ref={wrapRef} style={{ position: 'relative' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 5,
          minHeight: 32,
          padding: '3px 8px',
          borderRadius: 'var(--radius-8)',
          border: '1px solid var(--border-default)',
          background: 'var(--fill-input)',
        }}
      >
        <span
          style={{
            font: 'var(--Label-Emphasized)',
            color: 'var(--text-tertiary)',
            minWidth: 26,
            userSelect: 'none',
          }}
        >
          {label}
        </span>

        {value.map((r) => {
          const external = isExternalEmail ? isExternalEmail(r.email) : false;
          return (
            <span
              key={r.email}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '1px 7px',
                borderRadius: 'var(--radius-full)',
                background: external ? 'rgba(255, 141, 40, 0.14)' : 'var(--fill-hover)',
                border: external ? '1px solid rgba(255, 141, 40, 0.38)' : '1px solid transparent',
                font: 'var(--Label-regular)',
                color: external ? 'var(--state-warning)' : 'var(--text-primary)',
                maxWidth: 260,
              }}
              title={external ? `External recipient: ${r.email}` : r.email}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {r.name && r.name !== r.email ? `${r.name} <${r.email}>` : r.email}
              </span>
              {external && (
                <span style={{ fontSize: 10, fontWeight: 600, opacity: 0.9 }}>Ext</span>
              )}
              <button
                type="button"
                onClick={() => onChange(value.filter((x) => x.email !== r.email))}
                aria-label={`Remove ${r.email}`}
                style={{
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  cursor: 'pointer',
                  color: external ? 'var(--state-warning)' : 'var(--icon-secondary)',
                  display: 'inline-flex',
                }}
              >
                <X size={11} />
              </button>
            </span>
          );
        })}

        <input
          value={text}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
          }}
          onBlur={() => {
            setTimeout(() => commitRawText(), 150);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && suggestions.length > 0) {
              e.preventDefault();
              setActiveIdx((i) => (i + 1) % suggestions.length);
            } else if (e.key === 'ArrowUp' && suggestions.length > 0) {
              e.preventDefault();
              setActiveIdx((i) => (i - 1 + suggestions.length) % suggestions.length);
            } else if (e.key === 'Enter' || e.key === ',' || e.key === 'Tab') {
              if (open && suggestions[activeIdx] && text.trim()) {
                e.preventDefault();
                addRecipient({ name: suggestions[activeIdx].name, email: suggestions[activeIdx].email });
              } else if (text.trim().includes('@')) {
                e.preventDefault();
                commitRawText();
              }
            } else if (e.key === 'Backspace' && !text && value.length > 0) {
              onChange(value.slice(0, -1));
            }
          }}
          placeholder={value.length === 0 ? placeholder || 'Add email…' : ''}
          style={{
            flex: 1,
            minWidth: 110,
            border: 'none',
            background: 'transparent',
            color: 'var(--text-primary)',
            font: 'var(--Body2)',
            padding: '2px 0',
          }}
        />
      </div>

      {open && suggestions.length > 0 && (
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: 'calc(100% + 4px)',
            zIndex: 60,
            background: 'var(--floating-glass-bg)',
            backdropFilter: 'blur(60px)',
            WebkitBackdropFilter: 'blur(60px)',
            borderRadius: 'var(--radius-12)',
            boxShadow: 'var(--shadow-dropdown)',
            padding: 4,
            maxHeight: 200,
            overflowY: 'auto',
          }}
        >
          {suggestions.map((s, idx) => (
            <button
              key={s.email}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                addRecipient({ name: s.name, email: s.email });
              }}
              style={{
                width: '100%',
                textAlign: 'left',
                border: 'none',
                borderRadius: 'var(--radius-8)',
                padding: '6px 10px',
                cursor: 'pointer',
                background: idx === activeIdx ? 'var(--fill-hover)' : 'transparent',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <span style={{ font: 'var(--Body2)', color: 'var(--text-primary)', fontWeight: 500 }}>
                {s.name}
              </span>
              <span style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>{s.email}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
