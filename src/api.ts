import type {
  AiProviderConfig,
  AiRule,
  AskInboxResponse,
  BriefingData,
  MailAccount,
  MailMessage,
  MailThread,
  OAuthCapabilities,
  OrganizeStatus,
  PersonalProfile,
  ProviderPreset,
  ThreadCounts,
} from './types';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string; message?: string }).error || (data as { message?: string }).message || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getProviders: () => request<{ providers: ProviderPreset[]; oauth: OAuthCapabilities }>('/api/providers'),

  detectProvider: (email: string) =>
    request<{ provider: ProviderPreset }>(`/api/providers/detect?email=${encodeURIComponent(email)}`),

  getOAuthConfig: () => request<OAuthCapabilities>('/api/oauth/config'),

  saveOAuthConfig: (payload: { provider: 'gmail' | 'outlook'; clientId: string; clientSecret: string }) =>
    request<{ ok: boolean; oauth: OAuthCapabilities }>('/api/oauth/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  clearOAuthConfig: (provider: 'gmail' | 'outlook') =>
    request<{ ok: boolean; oauth: OAuthCapabilities }>(`/api/oauth/config/${provider}`, {
      method: 'DELETE',
    }),

  getAccounts: () => request<{ accounts: MailAccount[] }>('/api/accounts'),

  testConnection: (payload: {
    email: string;
    username?: string;
    password: string;
    imapHost: string;
    imapPort: number;
    imapSecure: boolean;
    smtpHost: string;
    smtpPort: number;
    smtpSecure: boolean;
  }) =>
    request<{ ok: boolean; imapOk: boolean; smtpOk: boolean; message: string }>('/api/accounts/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  connectAccount: (payload: {
    name?: string;
    email: string;
    provider?: string;
    username?: string;
    password: string;
    imapHost: string;
    imapPort: number;
    imapSecure: boolean;
    smtpHost: string;
    smtpPort: number;
    smtpSecure: boolean;
    syncDays?: number;
    syncLimit?: number;
    twoWaySync?: boolean;
  }) =>
    request<{ account: MailAccount }>('/api/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateAccount: (id: string, patch: Partial<Pick<MailAccount, 'name' | 'syncDays' | 'syncLimit' | 'twoWaySync'>>) =>
    request<{ account: MailAccount }>(`/api/accounts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteAccount: (id: string) =>
    request<{ ok: boolean }>(`/api/accounts/${id}`, { method: 'DELETE' }),

  syncAccount: (id: string) =>
    request<{ ok: boolean; syncedCount?: number }>(`/api/accounts/${id}/sync`, { method: 'POST' }),

  startOAuth: (provider: 'gmail' | 'outlook') =>
    request<{ url: string }>(`/api/oauth/${provider}/start`),

  organizeAccount: (id: string, forceAll = false) =>
    request<{ status: OrganizeStatus }>(`/api/accounts/${id}/organize`, {
      method: 'POST',
      body: JSON.stringify({ forceAll }),
    }),

  getOrganizeStatus: (id: string) =>
    request<{ status: OrganizeStatus }>(`/api/accounts/${id}/organize/status`),

  getThreads: (accountId: string, view: string, q = '') =>
    request<{ threads: MailThread[]; counts: ThreadCounts }>(
      `/api/threads?accountId=${encodeURIComponent(accountId)}&view=${encodeURIComponent(view)}&q=${encodeURIComponent(q)}`
    ),

  getThread: (id: string) =>
    request<{ thread: MailThread; messages: MailMessage[] }>(`/api/threads/${id}`),

  updateThread: (id: string, patch: Record<string, unknown>) =>
    request<{ thread: MailThread }>(`/api/threads/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  bulkArchive: (accountId: string, threadIds: string[]) =>
    request<{ archived: number }>('/api/threads/bulk-archive', {
      method: 'POST',
      body: JSON.stringify({ accountId, threadIds }),
    }),

  triageThread: (id: string) =>
    request<{ thread: MailThread }>(`/api/threads/${id}/triage`, { method: 'POST' }),

  generateDraft: (
    id: string,
    options: {
      intent?: string;
      shorthand?: string;
      tone?: 'shorter' | 'warmer' | 'more_formal' | 'direct';
      existingDraft?: string;
    } = {}
  ) =>
    request<{ draft: string; thread: MailThread }>(`/api/threads/${id}/draft`, {
      method: 'POST',
      body: JSON.stringify(options),
    }),

  sendMessage: (payload: {
    accountId: string;
    to: Array<{ name?: string; email: string }>;
    cc?: Array<{ name?: string; email: string }>;
    subject: string;
    bodyText: string;
    threadId?: string;
    inReplyTo?: string;
  }) =>
    request<{ ok: boolean; thread: MailThread; messages: MailMessage[] }>('/api/messages/send', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  composeWithAi: (payload: { accountId: string; to: string; subject: string; instruction: string }) =>
    request<{ subject: string; body: string }>('/api/ai/compose', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getBriefing: (accountId: string, refresh = false) =>
    request<{ briefing: BriefingData }>(
      `/api/briefing?accountId=${encodeURIComponent(accountId)}&refresh=${refresh ? '1' : '0'}`
    ),

  askInbox: (accountId: string, question: string) =>
    request<AskInboxResponse>('/api/ai/ask', {
      method: 'POST',
      body: JSON.stringify({ accountId, question }),
    }),

  getRules: () => request<{ rules: AiRule[] }>('/api/rules'),

  createRule: (payload: { name: string; instruction: string; actionType: string; targetCategory?: string | null }) =>
    request<{ rule: AiRule }>('/api/rules', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateRule: (id: string, patch: Partial<AiRule>) =>
    request<{ rule: AiRule }>(`/api/rules/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteRule: (id: string) =>
    request<{ ok: boolean }>(`/api/rules/${id}`, { method: 'DELETE' }),

  getProfile: () => request<{ profile: PersonalProfile }>('/api/profile'),

  updateProfile: (patch: Partial<PersonalProfile>) =>
    request<{ profile: PersonalProfile }>('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  getAiConfig: () => request<{ config: AiProviderConfig }>('/api/ai/config'),

  testAiConfig: (payload: { baseUrl?: string; apiKey?: string; model?: string }) =>
    request<{ ok: boolean; models: string[]; activeModel: string; message: string }>('/api/ai/config/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  saveAiConfig: (payload: { baseUrl: string; apiKey?: string; model?: string }) =>
    request<{ ok: boolean; config: AiProviderConfig }>('/api/ai/config', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  resetAiConfig: () =>
    request<{ ok: boolean; config: AiProviderConfig }>('/api/ai/config', {
      method: 'DELETE',
    }),
};
