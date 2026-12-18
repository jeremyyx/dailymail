import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  KeyRound,
  Lock,
  PictureInPicture2,
  Server,
  ShieldCheck,
} from 'lucide-react';

interface GuideStep {
  title: string;
  description: string;
  actionLabel?: string;
  actionUrl?: string;
  tip?: string;
  tipLink?: { label: string; url: string };
  renderVisual: () => React.ReactNode;
}

interface Props {
  providerId: string;
  gmailMode: 'oauth' | 'app_password';
  outlookMode?: 'tiiny_cloud' | 'custom_oauth' | 'none';
  redirectUri?: string;
  onFocusPassword?: () => void;
}

function openInNewTab(url: string) {
  window.open(url, '_blank', 'noopener,noreferrer');
}

function supportsDocumentPiP(): boolean {
  return typeof window !== 'undefined' && 'documentPictureInPicture' in window;
}

async function openFloatingGuidePiP(steps: GuideStep[], redirectUri?: string) {
  const dpip = (window as unknown as {
    documentPictureInPicture?: {
      requestWindow: (opts: { width: number; height: number }) => Promise<Window>;
    };
  }).documentPictureInPicture;
  if (!dpip) return false;

  try {
    const pipWin = await dpip.requestWindow({ width: 390, height: 540 });
    const doc = pipWin.document;
    doc.title = 'Daily Mail · Setup Guide';

    const style = doc.createElement('style');
    style.textContent = `
      * { box-sizing: border-box; }
      body {
        margin: 0;
        padding: 14px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        background: #fafafa;
        color: #111827;
        font-size: 13px;
        line-height: 1.45;
      }
      .hdr {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 12px;
      }
      .hdr-title { font-weight: 700; font-size: 14px; }
      .hdr-badge {
        font-size: 11px;
        color: #0066cc;
        background: #eaf4ff;
        padding: 2px 8px;
        border-radius: 99px;
        font-weight: 600;
      }
      .card {
        background: #fff;
        border: 1px solid #e5e7eb;
        border-radius: 12px;
        padding: 11px 12px;
        margin-bottom: 10px;
      }
      .step-top {
        display: flex;
        align-items: flex-start;
        gap: 8px;
      }
      .step-top input[type="checkbox"] {
        margin-top: 3px;
        accent-color: #111;
        cursor: pointer;
      }
      .step-title { font-weight: 650; font-size: 13px; color: #111; }
      .step-desc { font-size: 12px; color: #52525b; margin: 4px 0 8px 22px; }
      .actions { display: flex; flex-wrap: wrap; gap: 6px; margin-left: 22px; }
      .btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        border-radius: 8px;
        padding: 6px 10px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        text-decoration: none;
        border: 1px solid #111;
        background: #111;
        color: #fff;
      }
      .btn:hover { opacity: 0.9; }
      .btn-outline {
        background: #fff;
        color: #111;
        border-color: #d4d4d8;
      }
      .btn-outline:hover { background: #f4f4f5; }
      .uri-box {
        margin: 8px 0 0 22px;
        display: flex;
        align-items: center;
        gap: 6px;
        background: #f4f4f5;
        border: 1px solid #e4e4e7;
        border-radius: 8px;
        padding: 5px 8px;
      }
      .uri-code {
        flex: 1;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11px;
        color: #27272a;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    `;
    doc.head.appendChild(style);

    const hdr = doc.createElement('div');
    hdr.className = 'hdr';
    hdr.innerHTML = `<span class="hdr-title">Daily Mail · Setup Guide</span><span class="hdr-badge">Pinned on top</span>`;
    doc.body.appendChild(hdr);

    steps.forEach((step, idx) => {
      const card = doc.createElement('div');
      card.className = 'card';

      const top = doc.createElement('label');
      top.className = 'step-top';
      const cb = doc.createElement('input');
      cb.type = 'checkbox';
      const title = doc.createElement('span');
      title.className = 'step-title';
      title.textContent = `Step ${idx + 1}. ${step.title}`;
      cb.addEventListener('change', () => {
        card.style.opacity = cb.checked ? '0.58' : '1';
      });
      top.append(cb, title);
      card.appendChild(top);

      const desc = doc.createElement('div');
      desc.className = 'step-desc';
      desc.textContent = step.description;
      card.appendChild(desc);

      const actions = doc.createElement('div');
      actions.className = 'actions';
      if (step.actionUrl && step.actionLabel) {
        const a = doc.createElement('a');
        a.className = 'btn';
        a.href = step.actionUrl;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = `${step.actionLabel} ↗`;
        actions.appendChild(a);
      }
      if (step.tipLink) {
        const a2 = doc.createElement('a');
        a2.className = 'btn btn-outline';
        a2.href = step.tipLink.url;
        a2.target = '_blank';
        a2.rel = 'noopener noreferrer';
        a2.textContent = `${step.tipLink.label} ↗`;
        actions.appendChild(a2);
      }
      if (actions.childNodes.length > 0) card.appendChild(actions);

      if (redirectUri && step.description.toLowerCase().includes('redirect uri')) {
        const uriBox = doc.createElement('div');
        uriBox.className = 'uri-box';
        const code = doc.createElement('span');
        code.className = 'uri-code';
        code.textContent = redirectUri;
        const copyBtn = doc.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'btn btn-outline';
        copyBtn.style.padding = '3px 8px';
        copyBtn.style.fontSize = '11px';
        copyBtn.textContent = 'Copy URI';
        copyBtn.addEventListener('click', () => {
          void pipWin.navigator.clipboard?.writeText(redirectUri).catch(() => {});
          copyBtn.textContent = 'Copied!';
          setTimeout(() => {
            copyBtn.textContent = 'Copy URI';
          }, 1500);
        });
        uriBox.append(code, copyBtn);
        card.appendChild(uriBox);
      }

      doc.body.appendChild(card);
    });

    return true;
  } catch {
    return false;
  }
}

