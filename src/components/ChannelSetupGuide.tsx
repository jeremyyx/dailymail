import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  Lock,
  Sparkles,
} from 'lucide-react';
import type { NotificationProvider } from '../types';

interface StepSpec {
  title: string;
  description: string;
  actionLabel?: string;
  actionUrl?: string;
  copyChip?: { label: string; value: string };
  urlBar: string;
  renderMock: () => React.ReactNode;
}

interface Props {
  provider: NotificationProvider;
  defaultOpen?: boolean;
  onFocusCredential?: () => void;
}

function openExternal(url: string) {
  window.open(url, '_blank', 'noopener,noreferrer');
}

function MockBrowser({ urlBar, children }: { urlBar: string; children: React.ReactNode }) {
  return (
    <div
      style={{
        borderRadius: 10,
        border: '1px solid var(--border-subtle)',
        background: 'var(--fill-container)',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '6px 10px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--fill-bg)',
        }}
      >
        <span style={{ display: 'inline-flex', gap: 4 }}>
          <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--border-default)' }} />
          <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--border-default)' }} />
          <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--border-default)' }} />
        </span>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            fontSize: 10.5,
            color: 'var(--text-tertiary)',
            fontFamily: 'var(--font-family-code)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          <Lock size={9} />
          {urlBar}
        </span>
      </div>
      <div style={{ padding: '10px 12px', fontSize: 11.5 }}>{children}</div>
    </div>
  );
}

const HIGHLIGHT_BOX: React.CSSProperties = {
  border: '1.5px solid var(--blue)',
  background: 'var(--blue-10)',
  borderRadius: 8,
  padding: '6px 9px',
};

