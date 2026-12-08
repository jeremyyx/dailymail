import { getOAuthCapabilities } from './oauthService.ts';

export type ProviderId =
  | 'gmail'
  | 'outlook'
  | 'icloud'
  | 'fastmail'
  | 'yahoo'
  | 'zoho'
  | 'qq'
  | '163'
  | 'custom';

export interface ProviderPreset {
  id: ProviderId;
  name: string;
  domains: string[];
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  supportsOAuth: boolean;
  oauthConfigured: boolean;
  requiresAppPassword: boolean;
  appPasswordUrl?: string;
  setupSteps: string[];
  note: string;
}

export function getProviderPresets(baseOrigin?: string): ProviderPreset[] {
  const oauth = getOAuthCapabilities(baseOrigin);
  return [
    {
      id: 'gmail',
      name: 'Gmail',
      domains: ['gmail.com', 'googlemail.com'],
      imapHost: 'imap.gmail.com',
      imapPort: 993,
      imapSecure: true,
      smtpHost: 'smtp.gmail.com',
      smtpPort: 465,
      smtpSecure: true,
      supportsOAuth: true,
      oauthConfigured: oauth.gmail,
      requiresAppPassword: true,
      appPasswordUrl: 'https://myaccount.google.com/apppasswords',
      setupSteps: [
        'Recommended: Enable 1-click Google OAuth once in Tiiny Mail, then sign in with one click.',
        'Or connect immediately with a Google App Password (requires 2-Step Verification).',
        'IMAP & SMTP settings are pre-configured automatically.',
      ],
      note: 'Supports 1-click Google OAuth (Gmail API over HTTPS) or instant App Password via IMAP/SMTP.',
    },
    {
      id: 'outlook',
      name: 'Outlook / Hotmail',
      domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'],
      imapHost: 'outlook.office365.com',
      imapPort: 993,
      imapSecure: true,
      smtpHost: 'smtp-mail.outlook.com',
      smtpPort: 587,
      smtpSecure: false,
      supportsOAuth: true,
      oauthConfigured: oauth.outlook,
      requiresAppPassword: false,
      appPasswordUrl: 'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
      setupSteps: [
        'Microsoft personal (@outlook.com / @hotmail.com) and M365 accounts connect cleanly with 1-click Microsoft OAuth.',
        'Click "Configure 1-click Outlook OAuth" once (takes 2 minutes in Microsoft Entra, no review wait).',
        'Then click "Continue with Microsoft" to sign in and sync over HTTPS.',
      ],
      note: 'Uses native Microsoft Graph OAuth2 over HTTPS — works for personal Outlook.com, Hotmail, Live, and Microsoft 365.',
    },
    {
      id: 'icloud',
      name: 'iCloud Mail',
      domains: ['icloud.com', 'me.com', 'mac.com'],
      imapHost: 'imap.mail.me.com',
      imapPort: 993,
      imapSecure: true,
      smtpHost: 'smtp.mail.me.com',
      smtpPort: 587,
      smtpSecure: false,
      supportsOAuth: false,
      oauthConfigured: false,
      requiresAppPassword: true,
      appPasswordUrl: 'https://account.apple.com/account/manage',
      setupSteps: [
        'Sign in to account.apple.com and go to Sign-In & Security → App-Specific Passwords.',
        'Generate a new password labeled "Tiiny Mail".',
        'Enter your full @icloud.com address and paste the generated password below.',
      ],
      note: 'Apple iCloud Mail connects smoothly over IMAP/SMTP using an App-Specific Password.',
    },
    {
      id: 'fastmail',
      name: 'Fastmail',
      domains: ['fastmail.com', 'fastmail.fm', 'fastmail.net'],
      imapHost: 'imap.fastmail.com',
      imapPort: 993,
      imapSecure: true,
      smtpHost: 'smtp.fastmail.com',
      smtpPort: 465,
      smtpSecure: true,
      supportsOAuth: false,
      oauthConfigured: false,
      requiresAppPassword: true,
      appPasswordUrl: 'https://app.fastmail.com/settings/security/apps',
      setupSteps: [
        'Go to Fastmail Settings → Privacy & Security → Integrations → App passwords.',
        'Create a new app password with IMAP and SMTP access.',
        'Paste the app password below.',
      ],
      note: 'Fastmail has first-class IMAP/SMTP support with fast sync.',
    },
    {
      id: 'yahoo',
      name: 'Yahoo Mail',
      domains: ['yahoo.com', 'ymail.com', 'rocketmail.com'],
      imapHost: 'imap.mail.yahoo.com',
      imapPort: 993,
      imapSecure: true,
      smtpHost: 'smtp.mail.yahoo.com',
      smtpPort: 465,
      smtpSecure: true,
      supportsOAuth: false,
      oauthConfigured: false,
      requiresAppPassword: true,
      appPasswordUrl: 'https://login.yahoo.com/myaccount/security/app-password',
      setupSteps: [
        'Open Yahoo Account Security and click Generate app password.',
        'Enter "Tiiny Mail" and copy the generated password.',
        'Paste it below to connect.',
      ],
      note: 'Yahoo Mail requires a dedicated app password for third-party mail clients.',
    },
    {
      id: 'zoho',
      name: 'Zoho Mail',
      domains: ['zoho.com', 'zohomail.com'],
      imapHost: 'imap.zoho.com',
      imapPort: 993,
      imapSecure: true,
      smtpHost: 'smtp.zoho.com',
      smtpPort: 465,
      smtpSecure: true,
      supportsOAuth: false,
      oauthConfigured: false,
      requiresAppPassword: true,
      appPasswordUrl: 'https://accounts.zoho.com/home#security/security_pwd',
      setupSteps: [
        'Enable IMAP access in Zoho Mail Settings → Mail Accounts → IMAP.',
        'Generate an Application-Specific Password if 2FA is enabled.',
        'Enter your Zoho email and password below.',
      ],
      note: 'Make sure IMAP access is enabled in Zoho Mail settings.',
    },
    {
      id: 'qq',
      name: 'QQ Mail',
      domains: ['qq.com', 'foxmail.com'],
      imapHost: 'imap.qq.com',
      imapPort: 993,
      imapSecure: true,
      smtpHost: 'smtp.qq.com',
      smtpPort: 465,
      smtpSecure: true,
      supportsOAuth: false,
      oauthConfigured: false,
      requiresAppPassword: true,
      appPasswordUrl: 'https://mail.qq.com',
      setupSteps: [
        'Open QQ Mail Settings → Account → POP3/IMAP/SMTP and enable IMAP/SMTP.',
        'Copy the 16-character authorization code.',
        'Paste the authorization code in the password field below.',
      ],
      note: 'Use your QQ Mail IMAP authorization code instead of your QQ login password.',
    },
    {
      id: '163',
      name: '163 / 126 Mail',
      domains: ['163.com', '126.com'],
      imapHost: 'imap.163.com',
      imapPort: 993,
      imapSecure: true,
      smtpHost: 'smtp.163.com',
      smtpPort: 465,
      smtpSecure: true,
      supportsOAuth: false,
      oauthConfigured: false,
      requiresAppPassword: true,
      appPasswordUrl: 'https://mail.163.com',
      setupSteps: [
        'Enable IMAP/SMTP in NetEase Mail Settings.',
        'Generate a client authorization password.',
        'Paste it below.',
      ],
      note: 'Use the NetEase IMAP authorization password.',
    },
    {
      id: 'custom',
      name: 'Custom IMAP / SMTP',
      domains: [],
      imapHost: '',
      imapPort: 993,
      imapSecure: true,
      smtpHost: '',
      smtpPort: 465,
      smtpSecure: true,
      supportsOAuth: false,
      oauthConfigured: false,
      requiresAppPassword: false,
      setupSteps: [
        'Enter your mail provider’s IMAP and SMTP server hosts and ports.',
        'Use Test Connection to verify both receiving and sending before saving.',
      ],
      note: 'Works with any standard IMAP/SMTP mail server, Proton Mail Bridge, or self-hosted mailbox.',
    },
  ];
}

export function detectProviderByEmail(email: string): ProviderPreset {
  const presets = getProviderPresets();
  const domain = (email.split('@')[1] || '').trim().toLowerCase();
  const match = presets.find((p) => p.domains.includes(domain));
  if (match) {
    if (domain === '126.com') {
      return { ...match, imapHost: 'imap.126.com', smtpHost: 'smtp.126.com' };
    }
    return match;
  }
  return presets.find((p) => p.id === 'custom')!;
}
