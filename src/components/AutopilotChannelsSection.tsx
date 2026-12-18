import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BellRing,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Edit3,
  Hash,
  MessageSquare,
  Plus,
  Send,
  Sparkles,
  Trash2,
  Users,
  Zap,
} from 'lucide-react';
import { api } from '../api';
import { ChannelSetupGuide } from './ChannelSetupGuide';
import type { NotificationChannel, NotificationLogItem, NotificationProvider } from '../types';

interface Props {
  onToast: (msg: string) => void;
}

const PROVIDER_META: Record<
  NotificationProvider,
  {
    label: string;
    short: string;
    badgeBg: string;
    badgeColor: string;
    placeholder: string;
    setupHint: string;
  }
> = {
  slack: {
    label: 'Slack',
    short: 'Slack',
    badgeBg: 'rgba(74, 21, 75, 0.10)',
    badgeColor: '#611F69',
    placeholder: 'https://hooks.slack.com/services/T000/B000/XXXX',
    setupHint: 'Slack App → Incoming Webhooks → Copy Webhook URL (renders native Block Kit cards).',
  },
  teams: {
    label: 'Microsoft Teams',
    short: 'Teams',
    badgeBg: 'rgba(98, 100, 167, 0.12)',
    badgeColor: '#505AC9',
    placeholder: 'https://prod-xx.westus.logic.azure.com:443/workflows/...',
    setupHint: 'Teams Channel → Workflows → "Post to a channel when a webhook request is received" (Adaptive Cards).',
  },
  telegram: {
    label: 'Telegram Bot',
    short: 'Telegram',
    badgeBg: 'rgba(0, 136, 204, 0.12)',
    badgeColor: '#0088CC',
    placeholder: '123456789:AAHxxxxxxxxxxxxxxxxxxxxxxxx',
    setupHint: 'Create a bot via @BotFather, send /start to your bot, then click "Detect Chat ID". Supports /brief & Archive buttons locally.',
  },
  feishu: {
    label: 'Feishu / Lark',
    short: 'Feishu',
    badgeBg: 'rgba(0, 136, 255, 0.12)',
    badgeColor: '#0070E0',
    placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/xxxxxxxx',
    setupHint: 'Group Settings → Bots → Add Custom Bot, then copy the Webhook URL (optional signing secret).',
  },
};

function ProviderIcon({ provider, size = 15 }: { provider: NotificationProvider; size?: number }) {
  if (provider === 'slack') return <Hash size={size} />;
  if (provider === 'teams') return <Users size={size} />;
  if (provider === 'telegram') return <Send size={size} />;
  return <MessageSquare size={size} />;
}

interface FormState {
  editingId: string | null;
  provider: NotificationProvider;
  name: string;
  webhookUrl: string;
  signingSecret: string;
  botToken: string;
  chatId: string;
  allowCommands: boolean;
  scheduleMorningEnabled: boolean;
  scheduleMorningTime: string;
  scheduleEveningEnabled: boolean;
  scheduleEveningTime: string;
  scheduleWeekdaysOnly: boolean;
  scheduleMonthlyExpenseEnabled: boolean;
  alertVipUrgent: boolean;
  alert2faCodes: boolean;
  alertRedFlags: boolean;
  includeCommitments: boolean;
  includeCalendar: boolean;
  includeExpenses: boolean;
  appUrl: string;
}

function defaultForm(provider: NotificationProvider = 'slack'): FormState {
  return {
    editingId: null,
    provider,
    name: PROVIDER_META[provider].label,
    webhookUrl: '',
    signingSecret: '',
    botToken: '',
    chatId: '',
    allowCommands: true,
    scheduleMorningEnabled: true,
    scheduleMorningTime: '08:30',
    scheduleEveningEnabled: false,
    scheduleEveningTime: '18:00',
    scheduleWeekdaysOnly: true,
    scheduleMonthlyExpenseEnabled: true,
    alertVipUrgent: true,
    alert2faCodes: true,
    alertRedFlags: true,
    includeCommitments: true,
    includeCalendar: true,
    includeExpenses: true,
    appUrl: typeof window !== 'undefined' ? window.location.origin : '',
  };
}