const MiniWindow: React.FC<{ urlBar: string; children: React.ReactNode }> = ({ urlBar, children }) => (
  <div
    style={{
      borderRadius: 'var(--radius-12)',
      border: '1px solid var(--border-default)',
      background: 'var(--fill-input)',
      overflow: 'hidden',
      boxShadow: '0 2px 10px rgba(0, 0, 0, 0.05)',
    }}
  >
    {/* Mini browser chrome */}
    <div
      style={{
        height: 26,
        padding: '0 10px',
        background: 'var(--fill-bg)',
        borderBottom: '1px solid var(--border-subtle)',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
      }}
    >
      <div style={{ display: 'flex', gap: 4 }}>
        <span style={{ width: 6, height: 6, borderRadius: 99, background: 'var(--border-default)' }} />
        <span style={{ width: 6, height: 6, borderRadius: 99, background: 'var(--border-default)' }} />
        <span style={{ width: 6, height: 6, borderRadius: 99, background: 'var(--border-default)' }} />
      </div>
      <div
        style={{
          flex: 1,
          height: 16,
          borderRadius: 4,
          background: 'var(--fill-input)',
          border: '1px solid var(--border-subtle)',
          padding: '0 6px',
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          fontSize: 10,
          fontFamily: 'var(--font-family-code)',
          color: 'var(--text-tertiary)',
          overflow: 'hidden',
          whiteSpace: 'nowrap',
          textOverflow: 'ellipsis',
        }}
      >
        <Lock size={8} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{urlBar}</span>
      </div>
    </div>
    <div style={{ padding: 14 }}>{children}</div>
  </div>
);

