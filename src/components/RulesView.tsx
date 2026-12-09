import React, { useState } from 'react';
import { Play, Plus, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { AiRule } from '../types';

interface Props {
  rules: AiRule[];
  onRefreshRules: () => void;
  onApplyRules: () => void;
  organizing: boolean;
  onToast: (msg: string) => void;
}

export const RulesView: React.FC<Props> = ({
  rules,
  onRefreshRules,
  onApplyRules,
  organizing,
  onToast,
}) => {
  const [name, setName] = useState('');
  const [instruction, setInstruction] = useState('');
  const [actionType, setActionType] = useState<AiRule['actionType']>('categorize');
  const [targetCategory, setTargetCategory] = useState<string>('digest');
  const [creating, setCreating] = useState(false);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !instruction.trim()) return;
    setCreating(true);
    try {
      await api.createRule({
        name: name.trim(),
        instruction: instruction.trim(),
        actionType,
        targetCategory: actionType === 'categorize' ? targetCategory : null,
      });
      setName('');
      setInstruction('');
      onRefreshRules();
      onToast('Rule created');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to create rule');
    } finally {
      setCreating(false);
    }
  };

  const handleToggle = async (rule: AiRule) => {
    try {
      await api.updateRule(rule.id, { enabled: !rule.enabled });
      onRefreshRules();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not update rule');
    }
  };

  const handleDelete = async (rule: AiRule) => {
    try {
      await api.deleteRule(rule.id);
      onRefreshRules();
      onToast(`Removed "${rule.name}"`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not delete rule');
    }
  };

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: '28px 36px 48px 36px', background: 'var(--fill-bg)' }}>
      <div style={{ maxWidth: 740, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 24 }}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16 }}>
          <div>
            <h1 style={{ font: 'var(--Large-Title-Emphasized)', margin: '0 0 4px 0' }}>AI rules</h1>
            <p style={{ font: 'var(--Body2)', color: 'var(--text-secondary)', margin: 0 }}>
              Describe how your personal AI should organize incoming mail in plain English.
            </p>
          </div>
          <button className="btn btn-solid btn-sm" onClick={onApplyRules} disabled={organizing}>
            <Play size={13} />
            <span>{organizing ? 'Applying rules…' : 'Run rules on inbox'}</span>
          </button>
        </div>

        {/* Create new rule card */}
        <form
          onSubmit={handleCreate}
          style={{
            background: 'var(--fill-container)',
            border: '1px solid var(--border-default)',
            boxShadow: 'var(--shadow-card)',
            borderRadius: 'var(--radius-12)',
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <div style={{ font: 'var(--Title2-Emphasized)' }}>Add a natural-language rule</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 160px', gap: 10 }}>
            <input
              className="input input-compact"
              placeholder="Rule name (e.g. Highlight tax & legal mail)"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <select
              className="input input-compact"
              value={actionType}
              onChange={(e) => setActionType(e.target.value as AiRule['actionType'])}
            >
              <option value="categorize">Move to split</option>
              <option value="star">Star & surface</option>
              <option value="highlight">Mark urgent</option>
              <option value="extract">Extract details</option>
              <option value="archive">Auto-archive</option>
            </select>
          </div>

          {actionType === 'categorize' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ font: 'var(--Label-regular)', color: 'var(--text-secondary)' }}>Target split:</span>
              <div className="segment-control">
                {(['priority', 'fyi', 'digest'] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`segment-item ${targetCategory === cat ? 'selected' : ''}`}
                    onClick={() => setTargetCategory(cat)}
                  >
                    {cat === 'fyi' ? 'FYI' : cat.charAt(0).toUpperCase() + cat.slice(1)}
                  </button>
                ))}
              </div>
            </div>
          )}

          <textarea
            className="textarea"
            rows={3}
            placeholder="Describe what to match in plain English… e.g. “Any email about apartment lease, rent, or tax filings should be starred immediately.”"
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
          />

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="submit"
              className="btn btn-solid btn-sm"
              disabled={creating || !name.trim() || !instruction.trim()}
            >
              <Plus size={14} />
              <span>{creating ? 'Adding…' : 'Add rule'}</span>
            </button>
          </div>
        </form>

        {/* Active Rules List */}
        <div>
          <div className="setting-group-title">Active rules ({rules.filter((r) => r.enabled).length})</div>
          <div className="setting-list">
            {rules.map((rule) => (
              <div key={rule.id} className="setting-row" style={{ alignItems: 'flex-start', padding: '14px 0' }}>
                <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ font: 'var(--Title2-Emphasized)', color: 'var(--text-primary)' }}>{rule.name}</span>
                    <span className="pill pill-neutral">{rule.actionType}</span>
                    {rule.matchedCount > 0 && (
                      <span className="pill pill-blue">{rule.matchedCount} matched</span>
                    )}
                  </div>
                  <div style={{ font: 'var(--Body2)', color: 'var(--text-secondary)' }}>{rule.instruction}</div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 2 }}>
                  <button
                    className={`tiiny-switch ${rule.enabled ? 'on' : ''}`}
                    onClick={() => handleToggle(rule)}
                    role="switch"
                    aria-checked={rule.enabled}
                    aria-label={`Toggle ${rule.name}`}
                  >
                    <span className="tiiny-switch-thumb" />
                  </button>
                  {!rule.isPreset && (
                    <button
                      className="icon-btn"
                      onClick={() => handleDelete(rule)}
                      title="Delete rule"
                      aria-label={`Delete ${rule.name}`}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
