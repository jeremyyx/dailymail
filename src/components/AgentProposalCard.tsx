import React, { useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Clock,
  Loader2,
  Mail,
  MailOpen,
  RotateCcw,
  Star,
  Tag,
  Trash2,
} from 'lucide-react';
import { api } from '../api';
import type { AgentBatchProposal, BatchEmailActionType, BatchUndoToken } from '../types';

interface Props {
  proposal: AgentBatchProposal;
  onOpenThread: (threadId: string) => void;
  onInboxMutated?: () => void;
}

function ActionIcon({ action, size = 14 }: { action: BatchEmailActionType; size?: number }) {
  switch (action) {
    case 'trash':
      return <Trash2 size={size} />;
    case 'archive':
      return <Archive size={size} />;
    case 'mark_read':
      return <MailOpen size={size} />;
    case 'mark_unread':
      return <Mail size={size} />;
    case 'star':
      return <Star size={size} />;
    case 'snooze':
      return <Clock size={size} />;
    case 'label':
      return <Tag size={size} />;
  }
}

function actionVerb(action: BatchEmailActionType, count: number, labelName?: string | null): string {
  switch (action) {
    case 'trash':
      return `Move ${count} to Trash`;
    case 'archive':
      return `Archive ${count} email${count === 1 ? '' : 's'}`;
    case 'mark_read':
      return `Mark ${count} read`;
    case 'mark_unread':
      return `Mark ${count} unread`;
    case 'star':
      return `Star ${count} email${count === 1 ? '' : 's'}`;
    case 'snooze':
      return `Snooze ${count} email${count === 1 ? '' : 's'}`;
    case 'label':
      return `Tag ${count} as "${labelName || 'Label'}"`;
  }
}

function doneLabel(action: BatchEmailActionType, count: number, mutedCount: number, labelName?: string | null): string {
  const base = (() => {
    switch (action) {
      case 'trash':
        return `Moved ${count} email${count === 1 ? '' : 's'} to Trash`;
      case 'archive':
        return `Archived ${count} email${count === 1 ? '' : 's'}`;
      case 'mark_read':
        return `Marked ${count} email${count === 1 ? '' : 's'} as read`;
      case 'mark_unread':
        return `Marked ${count} email${count === 1 ? '' : 's'} as unread`;
      case 'star':
        return `Starred ${count} email${count === 1 ? '' : 's'}`;
      case 'snooze':
        return `Snoozed ${count} email${count === 1 ? '' : 's'}`;
      case 'label':
        return `Applied "${labelName || 'Label'}" to ${count} email${count === 1 ? '' : 's'}`;
    }
  })();
  return mutedCount > 0 ? `${base} · Muted ${mutedCount} sender${mutedCount === 1 ? '' : 's'}` : base;
}