const HighlightBox: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div
    style={{
      border: '1.5px solid var(--state-info)',
      background: 'var(--blue-05)',
      borderRadius: 'var(--radius-8)',
      padding: '8px 10px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    }}
  >
    {children}
  </div>
);

// Show the redirect URI for the actual external origin (compose-manager may
// publish the app on a different host port than the container's internal 3001).
const publicOrigin =
  typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3001';

function buildSteps(
  providerId: string,
  gmailMode: 'oauth' | 'app_password',
  redirectUri?: string,
  outlookMode?: 'tiiny_cloud' | 'custom_oauth' | 'none'
): GuideStep[] {
  if (providerId === 'gmail' && gmailMode === 'app_password') {
    return [
      {
        title: 'Create an App Password for Daily Mail',
        description: 'Open Google App Passwords, enter "Daily Mail", and click Create.',
        actionLabel: 'Open Google App Passwords',
        actionUrl: 'https://myaccount.google.com/apppasswords',
        tip: 'Page says “not available”? Google requires 2-Step Verification to be turned on first.',
        tipLink: {
          label: 'Turn on 2-Step Verification in Google Security',
          url: 'https://myaccount.google.com/security',
        },
        renderVisual: () => (
          <MiniWindow urlBar="myaccount.google.com/apppasswords">
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>App passwords</div>
            <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 4 }}>App name</div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <div
                style={{
                  flex: 1,
                  height: 28,
                  borderRadius: 6,
                  border: '1.5px solid var(--state-info)',
                  background: 'var(--blue-05)',
                  padding: '0 8px',
                  display: 'flex',
                  alignItems: 'center',
                  fontSize: 12,
                  fontWeight: 500,
                }}
              >
                Daily Mail
              </div>
              <div
                style={{
                  height: 28,
                  padding: '0 12px',
                  borderRadius: 6,
                  background: 'var(--state-info)',
                  color: '#fff',
                  fontSize: 11,
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                }}
              >
                Create
              </div>
            </div>
          </MiniWindow>
        ),
      },
      {
        title: 'Copy the 16-letter code & paste on the left',
        description: 'Google shows a 16-character code in a popup. Copy it directly into the App Password field.',
        tip: 'Don’t worry about spaces — Daily Mail strips spaces automatically.',
        renderVisual: () => (
          <MiniWindow urlBar="myaccount.google.com/apppasswords">
            <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 8 }}>
              Generated app password
            </div>
            <HighlightBox>
              <code
                style={{
                  fontFamily: 'var(--font-family-code)',
                  fontSize: 13,
                  fontWeight: 700,
                  letterSpacing: '0.08em',
                  color: 'var(--text-primary)',
                }}
              >
                abcd efgh ijkl mnop
              </code>
              <span className="pill pill-blue" style={{ fontSize: 10, height: 18 }}>
                Copy
              </span>
            </HighlightBox>
            <div
              style={{
                marginTop: 8,
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11,
                color: 'var(--state-info)',
                fontWeight: 500,
              }}
            >
              <ArrowLeft size={12} />
              <span>Paste into the App Password field on the left</span>
            </div>
          </MiniWindow>
        ),
      },
    ];
  }

  if (providerId === 'gmail' && gmailMode === 'oauth') {
    return [
      {
        title: 'Enable Gmail & Calendar APIs',
        description: 'Open API Library and click Enable on Gmail API, then also enable Google Calendar API so your schedule syncs automatically.',
        actionLabel: 'Open Gmail API Library',
        actionUrl: 'https://console.cloud.google.com/apis/library/gmail.googleapis.com',
        tip: 'Enabling Google Calendar API lets Daily Mail auto-sync your calendar right after 1-click sign-in.',
        tipLink: {
          label: 'Also enable Google Calendar API',
          url: 'https://console.cloud.google.com/apis/library/calendar-json.googleapis.com',
        },
        renderVisual: () => (
          <MiniWindow urlBar="console.cloud.google.com/apis/library">
            <HighlightBox>
              <div>
                <div style={{ fontSize: 12, fontWeight: 600 }}>Gmail API</div>
                <div style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>Google Workspace · Mail read &amp; send</div>
              </div>
              <span
                style={{
                  padding: '3px 10px',
                  borderRadius: 6,
                  background: 'var(--state-info)',
                  color: '#fff',
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                Enable
              </span>
            </HighlightBox>
          </MiniWindow>
        ),
      },
      {
        title: 'Add your Gmail under Test Users',
        description: 'In OAuth Consent Screen → Audience, add your Gmail address to Test Users (prevents 403 error).',
        actionLabel: 'Open Consent Screen',
        actionUrl: 'https://console.cloud.google.com/apis/credentials/consent',
        renderVisual: () => (
          <MiniWindow urlBar="console.cloud.google.com/apis/credentials/consent">
            <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Audience · Testing mode</div>
            <HighlightBox>
              <div>
                <div style={{ fontSize: 11, fontWeight: 600 }}>Test users</div>
                <div style={{ fontSize: 10, color: 'var(--text-secondary)' }}>you@gmail.com</div>
              </div>
              <span className="pill pill-blue" style={{ fontSize: 10, height: 18 }}>
                + Add users
              </span>
            </HighlightBox>
          </MiniWindow>
        ),
      },
      {
        title: 'Create Web Client ID & Import JSON',
        description:
          'Create a Web Application OAuth Client ID, paste the URI under “Authorized redirect URIs” (NOT JavaScript origins), download JSON, and click “Import JSON”.',
        actionLabel: 'Open Credentials',
        actionUrl: 'https://console.cloud.google.com/apis/credentials',
        renderVisual: () => (
          <MiniWindow urlBar="console.cloud.google.com/apis/credentials">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 11, fontWeight: 600 }}>OAuth 2.0 Client ID (Web application)</div>
              <div
                style={{
                  fontSize: 10,
                  fontFamily: 'var(--font-family-code)',
                  padding: '5px 8px',
                  borderRadius: 6,
                  background: 'var(--fill-bg)',
                  color: 'var(--text-secondary)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {redirectUri || `${publicOrigin}/api/oauth/gmail/callback`}
              </div>
              <HighlightBox>
                <span style={{ fontSize: 11, fontWeight: 600 }}>client_secret_xxx.json</span>
                <span className="pill pill-green" style={{ fontSize: 10, height: 18 }}>
                  Download JSON
                </span>
              </HighlightBox>
            </div>
          </MiniWindow>
        ),
      },
    ];
  }

  if (providerId === 'outlook' && outlookMode === 'tiiny_cloud') {
    return [
      {
        title: 'Sign in with your Microsoft account',
        description:
          'Click "Continue with Microsoft" on the left. Daily Mail uses Tiiny Connectors so you never need to touch Azure Portal or configure tenants.',
        tip: 'Works with personal @outlook.com / @hotmail.com and Microsoft 365 work accounts.',
        renderVisual: () => (
          <MiniWindow urlBar="login.microsoftonline.com · Sign in">
            <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Microsoft Account Authorization</div>
            <HighlightBox>
              <div style={{ fontSize: 11, color: 'var(--text-primary)', fontWeight: 500 }}>
                Zero Azure setup · 1-click sign-in via Tiiny Connectors
              </div>
              <Check size={14} style={{ color: 'var(--state-success)', flexShrink: 0 }} />
            </HighlightBox>
          </MiniWindow>
        ),
      },
      {
        title: 'Return to Daily Mail (auto-sync starts)',
        description:
          'Once you approve access in the Microsoft tab, Daily Mail detects the connection automatically and starts syncing Outlook Mail. You can also link Outlook Calendar in 1 click.',
        renderVisual: () => (
          <MiniWindow urlBar="Daily Mail · Outlook Connected">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <HighlightBox>
                <span style={{ fontSize: 11, fontWeight: 500 }}>Outlook Mail · Connected &amp; syncing</span>
                <Check size={13} style={{ color: 'var(--state-success)', flexShrink: 0 }} />
              </HighlightBox>
              <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                Optional: click “Connect Outlook Calendar” next to unlock AI free-slot scheduling.
              </div>
            </div>
          </MiniWindow>
        ),
      },
    ];
  }

  if (providerId === 'outlook') {
    return [
      {
        title: 'Register an app in Microsoft Entra',
        description: 'Click "New registration" and choose "Personal Microsoft accounts & organizational directories".',
        actionLabel: 'Open Microsoft Entra',
        actionUrl: 'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
        tip: 'No approval wait — works immediately for all @outlook.com, @hotmail.com, and M365 accounts.',
        renderVisual: () => (
          <MiniWindow urlBar="portal.azure.com · App registrations">
            <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Supported account types</div>
            <HighlightBox>
              <div style={{ fontSize: 11, color: 'var(--text-primary)', fontWeight: 500 }}>
                Accounts in any organizational directory and personal Microsoft accounts
              </div>
              <Check size={14} style={{ color: 'var(--state-info)', flexShrink: 0 }} />
            </HighlightBox>
          </MiniWindow>
        ),
      },
      {
        title: 'Set Web Redirect URI',
        description: 'Under Redirect URI, select platform "Web" and paste the Redirect URI shown on the left.',
        renderVisual: () => (
          <MiniWindow urlBar="portal.azure.com · Authentication">
            <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Redirect URI (Web)</div>
            <HighlightBox>
              <span
                style={{
                  fontSize: 10,
                  fontFamily: 'var(--font-family-code)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {redirectUri || `${publicOrigin}/api/oauth/outlook/callback`}
              </span>
            </HighlightBox>
          </MiniWindow>
        ),
      },
      {
        title: 'Copy Client ID & Secret Value',
        description: 'Copy Application (client) ID from Overview, then create a secret under Certificates & secrets.',
        tip: 'Important: Copy the Secret "Value" column — NOT the "Secret ID".',
        renderVisual: () => (
          <MiniWindow urlBar="portal.azure.com · Certificates & secrets">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: 10, color: 'var(--text-tertiary)' }}>
                <span>Value (use this!)</span>
                <span>Secret ID (ignore)</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <div
                  style={{
                    padding: '6px 8px',
                    borderRadius: 6,
                    border: '1.5px solid var(--state-success)',
                    background: 'var(--green-05)',
                    fontSize: 11,
                    fontFamily: 'var(--font-family-code)',
                    fontWeight: 600,
                  }}
                >
                  8Q~xYz…
                </div>
                <div
                  style={{
                    padding: '6px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--fill-bg)',
                    fontSize: 11,
                    fontFamily: 'var(--font-family-code)',
                    color: 'var(--text-tertiary)',
                    textDecoration: 'line-through',
                  }}
                >
                  a4b9-…
                </div>
              </div>
            </div>
          </MiniWindow>
        ),
      },
    ];
  }

  if (providerId === 'icloud') {
    return [
      {
        title: 'Open Apple Account Security',
        description: 'Sign in at account.apple.com and click "App-Specific Passwords" under Sign-In and Security.',
        actionLabel: 'Open Apple Account',
        actionUrl: 'https://account.apple.com/account/manage',
        renderVisual: () => (
          <MiniWindow urlBar="account.apple.com">
            <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Sign-In and Security</div>
            <HighlightBox>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <KeyRound size={14} style={{ color: 'var(--state-info)' }} />
                <span style={{ fontSize: 12, fontWeight: 600 }}>App-Specific Passwords</span>
              </div>
              <ChevronRight size={13} style={{ color: 'var(--icon-arrow)' }} />
            </HighlightBox>
          </MiniWindow>
        ),
      },
      {
        title: 'Generate password for Daily Mail',
        description: 'Click the "+" button, enter "Daily Mail" as the label, and confirm with your Apple password.',
        renderVisual: () => (
          <MiniWindow urlBar="account.apple.com">
            <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 6 }}>
              Generate an app-specific password
            </div>
            <HighlightBox>
              <code style={{ fontFamily: 'var(--font-family-code)', fontSize: 12, fontWeight: 700 }}>
                xxxx-xxxx-xxxx-xxxx
              </code>
              <span className="pill pill-blue" style={{ fontSize: 10, height: 18 }}>
                Copy
              </span>
            </HighlightBox>
          </MiniWindow>
        ),
      },
      {
        title: 'Paste on the left & connect',
        description: 'Use your full @icloud.com (or @me.com) address and paste the generated password. IMAP & SMTP are already filled.',
        renderVisual: () => (
          <MiniWindow urlBar="Daily Mail · Auto-configured">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: 'var(--text-tertiary)' }}>IMAP</span>
                <code style={{ fontFamily: 'var(--font-family-code)' }}>imap.mail.me.com:993</code>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: 'var(--text-tertiary)' }}>SMTP</span>
                <code style={{ fontFamily: 'var(--font-family-code)' }}>smtp.mail.me.com:587</code>
              </div>
            </div>
          </MiniWindow>
        ),
      },
    ];
  }

  if (providerId === 'qq' || providerId === '163') {
    const isQq = providerId === 'qq';
    return [
      {
        title: `Enable IMAP/SMTP in ${isQq ? 'QQ Mail' : '163 Mail'} Settings`,
        description: isQq
          ? 'Open QQ Mail → Settings → Account → POP3/IMAP/SMTP and enable IMAP/SMTP service.'
          : 'Open NetEase Mail → Settings → POP3/SMTP/IMAP and turn on IMAP/SMTP service.',
        actionLabel: isQq ? 'Open QQ Mail' : 'Open 163 Mail',
        actionUrl: isQq ? 'https://mail.qq.com' : 'https://mail.163.com',
        renderVisual: () => (
          <MiniWindow urlBar={isQq ? 'mail.qq.com · Settings → Account' : 'mail.163.com · Settings → IMAP'}>
            <HighlightBox>
              <div>
                <div style={{ fontSize: 12, fontWeight: 600 }}>IMAP / SMTP Service</div>
                <div style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>Turn on to generate 16-char auth code</div>
              </div>
              <span className="pill pill-green" style={{ fontSize: 10, height: 18 }}>
                Enabled
              </span>
            </HighlightBox>
          </MiniWindow>
        ),
      },
      {
        title: 'Copy the 16-char Authorization Code',
        description: 'Copy the generated authorization code and paste it into the Password field on the left.',
        tip: 'Do NOT enter your regular account login password — only the IMAP authorization code works.',
        renderVisual: () => (
          <MiniWindow urlBar={isQq ? 'mail.qq.com · Authorization Code' : 'mail.163.com · Auth Password'}>
            <HighlightBox>
              <code style={{ fontFamily: 'var(--font-family-code)', fontSize: 12, fontWeight: 700 }}>
                k9m2p4q8r1s5t7w3
              </code>
              <span className="pill pill-blue" style={{ fontSize: 10, height: 18 }}>
                Auth Code
              </span>
            </HighlightBox>
          </MiniWindow>
        ),
      },
    ];
  }

  if (providerId === 'fastmail' || providerId === 'yahoo' || providerId === 'zoho') {
    const meta: Record<string, { label: string; url: string; path: string }> = {
      fastmail: {
        label: 'Fastmail',
        url: 'https://app.fastmail.com/settings/security/apps',
        path: 'Settings → Privacy & Security → App passwords',
      },
      yahoo: {
        label: 'Yahoo Mail',
        url: 'https://login.yahoo.com/myaccount/security/app-password',
        path: 'Account Security → Generate app password',
      },
      zoho: {
        label: 'Zoho Mail',
        url: 'https://accounts.zoho.com/home#security/security_pwd',
        path: 'Security → Application-Specific Passwords',
      },
    };
    const m = meta[providerId];
    return [
      {
        title: `Create a ${m.label} App Password`,
        description: `Open ${m.path} in a side window and create a password named "Daily Mail" with IMAP & SMTP access.`,
        actionLabel: `Open ${m.label} Security`,
        actionUrl: m.url,
        renderVisual: () => (
          <MiniWindow urlBar={m.url.replace('https://', '')}>
            <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 6 }}>{m.path}</div>
            <HighlightBox>
              <div style={{ fontSize: 12, fontWeight: 600 }}>New App Password: Daily Mail</div>
              <span className="pill pill-blue" style={{ fontSize: 10, height: 18 }}>
                Generate
              </span>
            </HighlightBox>
          </MiniWindow>
        ),
      },
      {
        title: 'Paste password & test connection',
        description: 'IMAP and SMTP hosts are already filled for you. Paste the password on the left and click Connect.',
        renderVisual: () => (
          <MiniWindow urlBar="Daily Mail · Verified TLS">
            <HighlightBox>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Check size={14} style={{ color: 'var(--state-success)' }} />
                <span style={{ fontSize: 12, fontWeight: 600 }}>IMAP 993 &amp; SMTP 465 SSL ready</span>
              </div>
            </HighlightBox>
          </MiniWindow>
        ),
      },
    ];
  }

  // Custom IMAP / SMTP
  return [
    {
      title: 'Enter your IMAP & SMTP server details',
      description: 'Works with any standard mailbox, self-hosted Postfix/Dovecot, corporate Exchange IMAP, or Proton Mail Bridge.',
      renderVisual: () => (
        <MiniWindow urlBar="Standard IMAP + SMTP (TLS)">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <HighlightBox>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Server size={13} style={{ color: 'var(--state-info)' }} />
                <span style={{ fontSize: 11, fontWeight: 600 }}>Incoming (IMAP)</span>
              </div>
              <code style={{ fontSize: 11, fontFamily: 'var(--font-family-code)' }}>Port 993 · SSL/TLS</code>
            </HighlightBox>
            <HighlightBox>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Server size={13} style={{ color: 'var(--state-success)' }} />
                <span style={{ fontSize: 11, fontWeight: 600 }}>Outgoing (SMTP)</span>
              </div>
              <code style={{ fontSize: 11, fontFamily: 'var(--font-family-code)' }}>Port 465 / 587 · TLS</code>
            </HighlightBox>
          </div>
        </MiniWindow>
      ),
    },
    {
      title: 'Verify before saving',
      description: 'Click "Test connection" to verify both receiving (IMAP) and sending (SMTP) credentials immediately.',
      renderVisual: () => (
        <MiniWindow urlBar="Daily Mail · Live Diagnostics">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--state-success)', fontWeight: 600 }}>
              <Check size={13} /> IMAP login verified
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--state-success)', fontWeight: 600 }}>
              <Check size={13} /> SMTP handshake verified
            </div>
          </div>
        </MiniWindow>
      ),
    },
  ];
}

