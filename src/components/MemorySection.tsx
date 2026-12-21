import React, { useEffect, useState } from 'react';
import { Brain, Plus, Search, Trash2, User } from 'lucide-react';
import { api } from '../api';
import type { MemoryItem } from '../types';

interface Props {
  autoMemoryEnabled: boolean;
  onToggleAutoMemory: (next: boolean) => void;
  onToast: (msg: string) => void;
}

type FilterTab = 'all' | 'contact' | 'preference' | 'fact';

export const MemorySection: React.FC<Props> = ({
  autoMemoryEnabled,
  onToggleAutoMemory,
  onToast,
}) => {
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [search, setSearch] = useState('');

  const [newCategory, setNewCategory] = useState<'fact' | 'preference' | 'contact'>('preference');
  const [newScopeKey, setNewScopeKey] = useState('');
  const [newContent, setNewContent] = useState('');
  const [saving, setSaving] = useState(false);

  const loadMemories = async () => {
    try {
      const res = await api.getMemories();
      setMemories(res.memories);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadMemories();
  }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newContent.trim() || saving) return;
    if (newCategory === 'contact' && !newScopeKey.includes('@')) {
      onToast('Enter a contact email address for contact memories');
      return;
    }
    setSaving(true);
    try {
      const res = await api.createMemory({
        category: newCategory,
        scopeKey: newCategory === 'contact' ? newScopeKey.trim() : '',
        content: newContent.trim(),
      });
      setMemories((prev) => [res.memory, ...prev.filter((m) => m.id !== res.memory.id)]);
      setNewContent('');
      setNewScopeKey('');
      onToast('Memory saved');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save memory');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: MemoryItem) => {
    setMemories((prev) => prev.filter((m) => m.id !== item.id));
    try {
      await api.deleteMemory(item.id);
      onToast(item.source === 'auto' ? 'Memory deleted — won’t be re-learned' : 'Memory deleted');
    } catch {
      void loadMemories();
      onToast('Could not delete memory');
    }
  };

  const visible = memories.filter((m) => {
    if (filter !== 'all' && m.category !== filter) return false;
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    return (
      m.content.toLowerCase().includes(q) ||
      m.scopeKey.toLowerCase().includes(q) ||
      (m.evidenceQuote || '').toLowerCase().includes(q)
    );
  });

  const preferenceCount = memories.filter((m) => m.category === 'preference' && m.source === 'explicit').length;

  const catLabel = (c: MemoryItem['category']) =>
    c === 'contact' ? 'Contact' : c === 'preference' ? 'Preference' : 'Fact';

  return (
    <section>
      <div className="setting-group-title">Email Memory</div>
      <div className="setting-list">
        {/* Auto-learn toggle */}
        <div className="setting-row">
          <div className="setting-row-left">
            <span className="setting-row-icon">
              <Brain size={17} />
            </span>
            <div>
              <div style={{ font: 'var(--Body2)' }}>Auto-learn durable email memory</div>
              <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                Silently remembers verified contact roles &amp; lasting facts; delete any item to prevent re-learning
              </div>
            </div>
          </div>
          <button
            type="button"
            className={`tiiny-switch ${autoMemoryEnabled ? 'on' : ''}`}
            onClick={() => onToggleAutoMemory(!autoMemoryEnabled)}
            role="switch"
            aria-checked={autoMemoryEnabled}
          >
            <span className="tiiny-switch-thumb" />
          </button>
        </div>

        {/* Quick add memory */}
        <form
          onSubmit={handleAdd}
          style={{
            padding: '12px 16px',
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <select
              className="input input-compact"
              style={{ width: 126 }}
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value as 'fact' | 'preference' | 'contact')}
              aria-label="Memory type"
            >
              <option value="preference">Preference</option>
              <option value="fact">Fact</option>
              <option value="contact">Contact</option>
            </select>
            {newCategory === 'contact' && (
              <input
                className="input input-compact"
                style={{ width: 200 }}
                placeholder="contact@company.com"
                value={newScopeKey}
                onChange={(e) => setNewScopeKey(e.target.value)}
              />
            )}
            <input
              className="input input-compact"
              style={{ flex: '1 1 220px' }}
              placeholder={
                newCategory === 'preference'
                  ? 'e.g. Keep English replies under 5 lines, skip filler greetings'
                  : newCategory === 'contact'
                    ? 'e.g. EN18031 lab contact at LC Future Center'
                    : 'e.g. Tiiny Inc is incorporated in Delaware'
              }
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
            />
            <button
              type="submit"
              className="btn btn-secondary btn-xs"
              style={{ height: 32, gap: 4 }}
              disabled={saving || !newContent.trim()}
            >
              <Plus size={13} />
              <span>Add</span>
            </button>
          </div>
        </form>

        {/* Filter bar + stored memories list */}
        <div
          style={{
            padding: '10px 16px 14px 16px',
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div className="segment-control">
              {(
                [
                  { id: 'all', label: `All (${memories.length})` },
                  { id: 'contact', label: 'Contacts' },
                  { id: 'preference', label: 'Preferences' },
                  { id: 'fact', label: 'Facts' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  className={`segment-item ${filter === tab.id ? 'selected' : ''}`}
                  onClick={() => setFilter(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {memories.length > 0 && (
              <div style={{ position: 'relative', width: 180 }}>
                <Search
                  size={13}
                  style={{
                    position: 'absolute',
                    left: 9,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    color: 'var(--text-tertiary)',
                  }}
                />
                <input
                  className="input input-compact"
                  style={{ paddingLeft: 28, height: 28, fontSize: 12 }}
                  placeholder="Filter memories…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            )}
          </div>

          {preferenceCount > 6 && (
            <div
              style={{
                fontSize: 11.5,
                color: 'var(--text-tertiary)',
                padding: '6px 10px',
                borderRadius: 'var(--radius-8)',
                background: 'var(--fill-bg)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              Tip: You have {preferenceCount} standing preferences. Keeping 3–6 crisp rules gives the sharpest adherence on local models — consider merging overlapping ones.
            </div>
          )}

          {loading ? (
            <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)', padding: '6px 0' }}>
              Loading memories…
            </div>
          ) : visible.length === 0 ? (
            <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)', padding: '6px 0' }}>
              {memories.length === 0
                ? 'No saved memories yet. Daily Mail will quietly learn verified contact roles as mail arrives, or tell Ask AI “Remember that…”.'
                : 'No matching memories.'}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {visible.map((m) => (
                <div
                  key={m.id}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '9px 11px',
                    borderRadius: 'var(--radius-8)',
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--fill-bg)',
                  }}
                >
                  <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span className="pill pill-neutral" style={{ fontSize: 10.5 }}>
                        {catLabel(m.category)}
                      </span>
                      {m.category === 'preference' && m.source === 'explicit' && !m.scopeKey && (
                        <span
                          className="pill"
                          style={{
                            fontSize: 10.5,
                            background: 'var(--blue-05)',
                            color: 'var(--blue)',
                            border: '1px solid var(--blue-15, var(--border-subtle))',
                          }}
                        >
                          Always applied
                        </span>
                      )}
                      {m.scopeKey && (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                            fontSize: 11.5,
                            color: 'var(--text-secondary)',
                          }}
                        >
                          <User size={11} />
                          <span>{m.scopeKey}</span>
                        </span>
                      )}
                      <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                        {m.source === 'explicit' ? 'Manual' : 'Auto'}
                      </span>
                    </div>
                    <div style={{ font: 'var(--Body2)', color: 'var(--text-primary)', lineHeight: '19px' }}>
                      {m.content}
                    </div>
                    {m.evidenceQuote && (
                      <div
                        style={{
                          fontSize: 11.5,
                          color: 'var(--text-tertiary)',
                          fontStyle: 'italic',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={m.evidenceQuote}
                      >
                        “{m.evidenceQuote}”
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 26, height: 26, flexShrink: 0, color: 'var(--text-tertiary)' }}
                    title="Delete memory (prevents re-learning)"
                    onClick={() => void handleDelete(m)}
                  >
                    <Trash2 size={13.5} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