export const AgentProposalCard: React.FC<Props> = ({ proposal, onOpenThread, onInboxMutated }) => {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(proposal.items.filter((i) => i.selected).map((i) => i.threadId))
  );
  const [muteSenders, setMuteSenders] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [executed, setExecuted] = useState<{ count: number; mutedCount: number; undo: BatchUndoToken } | null>(null);
  const [undone, setUndone] = useState(false);

  const selectedCount = selectedIds.size;
  const totalCount = proposal.items.length;

  const toggleId = (tid: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(tid)) next.delete(tid);
      else next.add(tid);
      return next;
    });
  };

  const toggleAll = () => {
    if (selectedCount === totalCount) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(proposal.items.map((i) => i.threadId)));
    }
  };

  const handleConfirm = async () => {
    if (selectedCount === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.executeAgentBatch({
        action: proposal.action,
        threadIds: Array.from(selectedIds),
        labelName: proposal.labelName,
        snoozeHours: proposal.snoozeHours,
        muteSenders: proposal.suggestMuteSenders ? muteSenders : false,
      });
      setExecuted({ count: res.count, mutedCount: res.mutedCount, undo: res.undo });
      setUndone(false);
      onInboxMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Execution failed');
    } finally {
      setBusy(false);
    }
  };

  const handleUndo = async () => {
    if (!executed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.undoAgentBatch(executed.undo);
      setUndone(true);
      setExecuted(null);
      onInboxMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Undo failed');
    } finally {
      setBusy(false);
    }
  };

  if (proposal.items.length === 0) return null;

  if (executed) {
    return (
      <div
        style={{
          padding: '10px 12px',
          borderRadius: 'var(--radius-10)',
          border: '1px solid var(--green-20)',
          background: 'var(--green-05)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, fontWeight: 580, color: 'var(--text-primary)' }}>
          <CheckCircle2 size={14} style={{ color: 'var(--green)', flexShrink: 0 }} />
          <span>{doneLabel(proposal.action, executed.count, executed.mutedCount, proposal.labelName)}</span>
        </div>
        <button
          type="button"
          className="btn btn-outline btn-xs"
          disabled={busy}
          onClick={handleUndo}
        >
          <RotateCcw size={11} />
          <span>{busy ? 'Undoing…' : 'Undo'}</span>
        </button>
      </div>
    );
  }

  const isDestructive = proposal.action === 'trash';

  return (
    <div
      style={{
        borderRadius: 'var(--radius-10)',
        border: `1px solid ${isDestructive ? 'var(--red-20)' : 'var(--border-default)'}`,
        background: 'var(--fill-container)',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: '9px 12px',
          borderBottom: '1px solid var(--border-subtle)',
          background: isDestructive ? 'var(--red-05)' : 'var(--fill-bg)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <span style={{ color: isDestructive ? 'var(--red)' : 'var(--blue)', display: 'inline-flex', flexShrink: 0 }}>
            <ActionIcon action={proposal.action} size={14} />
          </span>
          <span style={{ fontSize: 12.5, fontWeight: 620, color: 'var(--text-primary)' }}>{proposal.title}</span>
          <span className="pill pill-neutral" style={{ fontSize: 10.5 }}>
            {selectedCount} / {totalCount} selected
          </span>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          style={{ fontSize: 11 }}
          onClick={toggleAll}
        >
          {selectedCount === totalCount ? 'Deselect all' : 'Select all'}
        </button>
      </div>

      {/* Checkable Email List */}
      <div style={{ maxHeight: 230, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
        {proposal.items.map((item, idx) => {
          const checked = selectedIds.has(item.threadId);
          return (
            <div
              key={item.threadId}
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 9,
                padding: '8px 12px',
                borderTop: idx > 0 ? '1px solid var(--border-subtle)' : undefined,
                background: checked ? 'transparent' : 'var(--fill-bg)',
                opacity: checked ? 1 : 0.72,
              }}
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={() => toggleId(item.threadId)}
                style={{ marginTop: 3, cursor: 'pointer', accentColor: isDestructive ? 'var(--red)' : 'var(--blue)' }}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => onOpenThread(item.threadId)}
                    style={{
                      background: 'none',
                      border: 'none',
                      padding: 0,
                      textAlign: 'left',
                      fontSize: 12.5,
                      fontWeight: 560,
                      color: 'var(--text-primary)',
                      cursor: 'pointer',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title="Open conversation"
                  >
                    {item.subject}
                  </button>
                  <span style={{ fontSize: 11, color: 'var(--text-tertiary)', flexShrink: 0 }}>{item.date}</span>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)', marginTop: 1 }}>
                  {item.fromName}
                  {item.reason ? ` · ${item.reason}` : ''}
                </div>
              </div>
              {!item.selected && (
                <span
                  className="pill"
                  style={{
                    fontSize: 10,
                    background: 'var(--orange-10)',
                    color: 'var(--orange)',
                    flexShrink: 0,
                  }}
                >
                  Kept
                </span>
              )}
            </div>
          );
        })}
      </div>

      {/* Footer */}
      <div
        style={{
          padding: '9px 12px',
          borderTop: '1px solid var(--border-subtle)',
          background: 'var(--fill-bg)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div>
          {proposal.suggestMuteSenders && (proposal.action === 'trash' || proposal.action === 'archive') ? (
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 11.5,
                color: 'var(--text-secondary)',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={muteSenders}
                onChange={(e) => setMuteSenders(e.target.checked)}
              />
              <span>Auto-archive future mail from these senders</span>
            </label>
          ) : undone ? (
            <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>Restored — ready to re-apply</span>
          ) : (
            <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>Reversible with instant Undo</span>
          )}
        </div>

        <button
          type="button"
          className="btn btn-xs"
          disabled={selectedCount === 0 || busy}
          onClick={handleConfirm}
          style={{
            height: 28,
            padding: '0 12px',
            gap: 5,
            background: isDestructive ? 'var(--red)' : 'var(--fill-primary)',
            color: '#fff',
            border: 'none',
            borderRadius: 'var(--radius-8)',
            fontWeight: 600,
            cursor: selectedCount === 0 || busy ? 'not-allowed' : 'pointer',
            opacity: selectedCount === 0 || busy ? 0.5 : 1,
          }}
        >
          {busy ? <Loader2 size={12} className="spin" /> : <ActionIcon action={proposal.action} size={12} />}
          <span>{busy ? 'Applying…' : actionVerb(proposal.action, selectedCount, proposal.labelName)}</span>
        </button>
      </div>

      {error && (
        <div style={{ padding: '6px 12px', fontSize: 11.5, color: 'var(--state-error)', background: 'var(--red-05)' }}>
          {error}
        </div>
      )}
    </div>
  );
};
