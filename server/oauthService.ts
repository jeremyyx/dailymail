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
  updated_at: string;
}

const pendingStates = new Map<string, OAuthStateEntry>();

function cleanupStates() {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [k, v] of pendingStates.entries()) {
    if (v.createdAt < cutoff) pendingStates.delete(k);
  }
}

export function getOAuthCredentials(provider: OAuthProvider): {
  clientId: string;
  clientSecret: string;
  source: 'database' | 'env' | 'none';
} {
  const row = db
    .prepare('SELECT * FROM oauth_apps WHERE provider = ?')
    .get(provider) as unknown as StoredOAuthAppRow | undefined;

  if (row && row.client_id) {
    const secretObj = decryptSecret<{ clientSecret?: string }>(row.encrypted_client_secret);
    if (secretObj?.clientSecret) {
      return {
        clientId: row.client_id.trim(),
        clientSecret: secretObj.clientSecret.trim(),
        source: 'database',
      };
    }
  }

  if (provider === 'gmail' && config.oauth.googleClientId && config.oauth.googleClientSecret) {
    return {
      clientId: config.oauth.googleClientId.trim(),
      clientSecret: config.oauth.googleClientSecret.trim(),
      source: 'env',
    };
  }

  if (provider === 'outlook' && config.oauth.microsoftClientId && config.oauth.microsoftClientSecret) {
    return {
      clientId: config.oauth.microsoftClientId.trim(),
      clientSecret: config.oauth.microsoftClientSecret.trim(),
      source: 'env',
    };
  }

  return { clientId: '', clientSecret: '', source: 'none' };
}

export function saveOAuthCredentials(provider: OAuthProvider, clientId: string, clientSecret: string): void {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO oauth_apps (provider, client_id, encrypted_client_secret, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(provider) DO UPDATE SET
      client_id = excluded.client_id,
      encrypted_client_secret = excluded.encrypted_client_secret,
      updated_at = excluded.updated_at
  `).run(provider, clientId.trim(), encryptSecret({ clientSecret: clientSecret.trim() }), now);
}

export function clearOAuthCredentials(provider: OAuthProvider): void {
  db.prepare('DELETE FROM oauth_apps WHERE provider = ?').run(provider);
}

export function getOAuthCapabilities(baseOrigin?: string) {
  const origin = (baseOrigin || `http://127.0.0.1:${config.port}`).replace(/\/+$/, '');
  const gmail = getOAuthCredentials('gmail');
  const outlook = getOAuthCredentials('outlook');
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
        redirectUri: `${origin}/api/oauth/gmail/callback`,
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
        redirectUri: `${origin}/api/oauth/outlook/callback`,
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
