import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { MailAccount, OAuthCapabilities, ProviderPreset } from '../types';
import { ProviderVisualGuide } from './ProviderVisualGuide';

interface Props {
  open: boolean;
  initialProvider?: string | null; // null => start on Step 1 provider picker
  initialOAuthSetup?: boolean; // true => jump straight into 1-Click OAuth tab & setup form
  onClose: () => void;
  onConnected: (account: MailAccount) => void;
  onToast: (msg: string) => void;
}

const PROVIDER_SUBTITLES: Record<string, string> = {
  gmail: 'Gmail only (20s) or Gmail + Calendar (OAuth)',
  outlook: '1-Click Microsoft Sign-In (Mail & Calendar)',
  icloud: 'App-Specific Password · Auto IMAP',
  fastmail: 'App Password · Auto IMAP/SMTP',
  yahoo: 'App Password · Auto IMAP/SMTP',
  zoho: 'App Password · Auto IMAP/SMTP',
  qq: '16-char IMAP Authorization Code',
  '163': 'IMAP Authorization Password',
  custom: 'Any standard IMAP / SMTP server',
};

export const ConnectModal: React.FC<Props> = ({
  open,
  initialProvider,
  initialOAuthSetup,
  onClose,
  onConnected,
  onToast,
}) => {
  const [providers, setProviders] = useState<ProviderPreset[]>([]);
  const [oauth, setOauth] = useState<OAuthCapabilities | null>(null);
  const [step, setStep] = useState<'pick' | 'connect'>(initialProvider ? 'connect' : 'pick');
  const [selectedId, setSelectedId] = useState<string>(initialProvider || 'gmail');
  const [gmailMode, setGmailMode] = useState<'oauth' | 'app_password'>('app_password');
  const jsonInputRef = useRef<HTMLInputElement>(null);

  // In-app 1-click OAuth quick setup form
  const [showOAuthSetup, setShowOAuthSetup] = useState(false);
  const [oauthClientId, setOauthClientId] = useState('');
  const [oauthClientSecret, setOauthClientSecret] = useState('');
  const [oauthRedirectOrigin, setOauthRedirectOrigin] = useState('');
  const [savingOAuth, setSavingOAuth] = useState(false);
  const [copiedUri, setCopiedUri] = useState(false);

  // IMAP / SMTP form
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [imapHost, setImapHost] = useState('imap.gmail.com');
  const [imapPort, setImapPort] = useState(993);
  const [imapSecure, setImapSecure] = useState(true);
  const [smtpHost, setSmtpHost] = useState('smtp.gmail.com');
  const [smtpPort, setSmtpPort] = useState(465);
  const [smtpSecure, setSmtpSecure] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [saving, setSaving] = useState(false);

  // Tiiny Cloud Outlook popup + status polling state
  const [cloudConnecting, setCloudConnecting] = useState<'mail' | 'calendar' | null>(null);
  const [cloudNotice, setCloudNotice] = useState<string | null>(null);
  const [connectedOutlookMail, setConnectedOutlookMail] = useState<MailAccount | null>(null);
  const [calendarJustConnected, setCalendarJustConnected] = useState(false);
  const cloudPollRef = useRef<AbortController | null>(null);

  const stopCloudPolling = () => {
    cloudPollRef.current?.abort();
    cloudPollRef.current = null;
    setCloudConnecting(null);
  };

  const applyPreset = (
    p: ProviderPreset,
    oauthCaps?: OAuthCapabilities | null,
    forceOAuthSetup = false
  ) => {
    setSelectedId(p.id);
    setImapHost(p.imapHost);
    setImapPort(p.imapPort);
    setImapSecure(p.imapSecure);
    setSmtpHost(p.smtpHost);
    setSmtpPort(p.smtpPort);
    setSmtpSecure(p.smtpSecure);
    setShowAdvanced(p.id === 'custom');
    setTestResult(null);
    const caps = oauthCaps ?? oauth;
    if (p.id === 'gmail') {
      setOauthRedirectOrigin(caps?.details.gmail.redirectOrigin || '');
      if (forceOAuthSetup) {
        setGmailMode('oauth');
        setShowOAuthSetup(!caps?.gmail);
      } else {
        setShowOAuthSetup(false);
        setGmailMode(caps?.gmail ? 'oauth' : 'app_password');
      }
    } else if (p.id === 'outlook') {
      setOauthRedirectOrigin(caps?.details.outlook.redirectOrigin || '');
      const isCloud = caps?.details.outlook.mode === 'tiiny_cloud';
      setShowOAuthSetup(isCloud ? false : !caps?.outlook || forceOAuthSetup);
    } else {
      setShowOAuthSetup(false);
    }
  };

  const refreshProviders = async (targetProvider?: string, forceOAuthSetup = false) => {
    const res = await api.getProviders();
    setProviders(res.providers);
    setOauth(res.oauth);
    const chosen = res.providers.find((p) => p.id === (targetProvider || selectedId)) || res.providers[0];
    if (chosen) applyPreset(chosen, res.oauth, forceOAuthSetup);
  };

  useEffect(() => {
    if (!open) {
      stopCloudPolling();
      return;
    }
    setStep(initialProvider ? 'connect' : 'pick');
    setSelectedId(initialProvider || 'gmail');
    setOauthClientId('');
    setOauthClientSecret('');
    setTestResult(null);
    setCloudNotice(null);
    setConnectedOutlookMail(null);
    setCalendarJustConnected(false);
    stopCloudPolling();
    void refreshProviders(initialProvider || 'gmail', Boolean(initialOAuthSetup));
    return () => {
      stopCloudPolling();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialProvider, initialOAuthSetup]);

  const handleEmailBlur = async () => {
    if (!email.includes('@')) return;
    try {
      const { provider } = await api.detectProvider(email);
      if (provider.id !== 'custom') {
        setImapHost(provider.imapHost);
        setImapPort(provider.imapPort);
        setImapSecure(provider.imapSecure);
        setSmtpHost(provider.smtpHost);
        setSmtpPort(provider.smtpPort);
        setSmtpSecure(provider.smtpSecure);
        if (selectedId === 'custom') setSelectedId(provider.id);
      }
    } catch {
      // ignore
    }
  };

  if (!open) return null;

  const activePreset = providers.find((p) => p.id === selectedId);
  const isOAuthProvider = selectedId === 'gmail' || selectedId === 'outlook';
  const isOAuthReady =
    selectedId === 'gmail'
      ? Boolean(oauth?.gmail)
      : selectedId === 'outlook'
        ? Boolean(oauth?.outlook)
        : false;
  const oauthDetail =
    selectedId === 'gmail'
      ? oauth?.details.gmail
      : selectedId === 'outlook'
        ? oauth?.details.outlook
        : undefined;

  const showImapForm = !isOAuthProvider || (selectedId === 'gmail' && gmailMode === 'app_password');
  const effectivePassword =
    selectedId === 'gmail' && gmailMode === 'app_password' ? password.replace(/\s+/g, '') : password;

  const effectiveRedirectUri = (() => {
    const custom = oauthRedirectOrigin.trim().replace(/\/+$/, '');
    if (custom && (selectedId === 'gmail' || selectedId === 'outlook')) {
      return `${custom}/api/oauth/${selectedId}/callback`;
    }
    return oauthDetail?.redirectUri || '';
  })();

  const handleCopyUri = async () => {
    if (!effectiveRedirectUri) return;
    await navigator.clipboard.writeText(effectiveRedirectUri);
    setCopiedUri(true);
    onToast('Redirect URI copied');
    setTimeout(() => setCopiedUri(false), 1800);
  };

  const handleImportGoogleJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as {
        web?: { client_id?: string; client_secret?: string };
        installed?: { client_id?: string; client_secret?: string };
      };
      const block = parsed.web || parsed.installed;
      if (!block?.client_id || !block?.client_secret) {
        onToast('Could not find client_id / client_secret in this JSON file');
        return;
      }
      setOauthClientId(block.client_id);
      setOauthClientSecret(block.client_secret);
      onToast('Imported Google OAuth credentials — click Save to enable');
    } catch {
      onToast('Invalid JSON file');
    } finally {
      e.target.value = '';
    }
  };

  const handleSaveOAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOAuthProvider || !oauthClientId.trim() || !oauthClientSecret.trim()) return;
    setSavingOAuth(true);
    try {
      const res = await api.saveOAuthConfig({
        provider: selectedId as 'gmail' | 'outlook',
        clientId: oauthClientId.trim(),
        clientSecret: oauthClientSecret.trim(),
        redirectOrigin: oauthRedirectOrigin.trim() || undefined,
      });
      setOauth(res.oauth);
      setOauthClientId('');
      setOauthClientSecret('');
      setShowOAuthSetup(false);
      await refreshProviders(selectedId);
      onToast(`1-click ${selectedId === 'gmail' ? 'Google' : 'Microsoft'} sign-in enabled`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save OAuth configuration');
    } finally {
      setSavingOAuth(false);
    }
  };

  const isOutlookCloudMode = selectedId === 'outlook' && oauth?.details.outlook.mode === 'tiiny_cloud';

  const handleStartOAuth = async (provider: 'gmail' | 'outlook') => {
    if (provider === 'outlook' && oauth?.details.outlook.mode === 'tiiny_cloud') {
      await handleStartOutlookCloud('mail');
      return;
    }
    try {
      const { url } = await api.startOAuth(provider);
      window.location.href = url;
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not start sign-in');
    }
  };

  const handleStartOutlookCloud = async (surface: 'mail' | 'calendar') => {
    stopCloudPolling();
    setCloudConnecting(surface);
    setCloudNotice(null);

    // Open blank tab synchronously on user click so browsers never block the popup
    const popup = window.open('about:blank', '_blank');
    try {
      const { url } = await api.getOutlookCloudAuthUrl(surface);
      if (popup && !popup.closed) {
        popup.location.href = url;
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      try {
        popup?.close();
      } catch {
        // ignore
      }
      setCloudConnecting(null);
      const msg = err instanceof Error ? err.message : 'Could not start Microsoft sign-in';
      setCloudNotice(msg);
      onToast(msg);
      return;
    }

    const controller = new AbortController();
    cloudPollRef.current = controller;
    const deadline = Date.now() + 180_000;

    const checkOnce = async (): Promise<boolean> => {
      try {
        const res = await api.getOutlookCloudStatus(surface);
        if (controller.signal.aborted) return true;
        if (surface === 'mail' && res.connected && res.account) {
          stopCloudPolling();
          setConnectedOutlookMail(res.account);
          onConnected(res.account);
          if (res.calendarConnected) {
            setCalendarJustConnected(true);
            onToast(`Connected ${res.account.email} (Mail + Calendar) — syncing…`);
            onClose();
          } else {
            onToast(`Connected ${res.account.email} — syncing mail…`);
          }
          return true;
        }
        if (surface === 'calendar' && res.connected) {
          stopCloudPolling();
          setCalendarJustConnected(true);
          onToast(
            res.syncError
              ? `Outlook Calendar connected (${res.syncError})`
              : `Outlook Calendar connected · ${res.syncedCount || 0} upcoming event${res.syncedCount === 1 ? '' : 's'}`
          );
          onClose();
          return true;
        }
      } catch {
        // transient network error while polling -> continue until deadline
      }
      return false;
    };

    const onFocus = () => {
      if (!controller.signal.aborted) void checkOnce();
    };
    window.addEventListener('focus', onFocus);

    try {
      while (!controller.signal.aborted && Date.now() < deadline) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1500);
          controller.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
        });
        if (controller.signal.aborted) break;
        const done = await checkOnce();
        if (done) break;
      }
      if (!controller.signal.aborted && Date.now() >= deadline) {
        setCloudConnecting(null);
        setCloudNotice('Sign-in is still pending. Finish approving in the Microsoft tab, then click “Check again”.');
      }
    } finally {
      window.removeEventListener('focus', onFocus);
      if (cloudPollRef.current === controller) cloudPollRef.current = null;
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testConnection({
        email,
        password: effectivePassword,
        imapHost,
        imapPort,
        imapSecure,
        smtpHost,
        smtpPort,
        smtpSecure,
      });
      setTestResult({ ok: res.ok, message: res.message });
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : 'Connection failed' });
    } finally {
      setTesting(false);
    }
  };

  const handleConnectImap = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setTestResult(null);
    try {
      const res = await api.connectAccount({
        name: name.trim() || undefined,
        email: email.trim(),
        provider: selectedId,
        password: effectivePassword,
        imapHost,
        imapPort,
        imapSecure,
        smtpHost,
        smtpPort,
        smtpSecure,
        syncDays: 30,
        syncLimit: 50,
        twoWaySync: false,
      });
      onConnected(res.account);
      onToast(`Connected ${res.account.email} — syncing mail…`);
      onClose();
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : 'Could not connect mailbox' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-panel" style={{ maxWidth: step === 'pick' ? 660 : 840 }}>
        {/* Header with 2-step breadcrumb */}
        <div
          style={{
            padding: '14px 20px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            {step === 'connect' && (
              <button
                type="button"
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                onClick={() => setStep('pick')}
                title="Change provider"
                aria-label="Back to providers"
              >
                <ArrowLeft size={15} />
              </button>
            )}
            <Mail size={16} style={{ flexShrink: 0 }} />
            <span style={{ font: 'var(--Title2-Emphasized)' }}>
              {step === 'pick' ? 'Connect your email' : `Connect ${activePreset?.name || 'mailbox'}`}
            </span>

            {/* Step indicator pills */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 4 }}>
              <span className={`pill ${step === 'pick' ? 'pill-blue' : 'pill-neutral'}`}>1. Provider</span>
              <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>→</span>
              <span className={`pill ${step === 'connect' ? 'pill-blue' : 'pill-neutral'}`}>2. Setup</span>
            </div>
          </div>

          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        {/* Step 1: Visual Provider Picker */}
        {step === 'pick' ? (
          <div style={{ overflowY: 'auto', padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ font: 'var(--Body2)', color: 'var(--text-secondary)' }}>
              Choose your mailbox provider — Daily Mail configures IMAP/SMTP or 1-click OAuth automatically and shows a visual step-by-step guide.
            </div>

            <div className="provider-card-grid">
              {providers.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    applyPreset(p);
                    setStep('connect');
                  }}
                  style={{
                    textAlign: 'left',
                    padding: '14px 14px',
                    borderRadius: 'var(--radius-16)',
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--fill-bg)',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    transition: 'background 150ms, border-color 150ms',
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = 'var(--fill-hover)';
                    e.currentTarget.style.borderColor = 'var(--border-default)';
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = 'var(--fill-bg)';
                    e.currentTarget.style.borderColor = 'var(--border-subtle)';
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ font: 'var(--Title2-Emphasized)', color: 'var(--text-primary)' }}>{p.name}</span>
                    {p.oauthConfigured ? (
                      <span className="pill pill-green" style={{ height: 18, fontSize: 10 }}>
                        1-click
                      </span>
                    ) : (
                      <ArrowRight size={13} style={{ color: 'var(--icon-arrow)' }} />
                    )}
                  </div>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                    {PROVIDER_SUBTITLES[p.id] || p.note}
                  </div>
                </button>
              ))}
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                font: 'var(--Label-regular)',
                color: 'var(--text-tertiary)',
                paddingTop: 4,
              }}
            >
              <ShieldCheck size={14} style={{ color: 'var(--state-success)', flexShrink: 0 }} />
              <span>Encrypted locally · Read-only sync by default (last 30 days) · Never sends without your click</span>
            </div>
          </div>
        ) : (
          /* Step 2: Split Guided Connect Workspace (Left: Form | Right: Interactive Visual Guide) */
          <div style={{ overflowY: 'auto', padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Clear 2-option decision cards for Gmail: Email only (App Password) vs Email + Calendar (OAuth) */}
            {selectedId === 'gmail' && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
                <button
                  type="button"
                  onClick={() => setGmailMode('app_password')}
                  style={{
                    textAlign: 'left',
                    padding: '11px 13px',
                    borderRadius: 'var(--radius-12)',
                    border:
                      gmailMode === 'app_password'
                        ? '1.5px solid var(--fill-primary)'
                        : '1px solid var(--border-default)',
                    background:
                      gmailMode === 'app_password' ? 'var(--fill-control-surface)' : 'var(--fill-bg)',
                    boxShadow:
                      gmailMode === 'app_password' ? '0 2px 8px rgba(0, 0, 0, 0.06)' : 'none',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    transition: 'border-color 120ms, background 120ms',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        font: 'var(--Body2)',
                        fontWeight: 600,
                        color: 'var(--text-primary)',
                      }}
                    >
                      <Mail size={14} />
                      <span>Gmail only</span>
                    </span>
                    <span className="pill pill-neutral" style={{ height: 19, fontSize: 10.5 }}>
                      Fastest · 20s
                    </span>
                  </div>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-secondary)', lineHeight: '16px' }}>
                    Recommended if you only need email — use a 16-char App Password.
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setGmailMode('oauth')}
                  style={{
                    textAlign: 'left',
                    padding: '11px 13px',
                    borderRadius: 'var(--radius-12)',
                    border:
                      gmailMode === 'oauth'
                        ? '1.5px solid var(--fill-primary)'
                        : '1px solid var(--border-default)',
                    background:
                      gmailMode === 'oauth' ? 'var(--fill-control-surface)' : 'var(--fill-bg)',
                    boxShadow:
                      gmailMode === 'oauth' ? '0 2px 8px rgba(0, 0, 0, 0.06)' : 'none',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    transition: 'border-color 120ms, background 120ms',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        font: 'var(--Body2)',
                        fontWeight: 600,
                        color: 'var(--text-primary)',
                      }}
                    >
                      <Calendar size={14} />
                      <span>Gmail + Calendar</span>
                    </span>
                    <span
                      className={`pill ${isOAuthReady ? 'pill-green' : 'pill-blue'}`}
                      style={{ height: 19, fontSize: 10.5 }}
                    >
                      {isOAuthReady ? '1-click ready' : 'Google OAuth'}
                    </span>
                  </div>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-secondary)', lineHeight: '16px' }}>
                    Connect mail &amp; Google Calendar together for AI meeting scheduling.
                  </div>
                </button>
              </div>
            )}

            <div className="connect-split-grid">
              {/* LEFT COLUMN: Credentials / Action Form */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {isOAuthProvider && (selectedId === 'outlook' || gmailMode === 'oauth') && (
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
                    {isOAuthReady ? (
                      <>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <div>
                            <div style={{ font: 'var(--Title2-Emphasized)' }}>
                              {selectedId === 'gmail' ? 'Sign in with Google' : 'Sign in with Microsoft'}
                            </div>
                            <div style={{ font: 'var(--Label-regular)', color: 'var(--text-secondary)' }}>
                              {selectedId === 'gmail'
                                ? 'Syncs Gmail & Google Calendar natively over HTTPS. No passwords stored.'
                                : isOutlookCloudMode
                                  ? 'Zero Azure setup — connects Outlook Mail & Calendar via Tiiny Connectors.'
                                  : 'Syncs Outlook Mail & Calendar natively over HTTPS. No passwords stored.'}
                            </div>
                          </div>
                          <span className="pill pill-green">
                            {isOutlookCloudMode ? 'Tiiny Cloud' : 'Ready'}
                          </span>
                        </div>

                        {connectedOutlookMail && selectedId === 'outlook' ? (
                          <div
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 10,
                              padding: '12px 13px',
                              borderRadius: 'var(--radius-12)',
                              background: 'var(--fill-control-surface)',
                              border: '1px solid var(--border-default)',
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--state-success)', font: 'var(--Body2)', fontWeight: 600 }}>
                              <CheckCircle2 size={15} />
                              <span>Outlook Mail connected ({connectedOutlookMail.email})</span>
                            </div>
                            <div style={{ font: 'var(--Label-regular)', color: 'var(--text-secondary)' }}>
                              {calendarJustConnected
                                ? 'Outlook Calendar is also linked for AI scheduling.'
                                : 'Want Personal AI to check your free time and create Outlook invites too?'}
                            </div>
                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                              {!calendarJustConnected && (
                                <button
                                  type="button"
                                  className="btn btn-solid btn-sm"
                                  disabled={cloudConnecting === 'calendar'}
                                  onClick={() => void handleStartOutlookCloud('calendar')}
                                >
                                  {cloudConnecting === 'calendar' ? (
                                    <>
                                      <RefreshCw size={13} className="spin" />
                                      <span>Waiting for Calendar sign-in…</span>
                                    </>
                                  ) : (
                                    <>
                                      <Calendar size={13} />
                                      <span>Also connect Outlook Calendar</span>
                                    </>
                                  )}
                                </button>
                              )}
                              <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>
                                Done — Go to Inbox
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="btn btn-solid btn-lg"
                              style={{ width: '100%' }}
                              disabled={cloudConnecting !== null}
                              onClick={() => void handleStartOAuth(selectedId as 'gmail' | 'outlook')}
                            >
                              {cloudConnecting === 'mail' ? (
                                <>
                                  <RefreshCw size={15} className="spin" />
                                  <span>Waiting for Microsoft sign-in…</span>
                                </>
                              ) : (
                                <span>Continue with {selectedId === 'gmail' ? 'Google' : 'Microsoft'}</span>
                              )}
                            </button>

                            {cloudConnecting && (
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                  padding: '8px 10px',
                                  borderRadius: 'var(--radius-10)',
                                  background: 'var(--blue-05)',
                                  border: '1px solid var(--border-subtle)',
                                  font: 'var(--Label-regular)',
                                  color: 'var(--text-secondary)',
                                }}
                              >
                                <span>Finish signing in from the opened Microsoft tab — Daily Mail detects it automatically.</span>
                                <button type="button" className="btn btn-ghost btn-xs" onClick={stopCloudPolling}>
                                  Cancel
                                </button>
                              </div>
                            )}

                            {cloudNotice && (
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                  padding: '8px 10px',
                                  borderRadius: 'var(--radius-10)',
                                  background: 'var(--fill-control-surface)',
                                  border: '1px solid var(--border-default)',
                                  font: 'var(--Label-regular)',
                                  color: 'var(--text-secondary)',
                                }}
                              >
                                <span>{cloudNotice}</span>
                                <button
                                  type="button"
                                  className="btn btn-outline btn-xs"
                                  onClick={async () => {
                                    const res = await api.getOutlookCloudStatus('mail');
                                    if (res.connected && res.account) {
                                      setConnectedOutlookMail(res.account);
                                      onConnected(res.account);
                                      setCloudNotice(null);
                                      onToast(`Connected ${res.account.email} — syncing mail…`);
                                    } else {
                                      onToast('Not connected yet — complete sign-in in the Microsoft tab first.');
                                    }
                                  }}
                                >
                                  Check again
                                </button>
                              </div>
                            )}
                          </>
                        )}

                        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            onClick={() => setShowOAuthSetup((v) => !v)}
                          >
                            {showOAuthSetup
                              ? 'Hide custom OAuth credentials'
                              : isOutlookCloudMode
                                ? 'Advanced: custom Azure OAuth app'
                                : 'Update OAuth credentials'}
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <KeyRound size={15} style={{ color: 'var(--icon-emphasis)' }} />
                          <span style={{ font: 'var(--Title2-Emphasized)' }}>
                            Enable 1-click {selectedId === 'gmail' ? 'Google (Gmail & Calendar)' : 'Outlook (Mail & Calendar)'}
                          </span>
                        </div>
                        {selectedId === 'outlook' && (
                          <div
                            style={{
                              padding: '9px 11px',
                              borderRadius: 'var(--radius-10)',
                              background: 'var(--blue-05)',
                              border: '1px solid var(--border-subtle)',
                              font: 'var(--Label-regular)',
                              color: 'var(--text-secondary)',
                              lineHeight: '17px',
                            }}
                          >
                            <strong style={{ color: 'var(--text-primary)' }}>Zero-Azure shortcut:</strong> Start Daily Mail with{' '}
                            <code style={{ fontFamily: 'var(--font-family-code)', fontSize: 11 }}>OUTLOOK_CLOUD_BASE_URL</code>{' '}
                            &amp;{' '}
                            <code style={{ fontFamily: 'var(--font-family-code)', fontSize: 11 }}>OUTLOOK_CLOUD_API_KEY</code>{' '}
                            injected (pre-configured in Tiiny Box deployments), or configure a custom Azure app below.
                          </div>
                        )}
                      </>
                    )}

                    {selectedId === 'gmail' && oauth?.details.gmail.redirectUriWarning && !oauthRedirectOrigin.trim() && (
                      <div
                        style={{
                          padding: '9px 11px',
                          borderRadius: 'var(--radius-10)',
                          background: 'var(--yellow-05, rgba(245, 158, 11, 0.08))',
                          border: '1px solid var(--border-subtle)',
                          font: 'var(--Label-regular)',
                          color: 'var(--text-secondary)',
                          lineHeight: '17px',
                        }}
                      >
                        <strong style={{ color: 'var(--text-primary)' }}>Hosted / LAN notice:</strong>{' '}
                        {oauth.details.gmail.redirectUriWarning}
                      </div>
                    )}

                    {(!isOAuthReady || showOAuthSetup) && (
                      <form
                        onSubmit={handleSaveOAuth}
                        autoComplete="off"
                        style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
                      >
                        {effectiveRedirectUri && (
                          <div>
                            <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                              Authorized Redirect URI
                            </label>
                            <div style={{ display: 'flex', gap: 6 }}>
                              <input
                                className="input input-compact"
                                readOnly
                                value={effectiveRedirectUri}
                                style={{ fontFamily: 'var(--font-family-code)', fontSize: 11 }}
                              />
                              <button type="button" className="btn btn-outline btn-sm" onClick={handleCopyUri}>
                                {copiedUri ? <Check size={13} /> : <Copy size={13} />}
                              </button>
                            </div>
                          </div>
                        )}

                        <div>
                          <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                            Public HTTPS Origin (optional — for nginx / reverse proxy)
                          </label>
                          <input
                            className="input input-compact"
                            name="oauth_redirect_origin"
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="https://mail.yourdomain.com (leave empty for localhost or X-Forwarded headers)"
                            value={oauthRedirectOrigin}
                            onChange={(e) => setOauthRedirectOrigin(e.target.value)}
                          />
                        </div>

                        <div>
                          <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                            Client ID
                          </label>
                          <input
                            className="input input-compact"
                            name="oauth_client_id"
                            autoComplete="off"
                            spellCheck={false}
                            required
                            placeholder="Paste Client ID (xxx.apps.googleusercontent.com)"
                            value={oauthClientId}
                            onChange={(e) => setOauthClientId(e.target.value)}
                          />
                        </div>

                        <div>
                          <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                            Client Secret
                          </label>
                          <input
                            className="input input-compact"
                            name="oauth_client_secret"
                            type="password"
                            autoComplete="new-password"
                            required
                            placeholder="Paste Client Secret (GOCSPX-...)"
                            value={oauthClientSecret}
                            onChange={(e) => setOauthClientSecret(e.target.value)}
                          />
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', paddingTop: 2 }}>
                          {selectedId === 'gmail' ? (
                            <>
                              <input
                                ref={jsonInputRef}
                                type="file"
                                accept="application/json,.json"
                                style={{ display: 'none' }}
                                onChange={handleImportGoogleJson}
                              />
                              <button
                                type="button"
                                className="btn btn-outline btn-xs"
                                style={{ height: 30 }}
                                onClick={() => jsonInputRef.current?.click()}
                              >
                                <Upload size={12} />
                                <span>Import JSON</span>
                              </button>
                            </>
                          ) : (
                            <span />
                          )}
                          <button
                            type="submit"
                            className="btn btn-solid btn-sm"
                            disabled={savingOAuth || !oauthClientId.trim() || !oauthClientSecret.trim()}
                          >
                            {savingOAuth ? 'Saving…' : 'Save & enable'}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}

                {showImapForm && (
                  <form onSubmit={handleConnectImap} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div>
                      <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                        Email address
                      </label>
                      <input
                        className="input input-compact"
                        type="email"
                        required
                        placeholder={selectedId === 'gmail' ? 'you@gmail.com' : 'you@domain.com'}
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        onBlur={handleEmailBlur}
                      />
                    </div>

                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                        <label style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)' }}>
                          {activePreset?.requiresAppPassword ? 'App Password' : 'Password / App Password'}
                        </label>
                        {selectedId === 'gmail' && (
                          <span style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                            Spaces auto-removed
                          </span>
                        )}
                      </div>
                      <input
                        className="input input-compact"
                        type="password"
                        required
                        placeholder={
                          selectedId === 'gmail'
                            ? 'abcd efgh ijkl mnop'
                            : activePreset?.requiresAppPassword
                              ? 'Paste App Password / Auth Code'
                              : 'Enter password'
                        }
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                      />
                    </div>

                    <div>
                      <label style={{ display: 'block', font: 'var(--Label-Emphasized)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                        Display name (optional)
                      </label>
                      <input
                        className="input input-compact"
                        placeholder="Shown on emails you send"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                      />
                    </div>

                    <div>
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        style={{ padding: 0, color: 'var(--text-secondary)' }}
                        onClick={() => setShowAdvanced(!showAdvanced)}
                      >
                        {showAdvanced ? 'Hide' : 'Show'} IMAP &amp; SMTP settings ({imapHost || 'custom'}:{imapPort})
                      </button>

                      {showAdvanced && (
                        <div style={{ marginTop: 8, display: 'grid', gridTemplateColumns: '1fr 76px 66px', gap: 6, alignItems: 'end' }}>
                          <div>
                            <label style={{ display: 'block', font: 'var(--Label-regular)', color: 'var(--text-tertiary)', marginBottom: 2 }}>
                              IMAP host
                            </label>
                            <input className="input input-compact" value={imapHost} onChange={(e) => setImapHost(e.target.value)} />
                          </div>
                          <div>
                            <label style={{ display: 'block', font: 'var(--Label-regular)', color: 'var(--text-tertiary)', marginBottom: 2 }}>
                              Port
                            </label>
                            <input
                              className="input input-compact"
                              type="number"
                              value={imapPort}
                              onChange={(e) => setImapPort(Number(e.target.value))}
                            />
                          </div>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 4, height: 32, font: 'var(--Label-regular)' }}>
                            <input type="checkbox" checked={imapSecure} onChange={(e) => setImapSecure(e.target.checked)} />
                            TLS
                          </label>

                          <div>
                            <label style={{ display: 'block', font: 'var(--Label-regular)', color: 'var(--text-tertiary)', marginBottom: 2 }}>
                              SMTP host
                            </label>
                            <input className="input input-compact" value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} />
                          </div>
                          <div>
                            <label style={{ display: 'block', font: 'var(--Label-regular)', color: 'var(--text-tertiary)', marginBottom: 2 }}>
                              Port
                            </label>
                            <input
                              className="input input-compact"
                              type="number"
                              value={smtpPort}
                              onChange={(e) => setSmtpPort(Number(e.target.value))}
                            />
                          </div>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 4, height: 32, font: 'var(--Label-regular)' }}>
                            <input type="checkbox" checked={smtpSecure} onChange={(e) => setSmtpSecure(e.target.checked)} />
                            TLS
                          </label>
                        </div>
                      )}
                    </div>

                    {testResult && (
                      <div
                        style={{
                          padding: '9px 11px',
                          borderRadius: 'var(--radius-10)',
                          background: testResult.ok ? 'var(--green-10)' : 'var(--red-10)',
                          color: testResult.ok ? 'var(--state-success)' : 'var(--state-error)',
                          font: 'var(--Label-Emphasized)',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                        }}
                      >
                        {testResult.ok ? <CheckCircle2 size={14} /> : <Lock size={14} />}
                        <span>{testResult.message}</span>
                      </div>
                    )}

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 4 }}>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={handleTest}
                        disabled={testing || !email || !effectivePassword || !imapHost || !smtpHost}
                      >
                        {testing ? 'Testing…' : 'Test connection'}
                      </button>
                      <button
                        type="submit"
                        className="btn btn-solid btn-sm"
                        disabled={saving || !email || !effectivePassword || !imapHost || !smtpHost}
                      >
                        {saving ? 'Connecting…' : 'Connect mailbox'}
                      </button>
                    </div>
                  </form>
                )}

                {/* Safety note */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    font: 'var(--Label-regular)',
                    color: 'var(--text-tertiary)',
                    marginTop: 'auto',
                  }}
                >
                  <ShieldCheck size={14} style={{ color: 'var(--state-success)', flexShrink: 0 }} />
                  <span>Encrypted locally · Read-only sync by default · Never auto-sends.</span>
                </div>
              </div>

              {/* RIGHT COLUMN: Interactive Visual Step-by-Step Guide */}
              <ProviderVisualGuide
                providerId={selectedId}
                gmailMode={gmailMode}
                outlookMode={
                  selectedId === 'outlook'
                    ? showOAuthSetup
                      ? 'custom_oauth'
                      : oauth?.details.outlook.mode || 'none'
                    : undefined
                }
                redirectUri={oauthDetail?.redirectUri}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