export const ProviderVisualGuide: React.FC<Props> = ({ providerId, gmailMode, outlookMode, redirectUri }) => {
  const steps = buildSteps(providerId, gmailMode, redirectUri, outlookMode);
  const [stepIdx, setStepIdx] = useState(0);

  useEffect(() => {
    setStepIdx(0);
  }, [providerId, gmailMode, outlookMode]);

  const current = steps[Math.min(stepIdx, steps.length - 1)];

  return (
    <div
      style={{
        background: 'var(--fill-bg)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-16)',
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
        height: '100%',
      }}
    >
      {/* Header + Pin on top + Step selector pills */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>Visual guide</span>
          {supportsDocumentPiP() && (
            <button
              type="button"
              className="btn btn-outline btn-xs"
              style={{ height: 22, padding: '0 8px', fontSize: 11 }}
              title="Float all setup steps always-on-top over Google Cloud or Outlook"
              onClick={() => void openFloatingGuidePiP(steps, redirectUri)}
            >
              <PictureInPicture2 size={11} />
              <span>Pin on top</span>
            </button>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {steps.map((_, i) => (
            <button
              key={i}
              type="button"
              onClick={() => setStepIdx(i)}
              style={{
                height: 22,
                minWidth: 22,
                padding: '0 7px',
                borderRadius: 'var(--radius-full)',
                border: 'none',
                background: i === stepIdx ? 'var(--fill-primary)' : 'var(--fill-hover)',
                color: i === stepIdx ? 'var(--text-primary-inverse)' : 'var(--text-secondary)',
                font: 'var(--Label-Emphasized)',
                cursor: 'pointer',
              }}
            >
              {i + 1}
            </button>
          ))}
        </div>
      </div>

      {/* Step title & copy */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ font: 'var(--Title2-Emphasized)', color: 'var(--text-primary)' }}>
          Step {stepIdx + 1}. {current.title}
        </div>
        <div style={{ font: 'var(--Label-regular)', color: 'var(--text-secondary)', lineHeight: '18px' }}>
          {current.description}
        </div>
      </div>

      {/* Interactive Miniature Visual Mockup */}
      <div>{current.renderVisual()}</div>

      {/* High-contrast Side-by-side Popout CTA Button */}
      {current.actionUrl && current.actionLabel && (
        <button
          type="button"
          className="btn btn-solid btn-md"
          style={{
            width: '100%',
            height: 40,
            borderRadius: 'var(--radius-12)',
            justifyContent: 'space-between',
            padding: '0 14px',
            boxShadow: '0 2px 8px rgba(0, 0, 0, 0.12)',
          }}
          onClick={() => openInNewTab(current.actionUrl!)}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              minWidth: 0,
              overflow: 'hidden',
            }}
          >
            <ExternalLink size={14} style={{ flexShrink: 0 }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {current.actionLabel}
            </span>
          </span>
          <span
            style={{
              fontSize: 11,
              fontWeight: 500,
              opacity: 0.78,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              flexShrink: 0,
              whiteSpace: 'nowrap',
            }}
          >
            New tab
            <ChevronRight size={12} />
          </span>
        </button>
      )}

      {(current.tip || current.tipLink) && (
        <div
          style={{
            font: 'var(--Label-regular)',
            color: 'var(--text-secondary)',
            background: 'var(--fill-input)',
            borderRadius: 'var(--radius-10)',
            padding: '9px 11px',
            border: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          {current.tip && (
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, lineHeight: '17px' }}>
              <ShieldCheck size={13} style={{ color: 'var(--icon-secondary)', flexShrink: 0, marginTop: 2 }} />
              <span>{current.tip}</span>
            </div>
          )}
          {current.tipLink && (
            <button
              type="button"
              onClick={() => openInNewTab(current.tipLink!.url)}
              style={{
                alignSelf: 'flex-start',
                border: 'none',
                background: 'transparent',
                padding: '0 0 0 19px',
                cursor: 'pointer',
                color: 'var(--state-info)',
                font: 'var(--Label-Emphasized)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <span>{current.tipLink.label}</span>
              <ExternalLink size={11} />
            </button>
          )}
        </div>
      )}

      {/* Prev / Next Step Footer */}
      {steps.length > 1 && (
        <div style={{ marginTop: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 4 }}>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
            disabled={stepIdx === 0}
          >
            <ChevronLeft size={13} />
            <span>Prev</span>
          </button>
          <span style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
            {stepIdx + 1} / {steps.length}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => setStepIdx((i) => Math.min(steps.length - 1, i + 1))}
            disabled={stepIdx === steps.length - 1}
          >
            <span>Next</span>
            <ChevronRight size={13} />
          </button>
        </div>
      )}
    </div>
  );
};
