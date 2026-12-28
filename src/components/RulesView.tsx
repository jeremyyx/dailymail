import React, { useEffect, useState } from 'react';
import { AlertTriangle, BellRing, Play, Plus, Tag, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { AiRule, NotificationChannel, ThreadLabel } from '../types';

interface Props {
  rules: AiRule[];
  labels: ThreadLabel[];
  onRefreshRules: () => void;
  onRefreshLabels: () => void;
  onApplyRules: () => void;
  organizing: boolean;
  onToast: (msg: string) => void;
}

export const RulesView: React.FC<Props> = ({
  rules,
  labels,
  onRefreshRules,
  onRefreshLabels,
  onApplyRules,
  organizing,
  onToast,
}) => {
  const [name, setName] = useState('');
  const [instruction, setInstruction] = useState('');
  const [actionType, setActionType] = useState<AiRule['actionType']>('categorize');
  const [targetCategory, setTargetCategory] = useState<string>('digest');
  const [notifyChannelId, setNotifyChannelId] = useState<string>('');
  const [targetLabelId, setTargetLabelId] = useState<string>('');
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    onRefreshRules();
    onRefreshLabels();
    void api
      .getNotificationChannels()
      .then((res) => setChannels(res.channels))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (actionType !== 'label') return;
    if (labels.length === 0) {
      if (targetLabelId) setTargetLabelId('');
      return;
    }
    if (!targetLabelId || !labels.some((l) => l.id === targetLabelId)) {
      setTargetLabelId(labels[0].id);
    }
  }, [actionType, labels, targetLabelId]);

  const selectedLabel = labels.find((l) => l.id === targetLabelId) || null;
  const labelRequirementMet = actionType !== 'label' || Boolean(selectedLabel);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !instruction.trim() || !labelRequirementMet) return;
    setCreating(true);
    try {
      await api.createRule({
        name: name.trim(),
        instruction: instruction.trim(),
        actionType,
        targetCategory: actionType === 'categorize' ? targetCategory : null,
        notifyChannelId: actionType === 'notify' ? notifyChannelId || null : null,
        targetLabelId: actionType === 'label' ? targetLabelId : null,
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

  const handleReassignLabel = async (rule: AiRule, nextLabelId: string) => {
    if (!nextLabelId) return;
    try {
      await api.updateRule(rule.id, { targetLabelId: nextLabelId });
      onRefreshRules();
      const chosen = labels.find((l) => l.id === nextLabelId);
      onToast(chosen ? `Updated target label to "${chosen.name}"` : 'Updated target label');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not update target label');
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
              placeholder="Rule name (e.g. Tag invoices for Finance review)"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <select
              className="input input-compact"
              value={actionType}
              onChange={(e) => setActionType(e.target.value as AiRule['actionType'])}
            >
              <option value="categorize">Move to split</option>
              <option value="label">Apply label</option>
              <option value="notify">Notify via IM</option>
              <option value="star">Star & surface</option>
              <option value="highlight">Mark urgent</option>
              <option value="extract">Extract details</option>
              <option value="archive">Auto-archive</option>
            </select>
          </div>

          {actionType === 'label' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ font: 'var(--Label-regular)', color: 'var(--text-secondary)' }}>Target label:</span>
              {labels.length > 0 ? (
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <span
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: 99,
                      background: selectedLabel?.color || 'var(--blue)',
                      flexShrink: 0,
                    }}
                  />
                  <select
                    className="input input-compact"
                    style={{ minWidth: 200, maxWidth: 280 }}
                    value={targetLabelId}
                    onChange={(e) => setTargetLabelId(e.target.value)}
                    aria-label="Target label"
                  >
                    {labels.map((lbl) => (
                      <option key={lbl.id} value={lbl.id}>
                        {lbl.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <span style={{ fontSize: 12, color: 'var(--orange)' }}>
                  Create a label in the sidebar first to use Apply label rules.
                </span>
              )}
            </div>
          )}

          {actionType === 'notify' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ font: 'var(--Label-regular)', color: 'var(--text-secondary)' }}>Push channel:</span>
              <select
                className="input input-compact"
                style={{ maxWidth: 260 }}
                value={notifyChannelId}
                onChange={(e) => setNotifyChannelId(e.target.value)}
              >
                <option value="">All active IM channels (Slack / Teams / Telegram / Feishu)</option>
                {channels.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    {ch.name} ({ch.provider.toUpperCase()})
                  </option>
                ))}
              </select>
              {channels.length === 0 && (
                <span style={{ fontSize: 11.5, color: 'var(--orange)' }}>
                  Connect a channel in Settings → Autopilot push to deliver alerts
                </span>
              )}
            </div>
          )}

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
            placeholder="Describe what to match in plain English… e.g. “When a thread contains an invoice or payment receipt, apply the Finance review label.”"
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
          />

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="submit"
              className="btn btn-solid btn-sm"
              disabled={creating || !name.trim() || !instruction.trim() || !labelRequirementMet}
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
                    {rule.actionType === 'notify' ? (
                      <span
                        className="pill"
                        style={{
                          background: 'var(--blue-10)',
                          color: 'var(--blue)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                        }}
                      >
                        <BellRing size={11} />
                        <span>
                          Notify · {rule.notifyChannelName || 'All active IM channels'}
                        </span>
                      </span>
                    ) : rule.actionType === 'label' ? (
                      rule.targetLabelMissing ? (
                        <span
                          className="pill"
                          style={{
                            background: 'rgba(245, 158, 11, 0.14)',
                            color: 'var(--orange)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <AlertTriangle size={11} />
                          <span>Label unavailable</span>
                        </span>
                      ) : (
                        <span
                          className="pill pill-neutral"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                          }}
                        >
                          <span
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 99,
                              background: rule.targetLabelColor || 'var(--blue)',
                              flexShrink: 0,
                            }}
                          />
                          <Tag size={10} style={{ opacity: 0.7 }} />
                          <span>Apply label · {rule.targetLabelName}</span>
                        </span>
                      )
                    ) : (
                      <span className="pill pill-neutral">{rule.actionType}</span>
                    )}
                    {rule.matchedCount > 0 && (
                      <span className="pill pill-blue">{rule.matchedCount} matched</span>
                    )}
                  </div>
                  <div style={{ font: 'var(--Body2)', color: 'var(--text-secondary)' }}>{rule.instruction}</div>
                  {rule.actionType === 'label' && rule.targetLabelMissing && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        flexWrap: 'wrap',
                        marginTop: 4,
                        fontSize: 12,
                        color: 'var(--orange)',
                      }}
                    >
                      <span>Selected label was deleted — this rule is skipped during Organize.</span>
                      {labels.length > 0 && (
                        <select
                          className="input input-compact"
                          style={{ width: 'auto', minWidth: 160, height: 26, fontSize: 12 }}
                          defaultValue=""
                          aria-label={`Choose replacement label for ${rule.name}`}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val) void handleReassignLabel(rule, val);
                          }}
                        >
                          <option value="" disabled>
                            Choose replacement label…
                          </option>
                          {labels.map((lbl) => (
                            <option key={lbl.id} value={lbl.id}>
                              {lbl.name}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  )}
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
