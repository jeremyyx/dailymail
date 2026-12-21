import React, { useEffect, useState } from 'react';
import {
  Bell,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Compass,
  FileSearch,
  Globe,
  KeyRound,
  Mail,
  Moon,
  Pencil,
  Plus,
  Receipt,
  RefreshCw,
  Server,
  Shield,
  ShieldAlert,
  Slash,
  Sun,
  Trash2,
  User,
  UserCheck,
  X,
} from 'lucide-react';
import { api } from '../api';
import { AutopilotChannelsSection } from './AutopilotChannelsSection';
import { CalendarQuickConnect } from './CalendarQuickConnect';
import { MemorySection } from './MemorySection';
import type {
  AiModelInfo,
  AiProviderConfig,
  CalendarSource,
  FreeSlot,
  MailAccount,
  OAuthCapabilities,
  PersonalProfile,
  ReplySnippet,
  SenderPreference,
} from '../types';

interface Props {
  accounts: MailAccount[];
  profile: PersonalProfile | null;
  onProfileUpdated: (p: PersonalProfile) => void;
  onAccountsChanged: () => void;
  onOpenConnect: (provider?: string, oauthSetup?: boolean) => void;
  onReplayOnboarding?: () => void;
  onToast: (msg: string) => void;
}

export const SettingsView: React.FC<Props> = ({
  accounts,
  profile,
  onProfileUpdated,
  onAccountsChanged,
  onOpenConnect,
  onReplayOnboarding,
  onToast,
}) => {
  const [form, setForm] = useState<PersonalProfile | null>(profile);
  const [oauth, setOauth] = useState<OAuthCapabilities | null>(null);
  const [aiCfg, setAiCfg] = useState<AiProviderConfig | null>(null);
  const [aiExpanded, setAiExpanded] = useState(false);
  const [aiBaseUrl, setAiBaseUrl] = useState('');
  const [aiApiKey, setAiApiKey] = useState('');
  const [aiModel, setAiModel] = useState('');
  const [aiModelsList, setAiModelsList] = useState<AiModelInfo[]>([]);
  const [aiModelsLoading, setAiModelsLoading] = useState(false);
  const [aiTesting, setAiTesting] = useState(false);
  const [aiSaving, setAiSaving] = useState(false);
  const [aiTestMsg, setAiTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [aiChatInput, setAiChatInput] = useState('');
  const [aiChatting, setAiChatting] = useState(false);
  const [aiChatReply, setAiChatReply] = useState<{ ok: boolean; text: string; model?: string } | null>(null);
  const [senderPrefs, setSenderPrefs] = useState<SenderPreference[]>([]);
  const [snippets, setSnippets] = useState<ReplySnippet[]>([]);
  const [newSnipKey, setNewSnipKey] = useState('');
  const [newSnipTitle, setNewSnipTitle] = useState('');
  const [newSnipContent, setNewSnipContent] = useState('');
  const [calendarSources, setCalendarSources] = useState<CalendarSource[]>([]);
  const [freeSlots, setFreeSlots] = useState<FreeSlot[]>([]);
  const [calSyncing, setCalSyncing] = useState(false);
  const [domainsInput, setDomainsInput] = useState((profile?.internalDomains || []).join(', '));
  const [notifPermission, setNotifPermission] = useState<string>(
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'
  );
  const [saving, setSaving] = useState(false);
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [editingAccountName, setEditingAccountName] = useState('');
  const [savingAccountName, setSavingAccountName] = useState(false);

  const startRenameAccount = (acc: MailAccount) => {
    setEditingAccountId(acc.id);
    setEditingAccountName(acc.name || acc.email.split('@')[0] || '');
  };

  const cancelRenameAccount = () => {
    setEditingAccountId(null);
    setEditingAccountName('');
  };

  const commitRenameAccount = async (acc: MailAccount) => {
    const trimmed = editingAccountName.trim();
    if (!trimmed) {
      cancelRenameAccount();
      return;
    }
    if (trimmed === acc.name) {
      cancelRenameAccount();
      return;
    }
    setSavingAccountName(true);
    try {
      await api.updateAccount(acc.id, { name: trimmed });
      onAccountsChanged();
      onToast(`Renamed mailbox to "${trimmed}"`);
      cancelRenameAccount();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not rename mailbox');
    } finally {
      setSavingAccountName(false);
    }
  };

  useEffect(() => {
    setForm(profile);
    if (profile) setDomainsInput((profile.internalDomains || []).join(', '));
  }, [profile]);

  const loadAuxLists = () => {
    void api.getSenderPreferences().then((r) => setSenderPrefs(r.preferences)).catch(() => {});
    void api.getSnippets().then((r) => setSnippets(r.snippets)).catch(() => {});
    void api.getCalendarSources().then((r) => setCalendarSources(r.sources)).catch(() => {});
    void api.getCalendarAvailability(5, 30).then((r) => setFreeSlots(r.freeSlots)).catch(() => {});
  };

  const refreshAiModels = async (baseUrl?: string) => {
    setAiModelsLoading(true);
    try {
      const res = await api.getAiModels();
      setAiModelsList(res.models);
      const preferred = res.model || res.models.find((m) => m.supports_chat !== false)?.id || '';
      setAiModel((current) => current || (baseUrl ? '' : preferred));
      if (res.error) setAiTestMsg({ ok: false, text: res.error });
    } catch (err) {
      setAiTestMsg({ ok: false, text: err instanceof Error ? err.message : 'Model discovery failed' });
    } finally {
      setAiModelsLoading(false);
    }
  };

  useEffect(() => {
    void api.getOAuthConfig().then(setOauth).catch(() => {});
    loadAuxLists();
    void api
      .getAiConfig()
      .then((res) => {
        setAiCfg(res.config);
        setAiBaseUrl(res.config.baseUrl);
        setAiModel(res.config.model);
        void refreshAiModels(res.config.baseUrl);
      })
      .catch(() => {});
  }, []);

  if (!form) return null;

  const saveProfile = async (patch: Partial<PersonalProfile>, silent = false) => {
    setSaving(true);
    try {
      const res = await api.updateProfile(patch);
      setForm(res.profile);
      onProfileUpdated(res.profile);
      if (!silent) onToast('Settings saved');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  const [editingSigAccountId, setEditingSigAccountId] = useState<string | null>(null);
  const [sigDraft, setSigDraft] = useState('');
  const [savingSig, setSavingSig] = useState(false);

  const toggleTwoWay = async (acc: MailAccount) => {
    try {
      await api.updateAccount(acc.id, { twoWaySync: !acc.twoWaySync });
      onAccountsChanged();
      onToast(acc.twoWaySync ? 'Switched to safe read-only sync' : 'Two-way server sync enabled');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not update account');
    }
  };

  const removeAccount = async (acc: MailAccount) => {
    try {
      await api.deleteAccount(acc.id);
      onAccountsChanged();
      onToast(`Removed ${acc.email}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not remove account');
    }
  };

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: '28px 36px 56px 36px', background: 'var(--fill-bg)' }}>
      <div style={{ maxWidth: 680, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 26 }}>
        <h1 style={{ fontSize: 24, lineHeight: '30px', fontWeight: 670, letterSpacing: '-0.028em', margin: 0 }}>Settings</h1>

        {/* Connected Mailboxes */}
        <section>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
            <div className="setting-group-title" style={{ margin: 0, marginLeft: 6 }}>
              Connected mailboxes
            </div>
            <button className="btn btn-outline btn-xs" onClick={() => onOpenConnect()}>
              <Plus size={12} />
              <span>Add account</span>
            </button>
          </div>
          <div className="setting-list">
            {accounts.map((acc) => (
              <div
                key={acc.id}
                className="setting-row"
                style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10, padding: '12px 0' }}
              >
                {/* Row 1: Identity + badges + remove */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <div className="setting-row-left">
                    <span className="setting-row-icon">
                      <Mail size={18} />
                    </span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      {editingAccountId === acc.id ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void commitRenameAccount(acc);
                          }}
                          style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 2 }}
                        >
                          <input
                            className="input input-compact"
                            style={{ height: 28, maxWidth: 220, fontSize: 13 }}
                            value={editingAccountName}
                            onChange={(e) => setEditingAccountName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                e.preventDefault();
                                cancelRenameAccount();
                              }
                            }}
                            placeholder="Mailbox name (e.g. Work, Personal)"
                            autoFocus
                            disabled={savingAccountName}
                          />
                          <button
                            type="submit"
                            className="btn btn-solid btn-xs"
                            style={{ height: 26, padding: '0 8px' }}
                            disabled={savingAccountName || !editingAccountName.trim()}
                          >
                            <Check size={12} />
                            <span>Save</span>
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            style={{ width: 26, height: 26 }}
                            onClick={cancelRenameAccount}
                            title="Cancel"
                            aria-label="Cancel rename"
                          >
                            <X size={13} />
                          </button>
                        </form>
                      ) : (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ font: 'var(--Body2)', fontWeight: 600, color: 'var(--text-primary)' }}>
                            {acc.name || acc.email}
                          </span>
                          {acc.name && acc.name.toLowerCase() !== acc.email.toLowerCase() && (
                            <span style={{ font: 'var(--Label-regular)', color: 'var(--text-secondary)' }}>
                              {acc.email}
                            </span>
                          )}
                          <span className="pill pill-neutral">{acc.provider}</span>
                          {acc.authType === 'oauth2' && <span className="pill pill-green">OAuth</span>}
                          {acc.authType === 'tiiny_cloud' && <span className="pill pill-green">Tiiny Cloud</span>}
                        </div>
                      )}
                      <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                        Syncs last {acc.syncDays} days (up to {acc.syncLimit} emails) ·{' '}
                        {acc.twoWaySync ? 'Two-way sync' : 'Read-only sync'}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    {editingAccountId !== acc.id && (
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => startRenameAccount(acc)}
                        title="Rename mailbox"
                        aria-label={`Rename ${acc.email}`}
                      >
                        <Pencil size={13.5} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => removeAccount(acc)}
                      title="Remove mailbox"
                      aria-label={`Remove ${acc.email}`}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                {/* Row 2: Sync controls cleanly aligned */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    flexWrap: 'wrap',
                    paddingLeft: 39,
                  }}
                >
                  <select
                    className="input input-compact"
                    style={{ width: 96, height: 28, fontSize: 12 }}
                    value={acc.syncDays}
                    onChange={async (e) => {
                      await api.updateAccount(acc.id, { syncDays: Number(e.target.value) });
                      onAccountsChanged();
                      onToast(`Sync window set to ${e.target.value} days`);
                    }}
                    title="Days of mail to fetch"
                  >
                    <option value={7}>Last 7d</option>
                    <option value={30}>Last 30d</option>
                    <option value={90}>Last 90d</option>
                    <option value={365}>Last 1y</option>
                  </select>

                  <select
                    className="input input-compact"
                    style={{ width: 104, height: 28, fontSize: 12 }}
                    value={acc.syncLimit}
                    onChange={async (e) => {
                      await api.updateAccount(acc.id, { syncLimit: Number(e.target.value) });
                      onAccountsChanged();
                      onToast(`Sync limit set to ${e.target.value} emails`);
                    }}
                    title="Max emails per sync"
                  >
                    <option value={50}>Up to 50</option>
                    <option value={100}>Up to 100</option>
                    <option value={200}>Up to 200</option>
                  </select>

                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      font: 'var(--Label-regular)',
                      color: 'var(--text-secondary)',
                      marginLeft: 'auto',
                    }}
                  >
                    <span>Two-way sync</span>
                    <button
                      type="button"
                      className={`tiiny-switch ${acc.twoWaySync ? 'on' : ''}`}
                      onClick={() => toggleTwoWay(acc)}
                      role="switch"
                      aria-checked={acc.twoWaySync}
                    >
                      <span className="tiiny-switch-thumb" />
                    </button>
                  </label>
                </div>

                {/* Row 3: Per-account independent signature */}
                <div
                  style={{
                    paddingLeft: 39,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        minWidth: 0,
                        fontSize: 12,
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <Pencil size={12} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
                      <span style={{ fontWeight: 520 }}>Signature:</span>
                      <span
                        style={{
                          color: acc.signature?.trim() ? 'var(--text-primary)' : 'var(--text-tertiary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          maxWidth: 260,
                        }}
                      >
                        {acc.signature?.trim()
                          ? acc.signature.trim().split('\n')[0]
                          : 'Using global sign-off'}
                      </span>
                      {acc.signature?.trim() && acc.signatureEnabled === false && (
                        <span className="pill pill-neutral" style={{ fontSize: 10 }}>
                          Paused
                        </span>
                      )}
                    </div>

                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      {acc.signature?.trim() && (
                        <button
                          type="button"
                          className={`tiiny-switch ${acc.signatureEnabled !== false ? 'on' : ''}`}
                          title={acc.signatureEnabled !== false ? 'Disable signature for this mailbox' : 'Enable signature for this mailbox'}
                          onClick={async () => {
                            const next = acc.signatureEnabled === false;
                            await api.updateAccount(acc.id, { signatureEnabled: next });
                            onAccountsChanged();
                            onToast(next ? `Enabled signature for ${acc.email}` : `Paused signature for ${acc.email}`);
                          }}
                          role="switch"
                          aria-checked={acc.signatureEnabled !== false}
                        >
                          <span className="tiiny-switch-thumb" />
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-outline btn-xs"
                        style={{ height: 24, fontSize: 11.5 }}
                        onClick={() => {
                          if (editingSigAccountId === acc.id) {
                            setEditingSigAccountId(null);
                          } else {
                            setEditingSigAccountId(acc.id);
                            setSigDraft(acc.signature || '');
                          }
                        }}
                      >
                        {editingSigAccountId === acc.id
                          ? 'Close'
                          : acc.signature?.trim()
                            ? 'Edit signature'
                            : 'Add signature'}
                      </button>
                    </div>
                  </div>

                  {editingSigAccountId === acc.id && (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        padding: 10,
                        borderRadius: 'var(--radius-8)',
                        background: 'var(--fill-bg)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <textarea
                        className="textarea"
                        rows={4}
                        style={{ fontSize: 12.5, lineHeight: 1.5 }}
                        placeholder={`Jeremy Song\nFounder & CEO, Tiiny AI\n${acc.email} · https://tiiny.ai`}
                        value={sigDraft}
                        onChange={(e) => setSigDraft(e.target.value)}
                      />
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                          Auto-appended when replying or composing from {acc.email} (URLs auto-link)
                        </span>
                        <div style={{ display: 'flex', gap: 6 }}>
                          {acc.signature?.trim() && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs"
                              disabled={savingSig}
                              onClick={async () => {
                                setSavingSig(true);
                                try {
                                  await api.updateAccount(acc.id, { signature: '', signatureEnabled: true });
                                  setSigDraft('');
                                  setEditingSigAccountId(null);
                                  onAccountsChanged();
                                  onToast(`Cleared signature for ${acc.email}`);
                                } finally {
                                  setSavingSig(false);
                                }
                              }}
                            >
                              Clear
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-solid btn-xs"
                            disabled={savingSig}
                            onClick={async () => {
                              setSavingSig(true);
                              try {
                                await api.updateAccount(acc.id, {
                                  signature: sigDraft.trim(),
                                  signatureEnabled: true,
                                });
                                setEditingSigAccountId(null);
                                onAccountsChanged();
                                onToast(`Saved signature for ${acc.email}`);
                              } catch (err) {
                                onToast(err instanceof Error ? err.message : 'Could not save signature');
                              } finally {
                                setSavingSig(false);
                              }
                            }}
                          >
                            {savingSig ? 'Saving…' : 'Save signature'}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* 1-Click OAuth Providers */}
        <section>
          <div className="setting-group-title">1-click sign-in providers (Gmail &amp; Outlook)</div>
          <div className="setting-list">
            {(['gmail', 'outlook'] as const).map((prov) => {
              const info = oauth?.details[prov];
              const label = prov === 'gmail' ? 'Google (Gmail API)' : 'Microsoft (Outlook & M365)';
              return (
                <div key={prov} className="setting-row">
                  <div className="setting-row-left">
                    <span className="setting-row-icon">
                      <KeyRound size={18} />
                    </span>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ font: 'var(--Body2)' }}>{label}</span>
                        <span className={`pill ${info?.configured ? 'pill-green' : 'pill-neutral'}`}>
                          {info?.configured ? 'Ready' : 'Not configured'}
                        </span>
                      </div>
                      <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                        {info?.configured
                          ? info.source === 'tiiny_cloud'
                            ? 'Zero-Azure 1-click sign-in via Tiiny Connectors (Mail & Calendar)'
                            : `Client ID: ${info.clientIdPreview} (${info.source})`
                          : prov === 'outlook'
                            ? 'Inject OUTLOOK_CLOUD_BASE_URL & OUTLOOK_CLOUD_API_KEY at startup, or add custom Azure OAuth'
                            : 'Configure once to allow 1-click sign-in without App Passwords'}
                      </div>
                    </div>
                  </div>
                  <button className="btn btn-outline btn-xs" onClick={() => onOpenConnect(prov, true)}>
                    {info?.configured ? 'Manage' : 'Configure'}
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        {/* Personal AI Persona & Voice */}
        <section>
          <div className="setting-group-title">Personal AI</div>
          <div className="setting-list">
            <div className="setting-row">
              <div className="setting-row-left">
                <span className="setting-row-icon">
                  <RefreshCw size={18} />
                </span>
                <div>
                  <div style={{ font: 'var(--Body2)' }}>Auto-organize new mail</div>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                    Sort incoming threads into Priority, Waiting, FYI, and Digests
                  </div>
                </div>
              </div>
              <button
                className={`tiiny-switch ${form.autoTriageEnabled ? 'on' : ''}`}
                onClick={() => saveProfile({ autoTriageEnabled: !form.autoTriageEnabled }, true)}
                role="switch"
                aria-checked={form.autoTriageEnabled}
              >
                <span className="tiiny-switch-thumb" />
              </button>
            </div>

            <div className="setting-row">
              <div className="setting-row-left">
                <span className="setting-row-icon">
                  <FileSearch size={17} />
                </span>
                <div>
                  <div style={{ font: 'var(--Body2)' }}>Auto-analyze key attachments</div>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                    Silently summarize PDFs, contracts &amp; receipt photos as mail arrives
                  </div>
                </div>
              </div>
              <button
                className={`tiiny-switch ${form.autoAnalyzeAttachments ? 'on' : ''}`}
                onClick={() => saveProfile({ autoAnalyzeAttachments: !form.autoAnalyzeAttachments }, true)}
                role="switch"
                aria-checked={form.autoAnalyzeAttachments}
              >
                <span className="tiiny-switch-thumb" />
              </button>
            </div>

            <div className="setting-row">
              <div className="setting-row-left">
                <span className="setting-row-icon">
                  <Receipt size={17} />
                </span>
                <div>
                  <div style={{ font: 'var(--Body2)' }}>Auto-collect receipts &amp; invoices</div>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                    Automatically file incoming travel, ride &amp; SaaS bills into Expenses
                  </div>
                </div>
              </div>
              <button
                className={`tiiny-switch ${form.autoCollectExpenses ? 'on' : ''}`}
                onClick={() => saveProfile({ autoCollectExpenses: !form.autoCollectExpenses }, true)}
                role="switch"
                aria-checked={form.autoCollectExpenses}
              >
                <span className="tiiny-switch-thumb" />
              </button>
            </div>

            <div className="setting-row">
              <div className="setting-row-left">
                <span className="setting-row-icon">
                  <User size={18} />
                </span>
                <div>
                  <div style={{ font: 'var(--Body2)' }}>Match my writing voice</div>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                    Learn phrasing and brevity from your previously sent emails
                  </div>
                </div>
              </div>
              <button
                className={`tiiny-switch ${form.learnFromSent ? 'on' : ''}`}
                onClick={() => saveProfile({ learnFromSent: !form.learnFromSent }, true)}
                role="switch"
                aria-checked={form.learnFromSent}
              >
                <span className="tiiny-switch-thumb" />
              </button>
            </div>

            <div className="setting-row">
              <div className="setting-row-left">
                <span className="setting-row-icon">
                  <Shield size={18} />
                </span>
                <div>
                  <div style={{ font: 'var(--Body2)' }}>Default writing style</div>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                    Tone used for new replies and shorthand expansion
                  </div>
                </div>
              </div>
              <div className="segment-control">
                {(['concise', 'warm', 'direct', 'formal'] as const).map((style) => (
                  <button
                    key={style}
                    className={`segment-item ${form.writingStyle === style ? 'selected' : ''}`}
                    onClick={() => saveProfile({ writingStyle: style }, true)}
                  >
                    {style.charAt(0).toUpperCase() + style.slice(1)}
                  </button>
                ))}
              </div>
            </div>

            <div className="setting-row">
              <div className="setting-row-left">
                <span className="setting-row-icon">
                  <Globe size={18} />
                </span>
                <div>
                  <div style={{ font: 'var(--Body2)' }}>AI summary language</div>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                    Choose whether summaries follow each email’s language or stay fixed
                  </div>
                </div>
              </div>
              <div className="segment-control">
                {(
                  [
                    { id: 'auto', label: 'Match email' },
                    { id: 'en', label: 'English' },
                    { id: 'zh', label: '中文' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    className={`segment-item ${form.summaryLanguage === opt.id ? 'selected' : ''}`}
                    onClick={() => saveProfile({ summaryLanguage: opt.id }, true)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="setting-row">
              <div className="setting-row-left">
                <span className="setting-row-icon">
                  <Clock size={18} />
                </span>
                <div>
                  <div style={{ font: 'var(--Body2)' }}>Undo send window</div>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                    Delay before outgoing emails leave so you can recall mistakes
                  </div>
                </div>
              </div>
              <div className="segment-control">
                {[0, 5, 8, 15, 30].map((sec) => (
                  <button
                    key={sec}
                    className={`segment-item ${form.undoSendSeconds === sec ? 'selected' : ''}`}
                    onClick={() => saveProfile({ undoSendSeconds: sec }, true)}
                  >
                    {sec === 0 ? 'Off' : `${sec}s`}
                  </button>
                ))}
              </div>
            </div>

            <div className="setting-row">
              <div className="setting-row-left">
                <span className="setting-row-icon">
                  <RefreshCw size={18} />
                </span>
                <div>
                  <div style={{ font: 'var(--Body2)' }}>Background auto-sync</div>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                    Automatically check for new emails and 2FA codes
                  </div>
                </div>
              </div>
              <div className="segment-control">
                {[
                  { v: 60, l: '1m' },
                  { v: 90, l: '90s' },
                  { v: 300, l: '5m' },
                  { v: 0, l: 'Off' },
                ].map((opt) => (
                  <button
                    key={opt.v}
                    className={`segment-item ${form.autoSyncIntervalSec === opt.v ? 'selected' : ''}`}
                    onClick={() => saveProfile({ autoSyncIntervalSec: opt.v }, true)}
                  >
                    {opt.l}
                  </button>
                ))}
              </div>
            </div>

            <div className="setting-row">
              <div className="setting-row-left">
                <span className="setting-row-icon">
                  <Bell size={18} />
                </span>
                <div>
                  <div style={{ font: 'var(--Body2)' }}>Desktop alerts (VIP &amp; 2FA only)</div>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                    Notify only for VIP/urgent messages and 2FA codes — Digests &amp; FYI stay silent
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {notifPermission !== 'granted' && notifPermission !== 'unsupported' && (
                  <button
                    type="button"
                    className="btn btn-outline btn-xs"
                    onClick={async () => {
                      const perm = await Notification.requestPermission();
                      setNotifPermission(perm);
                      onToast(perm === 'granted' ? 'Desktop notifications enabled' : `Notification status: ${perm}`);
                    }}
                  >
                    Allow alerts
                  </button>
                )}
                <button
                  type="button"
                  className={`tiiny-switch ${form.desktopNotificationsEnabled ? 'on' : ''}`}
                  onClick={() => saveProfile({ desktopNotificationsEnabled: !form.desktopNotificationsEnabled }, true)}
                  aria-label="Toggle VIP and 2FA desktop alerts"
                >
                  <span className="tiiny-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="setting-row" style={{ flexWrap: 'wrap', gap: 10 }}>
              <div className="setting-row-left">
                <span className="setting-row-icon">
                  <ShieldAlert size={18} />
                </span>
                <div>
                  <div style={{ font: 'var(--Body2)' }}>External recipient guard · Internal domains</div>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                    Warn before emailing domains outside your company (comma-separated, e.g. tiiny.ai, acme.com)
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  className="input input-compact"
                  style={{ width: 210 }}
                  placeholder="e.g. tiiny.ai, company.com"
                  value={domainsInput}
                  onChange={(e) => setDomainsInput(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  style={{ height: 32 }}
                  onClick={() =>
                    saveProfile({
                      internalDomains: domainsInput
                        .split(/[,\s]+/)
                        .map((s) => s.trim().toLowerCase().replace(/^@/, ''))
                        .filter(Boolean),
                    })
                  }
                >
                  Save
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* Autopilot Push & Scheduled Briefs (Slack, Teams, Telegram, Feishu) */}
        <AutopilotChannelsSection onToast={onToast} />

        {/* Lightweight Personal Email Memory */}
        <MemorySection
          autoMemoryEnabled={form.autoMemoryEnabled !== false}
          onToggleAutoMemory={(next) => saveProfile({ autoMemoryEnabled: next }, true)}
          onToast={onToast}
        />

        {/* Calendar & Real Availability */}
        <section>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
            <div className="setting-group-title" style={{ marginBottom: 0 }}>
              Calendar &amp; AI scheduling availability
            </div>
            <button
              type="button"
              className="btn btn-outline btn-xs"
              disabled={calSyncing}
              onClick={async () => {
                setCalSyncing(true);
                try {
                  const res = await api.syncCalendars();
                  setCalendarSources(res.sources);
                  const avail = await api.getCalendarAvailability(5, 30);
                  setFreeSlots(avail.freeSlots);
                  onToast(
                    res.errors.length > 0
                      ? res.errors[0]
                      : `Synced ${res.syncedCount} calendar event${res.syncedCount === 1 ? '' : 's'}`
                  );
                } catch (err) {
                  onToast(err instanceof Error ? err.message : 'Calendar sync failed');
                } finally {
                  setCalSyncing(false);
                }
              }}
            >
              <RefreshCw size={12} className={calSyncing ? 'spin' : ''} />
              <span>{calSyncing ? 'Syncing…' : 'Sync calendars'}</span>
            </button>
          </div>
          <div className="setting-list" style={{ paddingBottom: 14 }}>
            {calendarSources.map((src) => (
              <div key={src.id} className="setting-row">
                <div className="setting-row-left">
                  <span className="setting-row-icon">
                    <Calendar size={18} />
                  </span>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ font: 'var(--Body2)', fontWeight: 500 }}>{src.name}</span>
                      <span className="pill pill-neutral">{src.provider.toUpperCase()}</span>
                    </div>
                    <div style={{ font: 'var(--Label-regular)', color: src.lastError ? 'var(--state-error)' : 'var(--text-tertiary)' }}>
                      {src.lastError
                        ? src.lastError
                        : src.lastSyncedAt
                          ? `Synced ${new Date(src.lastSyncedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
                          : 'Built-in calendar & email .ics events'}
                    </div>
                  </div>
                </div>
                {src.id !== 'cal-local-default' && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={async () => {
                      await api.deleteCalendarSource(src.id);
                      loadAuxLists();
                      onToast(`Removed calendar ${src.name}`);
                    }}
                    title="Remove calendar"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            ))}

            {freeSlots.length > 0 && (
              <div style={{ padding: '10px 16px', borderTop: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>
                  Next open windows (used automatically when Personal AI drafts meeting replies)
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {freeSlots.slice(0, 5).map((s) => (
                    <span key={s.startIso} className="pill pill-blue">
                      {s.dayLabel} · {s.timeRange}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <CalendarQuickConnect
              accounts={accounts}
              calendarSources={calendarSources}
              oauth={oauth}
              onJumpToOAuthConfig={(provider) => onOpenConnect(provider, true)}
              onCalendarUpdated={loadAuxLists}
              onToast={onToast}
            />
          </div>
        </section>

        {/* VIP & Sender Guardrails */}
        <section>
          <div className="setting-group-title">
            VIP &amp; sender guardrails{senderPrefs.length > 0 ? ` (${senderPrefs.length})` : ''}
          </div>
          <div className="setting-list">
            {senderPrefs.length === 0 ? (
              <div className="setting-row">
                <div className="setting-row-left">
                  <span className="setting-row-icon">
                    <UserCheck size={18} />
                  </span>
                  <div>
                    <div style={{ font: 'var(--Body2)' }}>No sender guardrails yet</div>
                    <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                      Click any email’s category pill to mark VIPs (always Priority), route senders, or mute noise
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              senderPrefs.map((sp) => (
                <div key={sp.id} className="setting-row">
                  <div className="setting-row-left">
                    <span className="setting-row-icon">
                      <UserCheck size={18} />
                    </span>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ font: 'var(--Body2)', fontWeight: 500 }}>{sp.emailOrDomain}</span>
                        {sp.isVip && <span className="pill pill-blue">VIP</span>}
                        {sp.forcedCategory && <span className="pill pill-neutral">Always {sp.forcedCategory}</span>}
                        {sp.isMuted && <span className="pill pill-orange">Muted</span>}
                      </div>
                    </div>
                  </div>
                  <button
                    className="icon-btn"
                    onClick={async () => {
                      await api.deleteSenderPreference(sp.id);
                      loadAuxLists();
                      onToast(`Removed rule for ${sp.emailOrDomain}`);
                    }}
                    title="Remove sender guardrail"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Quick Reply Snippets */}
        <section>
          <div className="setting-group-title">Quick reply snippets (/)</div>
          <div className="setting-list" style={{ paddingBottom: 14 }}>
            {snippets.map((s) => (
              <div key={s.id} className="setting-row">
                <div className="setting-row-left" style={{ flex: 1 }}>
                  <span className="setting-row-icon">
                    <Slash size={16} />
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ font: 'var(--Body2)', fontWeight: 500 }}>
                      /{s.shortcut} · {s.title}
                    </div>
                    <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {s.content}
                    </div>
                  </div>
                </div>
                <button
                  className="icon-btn"
                  onClick={async () => {
                    await api.deleteSnippet(s.id);
                    loadAuxLists();
                    onToast(`Deleted /${s.shortcut}`);
                  }}
                  title="Delete snippet"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}

            <div style={{ paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: 8 }}>
                <input
                  className="input input-compact"
                  placeholder="Shortcut (e.g. intro)"
                  value={newSnipKey}
                  onChange={(e) => setNewSnipKey(e.target.value)}
                />
                <input
                  className="input input-compact"
                  placeholder="Title (e.g. Quick intro)"
                  value={newSnipTitle}
                  onChange={(e) => setNewSnipTitle(e.target.value)}
                />
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="input input-compact"
                  placeholder="Snippet body text…"
                  value={newSnipContent}
                  onChange={(e) => setNewSnipContent(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-solid btn-xs"
                  style={{ height: 32, padding: '0 12px' }}
                  disabled={!newSnipKey.trim() || !newSnipContent.trim()}
                  onClick={async () => {
                    await api.saveSnippet({
                      shortcut: newSnipKey.trim(),
                      title: newSnipTitle.trim() || newSnipKey.trim(),
                      content: newSnipContent.trim(),
                    });
                    setNewSnipKey('');
                    setNewSnipTitle('');
                    setNewSnipContent('');
                    loadAuxLists();
                    onToast('Snippet added');
                  }}
                >
                  Add
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* Identity & Personal Context */}
        <section>
          <div className="setting-group-title">Your profile & context</div>
          <div
            style={{
              background: 'var(--fill-bg)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-16)',
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div>
                <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                  Display name
                </label>
                <input
                  className="input input-compact"
                  value={form.displayName}
                  onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                />
              </div>
              <div>
                <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                  About you
                </label>
                <input
                  className="input input-compact"
                  value={form.roleBio}
                  onChange={(e) => setForm({ ...form, roleBio: e.target.value })}
                />
              </div>
            </div>

            <div>
              <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                Signature / sign-off
              </label>
              <textarea
                className="textarea"
                rows={2}
                value={form.signOff}
                onChange={(e) => setForm({ ...form, signOff: e.target.value })}
              />
            </div>

            <div>
              <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                Personal facts & scheduling preferences
              </label>
              <textarea
                className="textarea"
                rows={3}
                placeholder="e.g. Timezone, preferred meeting hours, booking link, FAQ notes…"
                value={form.customFacts}
                onChange={(e) => setForm({ ...form, customFacts: e.target.value })}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                className="btn btn-solid btn-sm"
                disabled={saving}
                onClick={() =>
                  saveProfile({
                    displayName: form.displayName,
                    roleBio: form.roleBio,
                    signOff: form.signOff,
                    customFacts: form.customFacts,
                  })
                }
              >
                {saving ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </div>
        </section>

        {/* Advanced: Custom AI Provider (OpenAI-compatible) */}
        <section>
          <div className="setting-group-title">Advanced · AI provider</div>
          <div className="setting-list">
            <div className="setting-row">
              <div className="setting-row-left">
                <span className="setting-row-icon">
                  <Server size={18} />
                </span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ font: 'var(--Body2)' }}>OpenAI-compatible endpoint</span>
                    {aiCfg?.source === 'database' && <span className="pill pill-blue">Custom</span>}
                  </div>
                  <div
                    style={{
                      font: 'var(--Label-regular)',
                      color: 'var(--text-tertiary)',
                      fontFamily: 'var(--font-family-code)',
                      fontSize: 11,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {aiCfg?.baseUrl || 'Loading…'}
                  </div>
                </div>
              </div>
              <button
                className="btn btn-outline btn-xs"
                onClick={() => {
                  setAiExpanded((v) => !v);
                  setAiTestMsg(null);
                }}
              >
                {aiExpanded ? 'Close' : 'Configure'}
              </button>
            </div>

            {aiExpanded && (
              <div style={{ padding: '12px 0 14px 0', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                    Base URL
                  </label>
                  <input
                    className="input input-compact"
                    placeholder="http://host.docker.internal:8800/v1"
                    value={aiBaseUrl}
                    onChange={(e) => setAiBaseUrl(e.target.value)}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
                  <div>
                    <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                      API Key {aiCfg?.hasApiKey ? `(${aiCfg.apiKeyPreview})` : '(optional)'}
                    </label>
                    <input
                      className="input input-compact"
                      type="password"
                      placeholder={aiCfg?.hasApiKey ? 'Leave blank to keep current key' : 'sk-...'}
                      value={aiApiKey}
                      onChange={(e) => setAiApiKey(e.target.value)}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                      Model ID
                    </label>
                    {aiModelsList.length > 0 ? (
                      <select
                        className="input input-compact"
                        style={{
                          width: '100%',
                          height: 32,
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                        value={aiModel}
                        onChange={(e) => setAiModel(e.target.value)}
                      >
                        <option value="">Auto-detect loaded model (recommended)</option>
                        {aiModelsList
                          .filter((m) => m.supports_chat !== false)
                          .map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.id}
                              {m.supports_vision ? ' · vision' : ''}
                            </option>
                          ))}
                      </select>
                    ) : (
                      <input
                        className="input input-compact"
                        placeholder={aiModelsLoading ? 'Detecting models…' : 'Load a chat model in Tiiny, then refresh'}
                        value={aiModel}
                        onChange={(e) => setAiModel(e.target.value)}
                      />
                    )}
                  </div>
                </div>

                {aiTestMsg && (
                  <div
                    style={{
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-8)',
                      background: aiTestMsg.ok ? 'var(--green-10)' : 'var(--red-10)',
                      color: aiTestMsg.ok ? 'var(--state-success)' : 'var(--state-error)',
                      font: 'var(--Label-Emphasized)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    {aiTestMsg.ok && <CheckCircle2 size={13} />}
                    <span>{aiTestMsg.text}</span>
                  </div>
                )}

                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="input input-compact"
                    style={{ flex: 1 }}
                    placeholder="Send a test message to the local model…"
                    value={aiChatInput}
                    onChange={(e) => setAiChatInput(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-outline btn-xs"
                    style={{ height: 28 }}
                    disabled={aiChatting || !aiChatInput.trim()}
                    onClick={async () => {
                      setAiChatting(true);
                      setAiChatReply(null);
                      try {
                        const res = await api.testAiChat({ message: aiChatInput.trim() });
                        setAiChatReply({ ok: true, text: res.reply, model: res.model });
                      } catch (err) {
                        setAiChatReply({ ok: false, text: err instanceof Error ? err.message : 'Test failed' });
                      } finally {
                        setAiChatting(false);
                      }
                    }}
                  >
                    {aiChatting ? 'Sending…' : 'Send test'}
                  </button>
                </div>

                {aiChatReply && (
                  <div
                    style={{
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-8)',
                      background: aiChatReply.ok ? 'var(--blue-10)' : 'var(--red-10)',
                      font: 'var(--Body2)',
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    {aiChatReply.text}
                    {aiChatReply.model && (
                      <div style={{ marginTop: 4, font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                        Answered by {aiChatReply.model}
                      </div>
                    )}
                  </div>
                )}

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-outline btn-xs"
                      style={{ height: 28 }}
                      disabled={aiTesting || !aiBaseUrl.trim()}
                      onClick={async () => {
                        setAiTesting(true);
                        setAiTestMsg(null);
                        try {
                          const res = await api.testAiConfig({
                            baseUrl: aiBaseUrl.trim(),
                            apiKey: aiApiKey.trim() || undefined,
                            model: aiModel.trim() || undefined,
                          });
                          setAiTestMsg({ ok: res.ok, text: res.message });
                          if (res.modelDetails.length > 0) {
                            setAiModelsList(res.modelDetails);
                            if (!res.modelDetails.some((m) => m.id === aiModel)) {
                              setAiModel(res.activeModel || res.modelDetails[0].id);
                            }
                          }
                        } catch (err) {
                          setAiTestMsg({ ok: false, text: err instanceof Error ? err.message : 'Test failed' });
                        } finally {
                          setAiTesting(false);
                        }
                      }}
                    >
                      {aiTesting ? 'Testing…' : 'Test & detect models'}
                    </button>
                    {aiCfg?.source === 'database' && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        style={{ height: 28 }}
                        onClick={async () => {
                          const res = await api.resetAiConfig();
                          setAiCfg(res.config);
                          setAiBaseUrl(res.config.baseUrl);
                          setAiModel(res.config.model);
                          setAiApiKey('');
                          setAiModelsList([]);
                          setAiTestMsg(null);
                          await refreshAiModels(res.config.baseUrl);
                          onToast('Reset to default AI endpoint');
                        }}
                      >
                        Reset default
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    className="btn btn-solid btn-xs"
                    style={{ height: 28, padding: '0 12px' }}
                    disabled={aiSaving || !aiBaseUrl.trim()}
                    onClick={async () => {
                      setAiSaving(true);
                      try {
                        const res = await api.saveAiConfig({
                          baseUrl: aiBaseUrl.trim(),
                          apiKey: aiApiKey.trim() !== '' ? aiApiKey.trim() : undefined,
                          model: aiModel.trim() || undefined,
                        });
                        setAiCfg(res.config);
                        setAiApiKey('');
                        onToast('AI provider saved');
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : 'Failed to save AI provider');
                      } finally {
                        setAiSaving(false);
                      }
                    }}
                  >
                    {aiSaving ? 'Saving…' : 'Save provider'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Appearance & First-Run Setup */}
        <section>
          <div className="setting-group-title">Appearance &amp; onboarding</div>
          <div className="setting-list">
            <div className="setting-row">
              <div className="setting-row-left">
                <span className="setting-row-icon">
                  {form.theme === 'dark' ? <Moon size={18} /> : <Sun size={18} />}
                </span>
                <div>
                  <div style={{ font: 'var(--Body2)' }}>Theme</div>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                    Switch between Light and Dark mode
                  </div>
                </div>
              </div>
              <div className="segment-control">
                {(['light', 'dark', 'system'] as const).map((mode) => (
                  <button
                    key={mode}
                    className={`segment-item ${form.theme === mode ? 'selected' : ''}`}
                    onClick={() => saveProfile({ theme: mode }, true)}
                  >
                    {mode.charAt(0).toUpperCase() + mode.slice(1)}
                  </button>
                ))}
              </div>
            </div>

            {onReplayOnboarding && (
              <div className="setting-row">
                <div className="setting-row-left">
                  <span className="setting-row-icon">
                    <Compass size={17} />
                  </span>
                  <div>
                    <div style={{ font: 'var(--Body2)' }}>First-run setup &amp; inbox scan</div>
                    <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                      Replay the live initial sync screen, workflow preferences, and contextual tips
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-outline btn-xs"
                  onClick={onReplayOnboarding}
                >
                  Replay setup
                </button>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
