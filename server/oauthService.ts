import crypto from 'node:crypto';
import { config } from './config.ts';
import { decryptSecret, encryptSecret } from './crypto.ts';
import { db } from './db.ts';
import { getOutlookCloudBaseUrl, isOutlookCloudConfigured } from './outlookCloudService.ts';

export type OAuthProvider = 'gmail' | 'outlook';

interface OAuthStateEntry {
  provider: OAuthProvider;
  callbackUrl: string;
  createdAt: number;
}

interface StoredOAuthAppRow {
  provider: string;
  client_id: string;
  encrypted_client_secret: string;
  redirect_origin?: string | null;
  updated_at: string;
}

const pendingStates = new Map<string, OAuthStateEntry>();

function cleanupStates() {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [k, v] of pendingStates.entries()) {
    if (v.createdAt < cutoff) pendingStates.delete(k);
  }
}

export function normalizeRedirectOrigin(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Redirect origin must be a valid URL such as https://mail.example.com');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Redirect origin must start with https:// or http://');
  }
  return parsed.origin.replace(/\/+$/, '');
}

export function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

export function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || isLoopbackHostname(h)) return false;
  if (h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.internal') || !h.includes('.')) {
    return true;
  }
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10 || a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale raw IP
  return false;
}

export function getGoogleRedirectUriWarning(origin: string): string | undefined {
  try {
    const parsed = new URL(origin);
    if (isLoopbackHostname(parsed.hostname)) return undefined;
    if (isPrivateOrLocalHostname(parsed.hostname)) {
      return `Google OAuth rejects private LAN or raw IP redirect URIs (${parsed.origin}). Set a public HTTPS reverse-proxy origin below (or OAUTH_REDIRECT_ORIGIN), or connect Gmail with an App Password instead.`;
    }
    if (parsed.protocol !== 'https:') {
      return `Google OAuth requires HTTPS for non-localhost domains (${parsed.origin}). Put Daily Mail behind an HTTPS reverse proxy (e.g. nginx) and set your https:// origin below.`;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function getOAuthCredentials(provider: OAuthProvider): {
  clientId: string;
  clientSecret: string;
  redirectOrigin: string;
  source: 'database' | 'env' | 'none';
} {
  const row = db
    .prepare('SELECT * FROM oauth_apps WHERE provider = ?')
    .get(provider) as unknown as StoredOAuthAppRow | undefined;

  const dbRedirectOrigin = row?.redirect_origin ? row.redirect_origin.trim().replace(/\/+$/, '') : '';
  const envRedirectOrigin = config.oauth.redirectOrigin;

  if (row && row.client_id) {
    const secretObj = decryptSecret<{ clientSecret?: string }>(row.encrypted_client_secret);
    if (secretObj?.clientSecret) {
      return {
        clientId: row.client_id.trim(),
        clientSecret: secretObj.clientSecret.trim(),
        redirectOrigin: dbRedirectOrigin || envRedirectOrigin,
        source: 'database',
      };
    }
  }

  if (provider === 'gmail' && config.oauth.googleClientId && config.oauth.googleClientSecret) {
    return {
      clientId: config.oauth.googleClientId.trim(),
      clientSecret: config.oauth.googleClientSecret.trim(),
      redirectOrigin: dbRedirectOrigin || envRedirectOrigin,
      source: 'env',
    };
  }

  if (provider === 'outlook' && config.oauth.microsoftClientId && config.oauth.microsoftClientSecret) {
    return {
      clientId: config.oauth.microsoftClientId.trim(),
      clientSecret: config.oauth.microsoftClientSecret.trim(),
      redirectOrigin: dbRedirectOrigin || envRedirectOrigin,
      source: 'env',
    };
  }

  return { clientId: '', clientSecret: '', redirectOrigin: dbRedirectOrigin || envRedirectOrigin, source: 'none' };
}

export function resolveOAuthRedirectOrigin(provider: OAuthProvider, requestOrigin?: string): string {
  const creds = getOAuthCredentials(provider);
  const chosen = creds.redirectOrigin || requestOrigin || `http://127.0.0.1:${config.port}`;
  return chosen.replace(/\/+$/, '');
}

export function saveOAuthCredentials(
  provider: OAuthProvider,
  clientId: string,
  clientSecret: string,
  redirectOrigin?: string
): void {
  const now = new Date().toISOString();
  const normalizedOrigin = normalizeRedirectOrigin(redirectOrigin);
  db.prepare(`
    INSERT INTO oauth_apps (provider, client_id, encrypted_client_secret, redirect_origin, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(provider) DO UPDATE SET
      client_id = excluded.client_id,
      encrypted_client_secret = excluded.encrypted_client_secret,
      redirect_origin = excluded.redirect_origin,
      updated_at = excluded.updated_at
  `).run(provider, clientId.trim(), encryptSecret({ clientSecret: clientSecret.trim() }), normalizedOrigin || null, now);
}

export function clearOAuthCredentials(provider: OAuthProvider): void {
  db.prepare('DELETE FROM oauth_apps WHERE provider = ?').run(provider);
}

export function getOAuthCapabilities(baseOrigin?: string) {
  const fallbackOrigin = (baseOrigin || `http://127.0.0.1:${config.port}`).replace(/\/+$/, '');
  const gmail = getOAuthCredentials('gmail');
  const outlook = getOAuthCredentials('outlook');
  const gmailOrigin = (gmail.redirectOrigin || fallbackOrigin).replace(/\/+$/, '');
  const outlookOrigin = (outlook.redirectOrigin || fallbackOrigin).replace(/\/+$/, '');
  const outlookCloudConfigured = isOutlookCloudConfigured();
  const outlookCustomConfigured = Boolean(outlook.clientId && outlook.clientSecret);
  const outlookMode: 'tiiny_cloud' | 'custom_oauth' | 'none' = outlookCloudConfigured
    ? 'tiiny_cloud'
    : outlookCustomConfigured
      ? 'custom_oauth'
      : 'none';

  return {
    gmail: Boolean(gmail.clientId && gmail.clientSecret),
    outlook: outlookCloudConfigured || outlookCustomConfigured,
    details: {
      gmail: {
        configured: Boolean(gmail.clientId && gmail.clientSecret),
        source: gmail.source,
        clientIdPreview: gmail.clientId ? `${gmail.clientId.slice(0, 12)}…` : '',
        redirectOrigin: gmail.redirectOrigin,
        redirectUri: `${gmailOrigin}/api/oauth/gmail/callback`,
        redirectUriWarning: getGoogleRedirectUriWarning(gmailOrigin),
      },
      outlook: {
        configured: outlookCloudConfigured || outlookCustomConfigured,
        mode: outlookMode,
        cloudConfigured: outlookCloudConfigured,
        cloudBaseUrl: outlookCloudConfigured ? getOutlookCloudBaseUrl() : '',
        source: outlookCloudConfigured ? ('tiiny_cloud' as const) : outlook.source,
        clientIdPreview: outlookCloudConfigured
          ? 'Tiiny Cloud Connectors'
          : outlook.clientId
            ? `${outlook.clientId.slice(0, 12)}…`
            : '',
        redirectOrigin: outlook.redirectOrigin,
        redirectUri: `${outlookOrigin}/api/oauth/outlook/callback`,
      },
    },
  };
}

export function buildOAuthAuthorizeUrl(provider: OAuthProvider, callbackUrl: string): string {
  cleanupStates();
  const creds = getOAuthCredentials(provider);
  if (!creds.clientId || !creds.clientSecret) {
    throw new Error(
      provider === 'gmail'
        ? 'Google 1-click sign-in is not configured yet. Complete the 2-minute OAuth setup or connect via App Password.'
        : 'Microsoft 1-click sign-in is not configured yet. Complete the 2-minute Outlook OAuth setup first.'
    );
  }

  const state = crypto.randomBytes(18).toString('hex');
  pendingStates.set(state, { provider, callbackUrl, createdAt: Date.now() });

  if (provider === 'gmail') {
    const params = new URLSearchParams({
      client_id: creds.clientId,
      redirect_uri: callbackUrl,
      response_type: 'code',
      scope: [
        'openid',
        'email',
        'profile',
        'https://www.googleapis.com/auth/gmail.modify',
        'https://www.googleapis.com/auth/gmail.send',
        'https://www.googleapis.com/auth/calendar.events',
      ].join(' '),
      access_type: 'offline',
      prompt: 'consent',
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  const params = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: callbackUrl,
    response_type: 'code',
    scope: ['openid', 'email', 'profile', 'offline_access', 'User.Read', 'Mail.ReadWrite', 'Mail.Send', 'Calendars.ReadWrite'].join(' '),
    prompt: 'select_account',
    state,
  });
  return `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${params.toString()}`;
}

export function consumeOAuthState(state: string): { provider: OAuthProvider; callbackUrl: string } | null {
  cleanupStates();
  const entry = pendingStates.get(state);
  if (!entry) return null;
  pendingStates.delete(state);
  return { provider: entry.provider, callbackUrl: entry.callbackUrl };
}

export async function exchangeOAuthCode(
  provider: OAuthProvider,
  code: string,
  callbackUrl: string
): Promise<{
  email: string;
  name: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
}> {
  const creds = getOAuthCredentials(provider);
  if (!creds.clientId || !creds.clientSecret) {
    throw new Error('OAuth credentials are missing.');
  }

  if (provider === 'gmail') {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        redirect_uri: callbackUrl,
        grant_type: 'authorization_code',
      }),
    });
    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error_description?: string;
      error?: string;
    };
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || tokenData.error || 'Google token exchange failed');
    }

    const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const userInfo = (await userRes.json()) as { email: string; name?: string };
    return {
      email: userInfo.email,
      name: userInfo.name || userInfo.email.split('@')[0],
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiresAt: Date.now() + (tokenData.expires_in || 3600) * 1000,
    };
  }

  const tokenRes = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      redirect_uri: callbackUrl,
      grant_type: 'authorization_code',
    }),
  });
  const tokenData = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error_description?: string;
    error?: string;
  };
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(tokenData.error_description || tokenData.error || 'Microsoft token exchange failed');
  }

  const meRes = await fetch('https://graph.microsoft.com/v1.0/me', {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
  });
  const meInfo = (await meRes.json()) as {
    mail?: string;
    userPrincipalName?: string;
    displayName?: string;
  };
  const email = (meInfo.mail || meInfo.userPrincipalName || '').toLowerCase();
  if (!email) {
    throw new Error('Could not read email address from Microsoft account.');
  }
  return {
    email,
    name: meInfo.displayName || email.split('@')[0],
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token,
    expiresAt: Date.now() + (tokenData.expires_in || 3600) * 1000,
  };
}

export async function refreshOAuthAccessToken(
  provider: OAuthProvider,
  refreshToken: string
): Promise<{ accessToken: string; refreshToken?: string; expiresAt: number }> {
  const creds = getOAuthCredentials(provider);
  if (!creds.clientId || !creds.clientSecret) {
    throw new Error('OAuth app credentials are no longer configured.');
  }

  if (provider === 'gmail') {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      error_description?: string;
    };
    if (!res.ok || !data.access_token) {
      throw new Error(data.error_description || 'Failed to refresh Google access token');
    }
    return {
      accessToken: data.access_token,
      expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
    };
  }

  const res = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
      scope: 'openid email profile offline_access User.Read Mail.ReadWrite Mail.Send Calendars.ReadWrite',
    }),
  });
  const data = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error_description?: string;
  };
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || 'Failed to refresh Microsoft access token');
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
  };
}