const CHANNEL_GUIDES: Record<NotificationProvider, { estTime: string; steps: StepSpec[] }> = {
  slack: {
    estTime: '~30s',
    steps: [
      {
        title: 'Create a Slack App (From scratch)',
        description: 'Open Slack Apps, click “Create New App” → “From scratch”, name it “Daily Mail”, and pick your workspace.',
        actionLabel: 'Open Slack Apps Portal',
        actionUrl: 'https://api.slack.com/apps',
        urlBar: 'api.slack.com/apps',
        renderMock: () => (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div>
              <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>Your Apps</div>
              <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                From scratch · Name: Daily Mail
              </div>
            </div>
            <span
              style={{
                background: '#007A5A',
                color: '#fff',
                fontWeight: 600,
                fontSize: 11,
                padding: '4px 10px',
                borderRadius: 6,
                whiteSpace: 'nowrap',
              }}
            >
              Create New App
            </span>
          </div>
        ),
      },
      {
        title: 'Turn on Incoming Webhooks',
        description: 'In the left sidebar open “Incoming Webhooks”, toggle it On, then click “Add New Webhook to Workspace” and pick a channel (or DM yourself).',
        urlBar: 'api.slack.com/apps → Incoming Webhooks',
        renderMock: () => (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>Activate Incoming Webhooks</span>
              <span
                style={{
                  background: '#007A5A',
                  color: '#fff',
                  fontSize: 10,
                  fontWeight: 600,
                  padding: '2px 8px',
                  borderRadius: 99,
                }}
              >
                On
              </span>
            </div>
            <div style={{ ...HIGHLIGHT_BOX, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontWeight: 600, color: 'var(--blue)' }}>Add New Webhook to Workspace</span>
              <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>#daily-brief</span>
            </div>
          </div>
        ),
      },
      {
        title: 'Copy Webhook URL & paste below',
        description: 'Copy the generated Webhook URL, paste it into the field below, save, and click “Send test” to preview your Block Kit card.',
        urlBar: 'api.slack.com/apps → Webhook URL',
        renderMock: () => (
          <div style={{ ...HIGHLIGHT_BOX, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <code style={{ fontSize: 10.5, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              https://hooks.slack.com/services/T000/B000/XXXX
            </code>
            <span
              style={{
                background: 'var(--blue)',
                color: '#fff',
                fontSize: 10.5,
                fontWeight: 600,
                padding: '2px 8px',
                borderRadius: 5,
                flexShrink: 0,
              }}
            >
              Copy
            </span>
          </div>
        ),
      },
    ],
  },

  teams: {
    estTime: '~45s',
    steps: [
      {
        title: 'Open Workflows on your Teams channel',
        description: 'In Microsoft Teams, click “···” next to your target channel (e.g. Daily Brief or General) and select “Workflows”.',
        actionLabel: 'Open Microsoft Teams',
        actionUrl: 'https://teams.microsoft.com/',
        urlBar: 'teams.microsoft.com',
        renderMock: () => (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ color: 'var(--text-secondary)' }}>
              <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}># Daily Brief</span> ···
            </div>
            <div style={{ ...HIGHLIGHT_BOX, padding: '3px 9px', fontWeight: 600, color: 'var(--blue)' }}>
              ⚡ Workflows
            </div>
          </div>
        ),
      },
      {
        title: 'Pick “Post to a channel when a webhook request is received”',
        description: 'Select the official Webhook template, name it “Daily Mail”, confirm the Team & Channel, and click “Add workflow”.',
        urlBar: 'Teams → Workflows Templates',
        renderMock: () => (
          <div style={HIGHLIGHT_BOX}>
            <div style={{ fontWeight: 600, color: 'var(--blue)' }}>
              Post to a channel when a webhook request is received
            </div>
            <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', marginTop: 2 }}>
              Supports Daily Mail Adaptive Cards v1.4 natively
            </div>
          </div>
        ),
      },
      {
        title: 'Copy the Workflow URL & paste below',
        description: 'Copy the generated logic.azure.com URL from the confirmation dialog and paste it below. Legacy Office 365 webhook URLs also work.',
        urlBar: 'Teams → Workflow Added',
        renderMock: () => (
          <div style={{ ...HIGHLIGHT_BOX, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <code style={{ fontSize: 10.5, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              https://prod-xx.westus.logic.azure.com/workflows/...
            </code>
            <span
              style={{
                background: 'var(--blue)',
                color: '#fff',
                fontSize: 10.5,
                fontWeight: 600,
                padding: '2px 8px',
                borderRadius: 5,
                flexShrink: 0,
              }}
            >
              Copy
            </span>
          </div>
        ),
      },
    ],
  },

  telegram: {
    estTime: '~30s',
    steps: [
      {
        title: 'Create a private bot via @BotFather',
        description: 'Open @BotFather in Telegram, send /newbot, follow the 2 prompts to name your bot, and copy the HTTP API token it replies with.',
        actionLabel: 'Open @BotFather',
        actionUrl: 'https://t.me/BotFather',
        copyChip: { label: 'Copy /newbot', value: '/newbot' },
        urlBar: 't.me/BotFather',
        renderMock: () => (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <span style={{ background: 'var(--blue)', color: '#fff', padding: '2px 8px', borderRadius: 8, fontSize: 11 }}>
                /newbot
              </span>
            </div>
            <div style={HIGHLIGHT_BOX}>
              <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>Done! Use this token to access the HTTP API:</div>
              <code style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--blue)' }}>
                7421983012:AAH9xK...your_bot_token
              </code>
            </div>
          </div>
        ),
      },
      {
        title: 'Open your new bot & tap Start',
        description: 'Click the t.me/your_bot link in @BotFather’s reply and send /start so Telegram links your private chat to the bot.',
        copyChip: { label: 'Copy /start', value: '/start' },
        urlBar: 't.me/YourDailyMailBot',
        renderMock: () => (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div>
              <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>@YourDailyMailBot</div>
              <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>Tap Start once to authorize your private chat</div>
            </div>
            <span
              style={{
                background: '#0088CC',
                color: '#fff',
                fontWeight: 600,
                fontSize: 11,
                padding: '4px 12px',
                borderRadius: 6,
              }}
            >
              START
            </span>
          </div>
        ),
      },
      {
        title: 'Paste token & click “Detect Chat ID”',
        description: 'Paste the Bot Token below and click “Detect Chat ID” — Daily Mail automatically fills your Chat ID and enables /brief, /commitments, /expenses & Archive buttons (no public IP needed).',
        urlBar: 'Daily Mail · Local Long-Polling Bot',
        renderMock: () => (
          <div style={{ ...HIGHLIGHT_BOX, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div>
              <div style={{ fontWeight: 600, color: 'var(--blue)' }}>Detect Chat ID → Auto-filled</div>
              <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                Commands ready: /brief · /commitments · /expenses
              </div>
            </div>
            <Sparkles size={15} style={{ color: 'var(--blue)', flexShrink: 0 }} />
          </div>
        ),
      },
    ],
  },

  feishu: {
    estTime: '~20s',
    steps: [
      {
        title: 'Add a Custom Bot to your Feishu / Lark group',
        description: 'Open any group chat (or create a solo group) → click “··· Group Settings” → Bots → Add Bot → choose Custom Bot and name it Daily Mail.',
        actionLabel: 'Open Feishu Web',
        actionUrl: 'https://www.feishu.cn/messenger/',
        urlBar: 'feishu.cn → Group Settings → Bots',
        renderMock: () => (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div>
              <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>Group Bots · Add Bot</div>
              <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>Select Custom Bot</div>
            </div>
            <div style={{ ...HIGHLIGHT_BOX, padding: '3px 9px', fontWeight: 600, color: 'var(--blue)' }}>
              + Custom Bot
            </div>
          </div>
        ),
      },
      {
        title: 'Copy the Webhook URL',
        description: 'After adding the bot, copy the Webhook URL from the setup dialog and paste it below.',
        urlBar: 'Custom Bot → Webhook URL',
        renderMock: () => (
          <div style={{ ...HIGHLIGHT_BOX, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <code style={{ fontSize: 10.5, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              https://open.feishu.cn/open-apis/bot/v2/hook/xxxx
            </code>
            <span
              style={{
                background: 'var(--blue)',
                color: '#fff',
                fontSize: 10.5,
                fontWeight: 600,
                padding: '2px 8px',
                borderRadius: 5,
                flexShrink: 0,
              }}
            >
              Copy
            </span>
          </div>
        ),
      },
      {
        title: 'Optional: enable Signature Verification',
        description: 'If Signature Verification is enabled on your bot, paste the secret into Signing Secret below; otherwise leave it blank and click Send test.',
        urlBar: 'Bot Security · HMAC-SHA256',
        renderMock: () => (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ color: 'var(--text-secondary)' }}>
              <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>Signature Verification</span> · Signed locally via HMAC
            </div>
            <span
              style={{
                fontSize: 10.5,
                color: 'var(--state-success)',
                background: 'var(--green-10)',
                padding: '2px 8px',
                borderRadius: 99,
                fontWeight: 600,
              }}
            >
              Optional
            </span>
          </div>
        ),
      },
    ],
  },
};

export const ChannelSetupGuide: React.FC<Props> = ({
  provider,
  defaultOpen = true,
  onFocusCredential,
}) => {
  const [open, setOpen] = useState(defaultOpen);
  const [stepIdx, setStepIdx] = useState(0);
  const [copiedValue, setCopiedValue] = useState<string | null>(null);

  useEffect(() => {
    setStepIdx(0);
  }, [provider]);

  const spec = CHANNEL_GUIDES[provider];
  const step = spec.steps[stepIdx] || spec.steps[0];
  const total = spec.steps.length;

  const handleCopy = (val: string) => {
    navigator.clipboard?.writeText(val).catch(() => {});
    setCopiedValue(val);
    setTimeout(() => setCopiedValue((cur) => (cur === val ? null : cur)), 1500);
  };

  return (
    <div
      style={{
        borderRadius: 'var(--radius-10)',
        border: '1px solid var(--border-subtle)',
        background: 'var(--fill-bg)',
        overflow: 'hidden',
      }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '8px 12px',
          background: 'transparent',
          border: 'none',
          cursor: 'pointer',
          color: 'var(--text-primary)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 580 }}>
          <BookOpen size={13} style={{ color: 'var(--blue)' }} />
          <span>Step-by-step setup guide</span>
          <span
            className="pill"
            style={{
              fontSize: 10.5,
              padding: '1px 7px',
              background: 'var(--fill-container)',
              color: 'var(--text-tertiary)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            {spec.estTime}
          </span>
        </div>
        <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>{open ? 'Hide' : 'Show'}</span>
      </button>

      {open && (
        <div
          style={{
            padding: '10px 12px 12px 12px',
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {/* Step header & clickable dots */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ fontSize: 12.5, fontWeight: 620, color: 'var(--text-primary)' }}>
              Step {stepIdx + 1}. {step.title}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              {spec.steps.map((s, idx) => {
                const active = idx === stepIdx;
                return (
                  <button
                    key={s.title}
                    type="button"
                    onClick={() => setStepIdx(idx)}
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: 99,
                      border: `1px solid ${active ? 'var(--text-primary)' : 'var(--border-subtle)'}`,
                      background: active ? 'var(--text-primary)' : 'var(--fill-container)',
                      color: active ? 'var(--text-primary-inverse)' : 'var(--text-secondary)',
                      fontSize: 11,
                      fontWeight: 620,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
          </div>

          <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
            {step.description}
          </div>

          <MockBrowser urlBar={step.urlBar}>{step.renderMock()}</MockBrowser>

          {/* Action row */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {step.actionUrl && step.actionLabel && (
                <button
                  type="button"
                  className="btn btn-solid btn-xs"
                  style={{ height: 28, padding: '0 10px', gap: 5 }}
                  onClick={() => openExternal(step.actionUrl!)}
                >
                  <ExternalLink size={11} />
                  <span>{step.actionLabel}</span>
                </button>
              )}
              {step.copyChip && (
                <button
                  type="button"
                  className="btn btn-outline btn-xs"
                  style={{ height: 28, padding: '0 10px', gap: 5 }}
                  onClick={() => handleCopy(step.copyChip!.value)}
                >
                  {copiedValue === step.copyChip.value ? <Check size={11} /> : <Copy size={11} />}
                  <span>{copiedValue === step.copyChip.value ? 'Copied!' : step.copyChip.label}</span>
                </button>
              )}
              {stepIdx === total - 1 && onFocusCredential && (
                <button
                  type="button"
                  className="btn btn-outline btn-xs"
                  style={{ height: 28, padding: '0 10px' }}
                  onClick={onFocusCredential}
                >
                  Jump to input ↓
                </button>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                disabled={stepIdx === 0}
                onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
              >
                <ChevronLeft size={12} />
                <span>Prev</span>
              </button>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)', padding: '0 4px' }}>
                {stepIdx + 1} / {total}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                disabled={stepIdx === total - 1}
                onClick={() => setStepIdx((i) => Math.min(total - 1, i + 1))}
              >
                <span>Next</span>
                <ChevronRight size={12} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