function formatRelative(iso: string | null): string {
  if (!iso) return 'Never sent';
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

export const AutopilotChannelsSection: React.FC<Props> = ({ onToast }) => {
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [logs, setLogs] = useState<NotificationLogItem[]>([]);
  const [composerOpen, setComposerOpen] = useState(false);
  const [form, setForm] = useState<FormState>(() => defaultForm('slack'));
  const [saving, setSaving] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [detectingTg, setDetectingTg] = useState(false);
  const [detectedChats, setDetectedChats] = useState<Array<{ chatId: string; title: string; type: string }>>([]);
  const [showLogs, setShowLogs] = useState(false);
  const credentialInputRef = useRef<HTMLInputElement | null>(null);

  const loadData = async () => {
    try {
      const res = await api.getNotificationChannels();
      setChannels(res.channels);
      setLogs(res.logs);
    } catch {
      // ignore initial load error
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const openAdd = (provider: NotificationProvider = 'slack') => {
    setForm(defaultForm(provider));
    setDetectedChats([]);
    setComposerOpen(true);
  };

  const openEdit = (ch: NotificationChannel) => {
    setForm({
      editingId: ch.id,
      provider: ch.provider,
      name: ch.name,
      webhookUrl: '',
      signingSecret: '',
      botToken: '',
      chatId: ch.configPreview.chatId || '',
      allowCommands: ch.configPreview.allowCommands !== false,
      scheduleMorningEnabled: ch.scheduleMorningEnabled,
      scheduleMorningTime: ch.scheduleMorningTime,
      scheduleEveningEnabled: ch.scheduleEveningEnabled,
      scheduleEveningTime: ch.scheduleEveningTime,
      scheduleWeekdaysOnly: ch.scheduleWeekdaysOnly,
      scheduleMonthlyExpenseEnabled: ch.scheduleMonthlyExpenseEnabled,
      alertVipUrgent: ch.alertVipUrgent,
      alert2faCodes: ch.alert2faCodes,
      alertRedFlags: ch.alertRedFlags,
      includeCommitments: ch.includeCommitments,
      includeCalendar: ch.includeCalendar,
      includeExpenses: ch.includeExpenses,
      appUrl: ch.appUrl || (typeof window !== 'undefined' ? window.location.origin : ''),
    });
    setDetectedChats([]);
    setComposerOpen(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      if (form.editingId) {
        await api.updateNotificationChannel(form.editingId, {
          name: form.name,
          provider: form.provider,
          ...(form.provider === 'telegram'
            ? {
                ...(form.botToken.trim() ? { botToken: form.botToken.trim() } : {}),
                chatId: form.chatId.trim(),
                allowCommands: form.allowCommands,
              }
            : {
                ...(form.webhookUrl.trim() ? { webhookUrl: form.webhookUrl.trim() } : {}),
                ...(form.provider === 'feishu' && form.signingSecret.trim()
                  ? { signingSecret: form.signingSecret.trim() }
                  : {}),
              }),
          scheduleMorningEnabled: form.scheduleMorningEnabled,
          scheduleMorningTime: form.scheduleMorningTime,
          scheduleEveningEnabled: form.scheduleEveningEnabled,
          scheduleEveningTime: form.scheduleEveningTime,
          scheduleWeekdaysOnly: form.scheduleWeekdaysOnly,
          scheduleMonthlyExpenseEnabled: form.scheduleMonthlyExpenseEnabled,
          alertVipUrgent: form.alertVipUrgent,
          alert2faCodes: form.alert2faCodes,
          alertRedFlags: form.alertRedFlags,
          includeCommitments: form.includeCommitments,
          includeCalendar: form.includeCalendar,
          includeExpenses: form.includeExpenses,
          appUrl: form.appUrl.trim() || null,
        });
        onToast(`Updated ${form.name}`);
      } else {
        await api.createNotificationChannel({
          name: form.name,
          provider: form.provider,
          webhookUrl: form.webhookUrl.trim() || undefined,
          signingSecret: form.signingSecret.trim() || undefined,
          botToken: form.botToken.trim() || undefined,
          chatId: form.chatId.trim() || undefined,
          allowCommands: form.allowCommands,
          scheduleMorningEnabled: form.scheduleMorningEnabled,
          scheduleMorningTime: form.scheduleMorningTime,
          scheduleEveningEnabled: form.scheduleEveningEnabled,
          scheduleEveningTime: form.scheduleEveningTime,
          scheduleWeekdaysOnly: form.scheduleWeekdaysOnly,
          scheduleMonthlyExpenseEnabled: form.scheduleMonthlyExpenseEnabled,
          alertVipUrgent: form.alertVipUrgent,
          alert2faCodes: form.alert2faCodes,
          alertRedFlags: form.alertRedFlags,
          includeCommitments: form.includeCommitments,
          includeCalendar: form.includeCalendar,
          includeExpenses: form.includeExpenses,
          appUrl: form.appUrl.trim() || null,
        });
        onToast(`Connected ${form.name}`);
      }
      setComposerOpen(false);
      await loadData();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save channel');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (ch: NotificationChannel) => {
    try {
      await api.updateNotificationChannel(ch.id, { enabled: !ch.enabled });
      await loadData();
      onToast(ch.enabled ? `${ch.name} paused` : `${ch.name} enabled`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed');
    }
  };

  const handleTest = async (ch: NotificationChannel) => {
    setBusyAction(`test:${ch.id}`);
    try {
      const res = await api.testNotificationChannel(ch.id);
      if (res.channels) setChannels(res.channels);
      if (res.logs) setLogs(res.logs);
      onToast(`Test card sent to ${ch.name}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Test delivery failed');
      await loadData();
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendBrief = async (ch: NotificationChannel) => {
    setBusyAction(`brief:${ch.id}`);
    try {
      const res = await api.sendBriefNow(ch.id, 'morning');
      if (res.channels) setChannels(res.channels);
      if (res.logs) setLogs(res.logs);
      onToast(`Live Morning Brief delivered to ${ch.name}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Brief delivery failed');
      await loadData();
    } finally {
      setBusyAction(null);
    }
  };

  const handleDelete = async (ch: NotificationChannel) => {
    try {
      await api.deleteNotificationChannel(ch.id);
      await loadData();
      onToast(`Removed ${ch.name}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const handleDetectTelegram = async () => {
    if (!form.botToken.trim()) {
      onToast('Paste your Bot Token from @BotFather first');
      return;
    }
    setDetectingTg(true);
    try {
      const res = await api.detectTelegramChat(form.botToken.trim());
      setDetectedChats(res.chats);
      if (res.chats.length > 0) {
        setForm((f) => ({ ...f, chatId: res.chats[0].chatId }));
        onToast(
          `Found ${res.chats.length} chat${res.chats.length > 1 ? 's' : ''}${res.botUsername ? ` on @${res.botUsername}` : ''}`
        );
      } else {
        onToast(
          `Bot @${res.botUsername || 'bot'} verified! Send /start to it in Telegram, then click Detect again.`
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Telegram detection failed');
    } finally {
      setDetectingTg(false);
    }
  };

  const meta = PROVIDER_META[form.provider];

  const renderToggleChip = (label: string, active: boolean, onClick: () => void) => (
    <button
      type="button"
      onClick={onClick}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        padding: '5px 10px',
        borderRadius: 999,
        fontSize: 12,
        fontWeight: 520,
        border: `1px solid ${active ? 'var(--blue)' : 'var(--border-subtle)'}`,
        background: active ? 'var(--blue-10)' : 'var(--fill-bg)',
        color: active ? 'var(--blue)' : 'var(--text-secondary)',
        cursor: 'pointer',
        transition: 'background-color 140ms ease, border-color 140ms ease, color 140ms ease',
      }}
    >
      {active && <CheckCircle2 size={12} />}
      <span>{label}</span>
    </button>
  );

  return (
    <section>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
        <div className="setting-group-title" style={{ marginBottom: 0 }}>
          Autopilot push &amp; scheduled briefs
        </div>
        <button
          type="button"
          className="btn btn-outline btn-xs"
          onClick={() => (composerOpen ? setComposerOpen(false) : openAdd('slack'))}
        >
          {!composerOpen && <Plus size={12} />}
          <span>{composerOpen ? 'Close' : 'Add channel'}</span>
        </button>
      </div>

      <div className="setting-list">
        {/* Intro / Quick Connect Strip when empty */}
        {channels.length === 0 && !composerOpen && (
          <div style={{ padding: '14px 0', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
              <span className="setting-row-icon" style={{ marginTop: 1 }}>
                <BellRing size={18} />
              </span>
              <div>
                <div style={{ font: 'var(--Body2)', fontWeight: 560 }}>
                  Deliver daily briefs &amp; VIP alerts straight to your phone
                </div>
                <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)', marginTop: 2 }}>
                  Push morning summaries, Commitment Radar reminders, 2FA codes, and high-risk contract red flags to
                  Slack, Microsoft Teams, Telegram (with /brief &amp; Archive buttons), or Feishu — 100% locally from
                  your Tiiny box.
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingLeft: 28 }}>
              {(['slack', 'teams', 'telegram', 'feishu'] as NotificationProvider[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  className="btn btn-outline btn-xs"
                  style={{ height: 30, padding: '0 11px', gap: 6 }}
                  onClick={() => openAdd(p)}
                >
                  <ProviderIcon provider={p} size={13} />
                  <span>Connect {PROVIDER_META[p].short}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Existing Channels */}
        {channels.map((ch) => {
          const pm = PROVIDER_META[ch.provider];
          const schedParts: string[] = [];
          if (ch.scheduleMorningEnabled) schedParts.push(`Morning ${ch.scheduleMorningTime}`);
          if (ch.scheduleEveningEnabled) schedParts.push(`Evening ${ch.scheduleEveningTime}`);
          if (ch.scheduleWeekdaysOnly && schedParts.length > 0) schedParts.push('Weekdays');
          const alertParts: string[] = [];
          if (ch.alertVipUrgent) alertParts.push('VIP');
          if (ch.alert2faCodes) alertParts.push('2FA');
          if (ch.alertRedFlags) alertParts.push('Red Flags');
          const targetPreview =
            ch.provider === 'telegram'
              ? `Chat ${ch.configPreview.chatId || '—'}${ch.configPreview.allowCommands ? ' · /brief bot' : ''}`
              : ch.configPreview.webhookPreview || 'Configured';

          return (
            <div
              key={ch.id}
              className="setting-row"
              style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10, padding: '14px 0' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <div
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 9,
                      background: pm.badgeBg,
                      color: pm.badgeColor,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <ProviderIcon provider={ch.provider} size={16} />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                      <span style={{ font: 'var(--Body2)', fontWeight: 580 }}>{ch.name}</span>
                      <span
                        className="pill"
                        style={{ background: pm.badgeBg, color: pm.badgeColor, fontSize: 11, padding: '1px 7px' }}
                      >
                        {pm.short}
                      </span>
                      {ch.lastStatus === 'ok' && (
                        <span
                          style={{
                            fontSize: 11,
                            color: 'var(--state-success)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                          }}
                        >
                          <CheckCircle2 size={11} />
                          {formatRelative(ch.lastSentAt)}
                        </span>
                      )}
                      {ch.lastStatus === 'error' && (
                        <span
                          title={ch.lastError || 'Delivery error'}
                          style={{
                            fontSize: 11,
                            color: 'var(--state-error)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                          }}
                        >
                          <AlertCircle size={11} />
                          Error
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        font: 'var(--Label-regular)',
                        color: 'var(--text-tertiary)',
                        fontSize: 11.5,
                        marginTop: 2,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {targetPreview}
                      {schedParts.length > 0 ? ` · ${schedParts.join(', ')}` : ''}
                      {alertParts.length > 0 ? ` · Alerts: ${alertParts.join('/')}` : ''}
                    </div>
                    {ch.lastStatus === 'error' && ch.lastError && (
                      <div style={{ fontSize: 11, color: 'var(--state-error)', marginTop: 3 }}>
                        {ch.lastError}
                      </div>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  className={`tiiny-switch ${ch.enabled ? 'on' : ''}`}
                  onClick={() => handleToggleEnabled(ch)}
                  aria-label={`Toggle ${ch.name}`}
                >
                  <span className="tiiny-switch-thumb" />
                </button>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', paddingLeft: 42 }}>
                <button
                  type="button"
                  className="btn btn-outline btn-xs"
                  disabled={busyAction !== null}
                  onClick={() => handleTest(ch)}
                >
                  <Zap size={12} />
                  <span>{busyAction === `test:${ch.id}` ? 'Sending…' : 'Send test'}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={busyAction !== null}
                  onClick={() => handleSendBrief(ch)}
                >
                  <Sparkles size={12} />
                  <span>{busyAction === `brief:${ch.id}` ? 'Sending…' : 'Send brief now'}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => openEdit(ch)}
                >
                  <Edit3 size={12} />
                  <span>Edit</span>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  style={{ color: 'var(--state-error)', marginLeft: 'auto' }}
                  onClick={() => handleDelete(ch)}
                  title="Delete channel"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          );
        })}

        {/* Add / Edit Channel Form */}
        {composerOpen && (
          <div
            style={{
              padding: '14px 0 16px 0',
              borderTop: channels.length > 0 ? '1px solid var(--border-subtle)' : undefined,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            {/* Provider Selector */}
            <div>
              <div style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 6 }}>
                {form.editingId ? 'Edit channel' : 'Choose platform'}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6 }}>
                {(['slack', 'teams', 'telegram', 'feishu'] as NotificationProvider[]).map((p) => {
                  const selected = form.provider === p;
                  return (
                    <button
                      key={p}
                      type="button"
                      disabled={Boolean(form.editingId)}
                      onClick={() =>
                        setForm((prev) => ({
                          ...prev,
                          provider: p,
                          name:
                            !prev.name || Object.values(PROVIDER_META).some((m) => m.label === prev.name)
                              ? PROVIDER_META[p].label
                              : prev.name,
                        }))
                      }
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 6,
                        height: 34,
                        borderRadius: 'var(--radius-8)',
                        border: `1.5px solid ${selected ? 'var(--blue)' : 'var(--border-subtle)'}`,
                        background: selected ? 'var(--blue-10)' : 'var(--fill-bg)',
                        color: selected ? 'var(--blue)' : 'var(--text-primary)',
                        fontSize: 12.5,
                        fontWeight: selected ? 600 : 500,
                        cursor: form.editingId ? 'default' : 'pointer',
                        opacity: form.editingId && !selected ? 0.5 : 1,
                      }}
                    >
                      <ProviderIcon provider={p} size={13} />
                      <span>{PROVIDER_META[p].short}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Interactive 3-Step Visual Setup Guide */}
            <ChannelSetupGuide
              key={`${form.editingId || 'new'}-${form.provider}`}
              provider={form.provider}
              defaultOpen={!form.editingId}
              onFocusCredential={() => credentialInputRef.current?.focus()}
            />

            {/* Channel Name + Credentials */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div>
                <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                  Channel name
                </label>
                <input
                  className="input input-compact"
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder={meta.label}
                />
              </div>
              <div>
                <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                  Daily Mail link URL (for Open button)
                </label>
                <input
                  className="input input-compact"
                  value={form.appUrl}
                  onChange={(e) => setForm((f) => ({ ...f, appUrl: e.target.value }))}
                  placeholder="http://10.77.56.207:51000"
                />
              </div>
            </div>

            {form.provider === 'telegram' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div>
                  <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                    Bot Token {form.editingId ? '(leave blank to keep current)' : ''}
                  </label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      ref={credentialInputRef}
                      className="input input-compact"
                      type="password"
                      style={{ flex: 1 }}
                      value={form.botToken}
                      onChange={(e) => setForm((f) => ({ ...f, botToken: e.target.value }))}
                      placeholder={meta.placeholder}
                    />
                    <button
                      type="button"
                      className="btn btn-outline btn-xs"
                      style={{ height: 32, whiteSpace: 'nowrap' }}
                      disabled={detectingTg}
                      onClick={handleDetectTelegram}
                    >
                      {detectingTg ? 'Detecting…' : 'Detect Chat ID'}
                    </button>
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, alignItems: 'end' }}>
                  <div>
                    <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                      Chat ID
                    </label>
                    <input
                      className="input input-compact"
                      value={form.chatId}
                      onChange={(e) => setForm((f) => ({ ...f, chatId: e.target.value }))}
                      placeholder="e.g. 582910482"
                    />
                  </div>
                  <div style={{ paddingBottom: 2 }}>
                    {renderToggleChip('Interactive Bot (/brief & buttons)', form.allowCommands, () =>
                      setForm((f) => ({ ...f, allowCommands: !f.allowCommands }))
                    )}
                  </div>
                </div>
                {detectedChats.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {detectedChats.map((c) => (
                      <button
                        key={c.chatId}
                        type="button"
                        className="btn btn-outline btn-xs"
                        onClick={() => setForm((f) => ({ ...f, chatId: c.chatId }))}
                      >
                        Use {c.title} ({c.chatId})
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div>
                  <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                    Webhook URL {form.editingId ? '(leave blank to keep current)' : ''}
                  </label>
                  <input
                    ref={credentialInputRef}
                    className="input input-compact"
                    type="password"
                    value={form.webhookUrl}
                    onChange={(e) => setForm((f) => ({ ...f, webhookUrl: e.target.value }))}
                    placeholder={meta.placeholder}
                  />
                </div>
                {form.provider === 'feishu' && (
                  <div>
                    <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                      Signing Secret (optional)
                    </label>
                    <input
                      className="input input-compact"
                      type="password"
                      value={form.signingSecret}
                      onChange={(e) => setForm((f) => ({ ...f, signingSecret: e.target.value }))}
                      placeholder="Leave blank if signature verification is not enabled"
                    />
                  </div>
                )}
              </div>
            )}

            {/* Schedules */}
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 'var(--radius-10)',
                background: 'var(--fill-bg)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)' }}>
                <Clock size={13} />
                <span>Scheduled Briefs (Local Box Time)</span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={form.scheduleMorningEnabled}
                    onChange={(e) => setForm((f) => ({ ...f, scheduleMorningEnabled: e.target.checked }))}
                  />
                  <span>Morning Brief</span>
                  <input
                    type="time"
                    className="input input-compact"
                    style={{ width: 96, height: 28, padding: '0 6px' }}
                    value={form.scheduleMorningTime}
                    disabled={!form.scheduleMorningEnabled}
                    onChange={(e) => setForm((f) => ({ ...f, scheduleMorningTime: e.target.value }))}
                  />
                </label>

                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={form.scheduleEveningEnabled}
                    onChange={(e) => setForm((f) => ({ ...f, scheduleEveningEnabled: e.target.checked }))}
                  />
                  <span>Evening Recap</span>
                  <input
                    type="time"
                    className="input input-compact"
                    style={{ width: 96, height: 28, padding: '0 6px' }}
                    value={form.scheduleEveningTime}
                    disabled={!form.scheduleEveningEnabled}
                    onChange={(e) => setForm((f) => ({ ...f, scheduleEveningTime: e.target.value }))}
                  />
                </label>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {renderToggleChip('Weekdays only (Mon–Fri)', form.scheduleWeekdaysOnly, () =>
                  setForm((f) => ({ ...f, scheduleWeekdaysOnly: !f.scheduleWeekdaysOnly }))
                )}
                {renderToggleChip('Monthly Expense Rollup (28th)', form.scheduleMonthlyExpenseEnabled, () =>
                  setForm((f) => ({ ...f, scheduleMonthlyExpenseEnabled: !f.scheduleMonthlyExpenseEnabled }))
                )}
              </div>
            </div>

            {/* Real-time Alerts & Brief Modules */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div>
                <div style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 6 }}>
                  Real-time instant alerts
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {renderToggleChip('VIP & Urgent', form.alertVipUrgent, () =>
                    setForm((f) => ({ ...f, alertVipUrgent: !f.alertVipUrgent }))
                  )}
                  {renderToggleChip('2FA Codes', form.alert2faCodes, () =>
                    setForm((f) => ({ ...f, alert2faCodes: !f.alert2faCodes }))
                  )}
                  {renderToggleChip('Contract Red Flags', form.alertRedFlags, () =>
                    setForm((f) => ({ ...f, alertRedFlags: !f.alertRedFlags }))
                  )}
                </div>
              </div>
              <div>
                <div style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 6 }}>
                  Include in scheduled briefs
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {renderToggleChip('Commitment Radar', form.includeCommitments, () =>
                    setForm((f) => ({ ...f, includeCommitments: !f.includeCommitments }))
                  )}
                  {renderToggleChip('Calendar Slots', form.includeCalendar, () =>
                    setForm((f) => ({ ...f, includeCalendar: !f.includeCalendar }))
                  )}
                  {renderToggleChip('Expenses & VAT', form.includeExpenses, () =>
                    setForm((f) => ({ ...f, includeExpenses: !f.includeExpenses }))
                  )}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => setComposerOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-solid btn-xs"
                style={{ height: 30, padding: '0 14px' }}
                disabled={saving}
                onClick={handleSave}
              >
                {saving ? 'Saving…' : form.editingId ? 'Save changes' : 'Save channel'}
              </button>
            </div>
          </div>
        )}

        {/* Recent Delivery History */}
        {logs.length > 0 && (
          <div style={{ borderTop: '1px solid var(--border-subtle)', padding: '10px 0 4px 0' }}>
            <button
              type="button"
              onClick={() => setShowLogs((v) => !v)}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                width: '100%',
                background: 'transparent',
                border: 'none',
                padding: '2px 0',
                cursor: 'pointer',
                color: 'var(--text-tertiary)',
                fontSize: 12,
                fontWeight: 520,
              }}
            >
              <span>Recent deliveries ({logs.length})</span>
              {showLogs ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>

            {showLogs && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                {logs.slice(0, 8).map((log) => (
                  <div
                    key={log.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      fontSize: 11.5,
                      padding: '6px 8px',
                      borderRadius: 8,
                      background: 'var(--fill-bg)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      {log.status === 'sent' ? (
                        <CheckCircle2 size={12} style={{ color: 'var(--state-success)', flexShrink: 0 }} />
                      ) : (
                        <AlertCircle size={12} style={{ color: 'var(--state-error)', flexShrink: 0 }} />
                      )}
                      <span
                        style={{
                          fontWeight: 540,
                          color: 'var(--text-primary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {log.title}
                      </span>
                      {log.channelName && (
                        <span style={{ color: 'var(--text-tertiary)', flexShrink: 0 }}>· {log.channelName}</span>
                      )}
                    </div>
                    <span style={{ color: 'var(--text-tertiary)', flexShrink: 0 }}>
                      {formatRelative(log.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
};
