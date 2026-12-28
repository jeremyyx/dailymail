import type {
  AgentStepEvent,
  AiModelInfo,
  AiProviderConfig,
  AiRule,
  AskInboxResponse,
  AttachmentDiffReport,
  BatchEmailActionType,
  BatchUndoToken,
  BriefingData,
  CalendarEventItem,
  CalendarInvite,
  CalendarSource,
  CommitmentItem,
  CommitmentRadarData,
  ContactItem,
  ContractRedFlagReport,
  ExpenseItem,
  FreeSlot,
  MailAccount,
  MailAttachment,
  MailMessage,
  MailThread,
  MemoryItem,
  NotificationChannel,
  NotificationLogItem,
  NotificationProvider,
  OAuthCapabilities,
  OrganizeStatus,
  PersonProfileData,
  PersonalProfile,
  ProviderPreset,
  ReplySnippet,
  ScheduledSend,
  SenderPreference,
  SuggestedEvent,
  ThreadCounts,
  ThreadLabel,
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
    throw new Error(
      (data as { error?: string; message?: string }).error ||
        (data as { message?: string }).message ||
        `Request failed (${res.status})`
    );
  }
  return data as T;
}

export const api = {
  getProviders: () => request<{ providers: ProviderPreset[]; oauth: OAuthCapabilities }>('/api/providers'),

  detectProvider: (email: string) =>
    request<{ provider: ProviderPreset }>(`/api/providers/detect?email=${encodeURIComponent(email)}`),

  getOAuthConfig: () => request<OAuthCapabilities>('/api/oauth/config'),

  saveOAuthConfig: (payload: {
    provider: 'gmail' | 'outlook';
    clientId: string;
    clientSecret: string;
    redirectOrigin?: string;
  }) =>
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

  updateAccount: (
    id: string,
    patch: Partial<Pick<MailAccount, 'name' | 'syncDays' | 'syncLimit' | 'twoWaySync' | 'signature' | 'signatureEnabled'>>
  ) =>
    request<{ account: MailAccount }>(`/api/accounts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteAccount: (id: string) => request<{ ok: boolean }>(`/api/accounts/${id}`, { method: 'DELETE' }),

  syncAccount: (id: string) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 185000);
    return request<{ ok: boolean; syncedCount?: number }>(`/api/accounts/${id}/sync`, {
      method: 'POST',
      signal: controller.signal,
    }).finally(() => clearTimeout(timeout));
  },

  startOAuth: (provider: 'gmail' | 'outlook') => request<{ url: string }>(`/api/oauth/${provider}/start`),

  getOutlookCloudAuthUrl: (surface: 'mail' | 'calendar') =>
    request<{ url: string }>(`/api/connectors/outlook/${surface}/auth-url?prompt=select_account`),

  getOutlookCloudStatus: (surface: 'mail' | 'calendar', opts?: { finalize?: boolean; sync?: boolean }) => {
    const qs = new URLSearchParams();
    if (opts?.finalize === false) qs.set('finalize', '0');
    if (opts?.sync === false) qs.set('sync', '0');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      configured: boolean;
      connected: boolean;
      emailAddress: string | null;
      status?: string | null;
      calendarConnected?: boolean;
      account?: MailAccount;
      source?: CalendarSource;
      syncedCount?: number;
      syncError?: string | null;
    }>(`/api/connectors/outlook/${surface}/status${suffix}`);
  },

  disconnectOutlookCloud: (surface: 'mail' | 'calendar') =>
    request<{ ok: boolean }>(`/api/connectors/outlook/${surface}/connection`, { method: 'DELETE' }),

  organizeAccount: (id: string, forceAll = false) =>
    request<{ status: OrganizeStatus }>(`/api/accounts/${id}/organize`, {
      method: 'POST',
      body: JSON.stringify({ forceAll }),
    }),

  getOrganizeStatus: (id: string) => request<{ status: OrganizeStatus }>(`/api/accounts/${id}/organize/status`),

  getThreads: (
    accountId: string,
    view: string,
    q = '',
    filters?: { hasAttachment?: boolean; unreadOnly?: boolean; labelId?: string | null }
  ) => {
    const params = new URLSearchParams({ accountId, view, q });
    if (filters?.hasAttachment) params.set('hasAttachment', '1');
    if (filters?.unreadOnly) params.set('unreadOnly', '1');
    if (filters?.labelId) params.set('labelId', filters.labelId);
    return request<{ threads: MailThread[]; counts: ThreadCounts }>(`/api/threads?${params.toString()}`);
  },

  getThread: (id: string) => request<{ thread: MailThread; messages: MailMessage[] }>(`/api/threads/${id}`),

  updateThread: (id: string, patch: Record<string, unknown>) =>
    request<{ thread: MailThread }>(`/api/threads/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  snoozeThread: (id: string, snoozedUntil: string | null) =>
    request<{ thread: MailThread }>(`/api/threads/${id}/snooze`, {
      method: 'POST',
      body: JSON.stringify({ snoozedUntil }),
    }),

  unsubscribeThread: (id: string, muteSender = true) =>
    request<{ ok: boolean; url: string | null; oneClickAttempted: boolean; thread: MailThread }>(
      `/api/threads/${id}/unsubscribe`,
      {
        method: 'POST',
        body: JSON.stringify({ muteSender }),
      }
    ),

  rsvpThread: (id: string, messageId: string, status: 'accepted' | 'tentative' | 'declined') =>
    request<{ ok: boolean; invite: CalendarInvite; thread: MailThread; messages: MailMessage[] }>(
      `/api/threads/${id}/rsvp`,
      {
        method: 'POST',
        body: JSON.stringify({ messageId, status }),
      }
    ),

  bulkArchive: (accountId: string, threadIds: string[]) =>
    request<{ archived: number }>('/api/threads/bulk-archive', {
      method: 'POST',
      body: JSON.stringify({ accountId, threadIds }),
    }),

  bulkAction: (payload: {
    threadIds: string[];
    action:
      | 'archive'
      | 'unarchive'
      | 'trash'
      | 'restore'
      | 'deletePermanent'
      | 'spam'
      | 'notSpam'
      | 'markRead'
      | 'markUnread'
      | 'star'
      | 'unstar'
      | 'moveCategory'
      | 'snooze';
    category?: string;
    snoozedUntil?: string;
  }) =>
    request<{ ok: boolean; affected: number }>('/api/threads/bulk-action', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  uploadAttachment: (payload: {
    accountId: string;
    filename: string;
    contentType: string;
    contentBase64: string;
  }) =>
    request<{ attachment: MailAttachment }>('/api/attachments/upload', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  analyzeAttachment: (id: string, force = false) =>
    request<{ ok: boolean; summary: string; attachment: MailAttachment }>(`/api/attachments/${id}/analyze`, {
      method: 'POST',
      body: JSON.stringify({ force }),
    }),

  redFlagAttachment: (id: string, force = false) =>
    request<{ ok: boolean; report: ContractRedFlagReport; attachment: MailAttachment }>(
      `/api/attachments/${id}/red-flags`,
      {
        method: 'POST',
        body: JSON.stringify({ force }),
      }
    ),

  diffAttachments: (baseAttachmentId: string, compareAttachmentId: string) =>
    request<{ ok: boolean; diff: AttachmentDiffReport }>('/api/attachments/diff', {
      method: 'POST',
      body: JSON.stringify({ baseAttachmentId, compareAttachmentId }),
    }),

  triageThread: (id: string) => request<{ thread: MailThread }>(`/api/threads/${id}/triage`, { method: 'POST' }),

  generateDraft: (
    id: string,
    options: {
      intent?: string;
      shorthand?: string;
      tone?: 'shorter' | 'warmer' | 'more_formal' | 'direct';
      existingDraft?: string;
    } = {}
  ) =>
    request<{ draft: string; usedMemories?: MemoryItem[]; thread: MailThread }>(`/api/threads/${id}/draft`, {
      method: 'POST',
      body: JSON.stringify(options),
    }),

  sendMessage: (payload: {
    accountId: string;
    to: Array<{ name?: string; email: string }>;
    cc?: Array<{ name?: string; email: string }>;
    bcc?: Array<{ name?: string; email: string }>;
    subject: string;
    bodyText: string;
    bodyHtml?: string | null;
    threadId?: string | null;
    inReplyTo?: string | null;
    attachmentIds?: string[];
    remindIfNoReplyDays?: number | null;
  }) =>
    request<{ ok: boolean; thread: MailThread; messages: MailMessage[] }>('/api/messages/send', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  queueSend: (payload: {
    accountId: string;
    to: Array<{ name?: string; email: string }>;
    cc?: Array<{ name?: string; email: string }>;
    bcc?: Array<{ name?: string; email: string }>;
    subject: string;
    bodyText: string;
    bodyHtml?: string | null;
    threadId?: string | null;
    inReplyTo?: string | null;
    attachmentIds?: string[];
    sendAt?: string;
    undoSeconds?: number;
    remindIfNoReplyDays?: number | null;
  }) =>
    request<{ ok: boolean; scheduled: ScheduledSend }>('/api/messages/queue-send', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getScheduled: (accountId: string) =>
    request<{ scheduled: ScheduledSend[] }>(`/api/scheduled?accountId=${encodeURIComponent(accountId)}`),

  cancelScheduled: (id: string) =>
    request<{ ok: boolean; cancelled: ScheduledSend }>(`/api/scheduled/${id}/cancel`, { method: 'POST' }),

  composeWithAi: (payload: { accountId: string; to: string; subject: string; instruction: string }) =>
    request<{ subject: string; body: string; usedMemories?: MemoryItem[] }>('/api/ai/compose', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Lightweight Personal Email Memory
  getMemories: (opts?: { category?: 'contact' | 'preference' | 'fact'; q?: string }) => {
    const qs = new URLSearchParams();
    if (opts?.category) qs.set('category', opts.category);
    if (opts?.q) qs.set('q', opts.q);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ memories: MemoryItem[] }>(`/api/memories${suffix}`);
  },

  createMemory: (payload: { category: 'contact' | 'preference' | 'fact'; scopeKey?: string; content: string }) =>
    request<{ memory: MemoryItem }>('/api/memories', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateMemory: (
    id: string,
    payload: { category?: 'contact' | 'preference' | 'fact'; scopeKey?: string; content?: string }
  ) =>
    request<{ memory: MemoryItem }>(`/api/memories/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteMemory: (id: string) =>
    request<{ ok: boolean }>(`/api/memories/${id}`, {
      method: 'DELETE',
    }),

  getPersonProfile: (email: string, name?: string) => {
    const qs = new URLSearchParams({ email });
    if (name) qs.set('name', name);
    return request<{ person: PersonProfileData }>(`/api/people/profile?${qs.toString()}`);
  },

  getBriefing: (accountId: string, refresh = false) =>
    request<{ briefing: BriefingData }>(
      `/api/briefing?accountId=${encodeURIComponent(accountId)}&refresh=${refresh ? '1' : '0'}`
    ),

  askInbox: (accountId: string, question: string) =>
    request<AskInboxResponse>('/api/ai/ask', {
      method: 'POST',
      body: JSON.stringify({ accountId, question }),
    }),

  runAgentStream: async (params: {
    accountId: string;
    question: string;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    maxSteps?: number;
    signal?: AbortSignal;
    onStep?: (ev: AgentStepEvent) => void;
  }): Promise<AskInboxResponse> => {
    const res = await fetch('/api/agent/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: params.accountId,
        question: params.question,
        history: params.history,
        maxSteps: params.maxSteps,
      }),
      signal: params.signal,
    });
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      throw new Error(text || `Agent HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalResult: AskInboxResponse | null = null;
    let streamError: string | null = null;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let sepIdx: number;
      while ((sepIdx = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, sepIdx);
        buffer = buffer.slice(sepIdx + 2);

        let eventName = 'message';
        const dataLines: string[] = [];
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        const dataStr = dataLines.join('\n');
        if (!dataStr) continue;
        try {
          const payload = JSON.parse(dataStr);
          if (eventName === 'step') {
            params.onStep?.(payload as AgentStepEvent);
          } else if (eventName === 'result') {
            finalResult = payload as AskInboxResponse;
          } else if (eventName === 'error') {
            streamError = String(payload?.error || 'Agent execution failed');
          }
        } catch {
          // ignore malformed chunk
        }
      }
    }

    if (streamError) throw new Error(streamError);
    if (!finalResult) throw new Error('Agent stream ended without a response');
    return finalResult;
  },

  executeAgentBatch: (payload: {
    action: BatchEmailActionType;
    threadIds: string[];
    labelName?: string | null;
    snoozeHours?: number | null;
    muteSenders?: boolean;
  }) =>
    request<{
      ok: boolean;
      count: number;
      action: BatchEmailActionType;
      mutedCount: number;
      undo: BatchUndoToken;
    }>('/api/agent/execute-batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  undoAgentBatch: (undo: BatchUndoToken) =>
    request<{ ok: boolean; restored: number }>('/api/agent/undo-batch', {
      method: 'POST',
      body: JSON.stringify({ undo }),
    }),

  getContacts: (accountId: string, q = '') =>
    request<{ contacts: ContactItem[] }>(
      `/api/contacts?accountId=${encodeURIComponent(accountId)}&q=${encodeURIComponent(q)}`
    ),

  getSenderPreferences: () => request<{ preferences: SenderPreference[] }>('/api/sender-preferences'),

  saveSenderPreference: (payload: {
    emailOrDomain: string;
    matchType?: 'email' | 'domain';
    forcedCategory?: 'priority' | 'fyi' | 'digest' | 'spam' | null;
    isVip?: boolean;
    isMuted?: boolean;
    applyExisting?: boolean;
  }) =>
    request<{ preference: SenderPreference }>('/api/sender-preferences', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteSenderPreference: (id: string) =>
    request<{ ok: boolean }>(`/api/sender-preferences/${id}`, { method: 'DELETE' }),

  getSnippets: () => request<{ snippets: ReplySnippet[] }>('/api/snippets'),

  saveSnippet: (payload: { shortcut: string; title: string; content: string }) =>
    request<{ snippet: ReplySnippet }>('/api/snippets', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteSnippet: (id: string) => request<{ ok: boolean }>(`/api/snippets/${id}`, { method: 'DELETE' }),

  getRules: () => request<{ rules: AiRule[] }>('/api/rules'),

  createRule: (payload: {
    name: string;
    instruction: string;
    actionType: string;
    targetCategory?: string | null;
    notifyChannelId?: string | null;
    targetLabelId?: string | null;
  }) =>
    request<{ rule: AiRule }>('/api/rules', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateRule: (id: string, patch: Partial<AiRule>) =>
    request<{ rule: AiRule }>(`/api/rules/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteRule: (id: string) => request<{ ok: boolean }>(`/api/rules/${id}`, { method: 'DELETE' }),

  getProfile: () => request<{ profile: PersonalProfile }>('/api/profile'),

  updateProfile: (patch: Partial<PersonalProfile>) =>
    request<{ profile: PersonalProfile }>('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  getAiConfig: () => request<{ config: AiProviderConfig }>('/api/ai/config'),

  getAiModels: () =>
    request<{
      provider: 'tiiny';
      base_url: string;
      model: string;
      models: AiModelInfo[];
      error?: string;
      route: { provider: 'tiiny'; base_url: string; model: string };
    }>('/api/ai/models'),

  testAiConfig: (payload: { baseUrl?: string; apiKey?: string; model?: string }) =>
    request<{
      ok: boolean;
      models: string[];
      modelDetails: AiModelInfo[];
      activeModel: string;
      message: string;
    }>('/api/ai/config/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  testAiChat: (payload: { message: string; history?: Array<{ role: 'user' | 'assistant'; content: string }> }) =>
    request<{ reply: string; text: string; model: string; provider: 'tiiny'; base_url: string }>('/api/ai/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  saveAiConfig: (payload: { baseUrl: string; apiKey?: string; model?: string }) =>
    request<{ ok: boolean; config: AiProviderConfig }>('/api/ai/config', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  resetAiConfig: () => request<{ ok: boolean; config: AiProviderConfig }>('/api/ai/config', { method: 'DELETE' }),

  // Labels
  getLabels: (accountId = 'all') =>
    request<{ labels: ThreadLabel[] }>(`/api/labels?accountId=${encodeURIComponent(accountId)}`),

  createLabel: (payload: { name: string; color?: string }) =>
    request<{ label: ThreadLabel }>('/api/labels', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteLabel: (id: string) => request<{ ok: boolean }>(`/api/labels/${id}`, { method: 'DELETE' }),

  toggleThreadLabel: (threadId: string, labelId: string, attach: boolean) =>
    request<{ thread: MailThread }>(`/api/threads/${threadId}/labels`, {
      method: 'POST',
      body: JSON.stringify({ labelId, attach }),
    }),

  // Calendar & Real Availability
  getCalendarSources: () => request<{ sources: CalendarSource[] }>('/api/calendar/sources'),

  addCalendarSource: (payload: {
    name: string;
    provider: 'google' | 'outlook' | 'ics';
    accountId?: string;
    icsUrl?: string;
  }) =>
    request<{ source: CalendarSource; syncedCount: number; syncError: string | null }>('/api/calendar/sources', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteCalendarSource: (id: string) =>
    request<{ ok: boolean }>(`/api/calendar/sources/${id}`, { method: 'DELETE' }),

  syncCalendars: (sourceId?: string) =>
    request<{ ok: boolean; syncedCount: number; errors: string[]; sources: CalendarSource[] }>('/api/calendar/sync', {
      method: 'POST',
      body: JSON.stringify({ sourceId }),
    }),

  getCalendarAvailability: (days = 5, duration = 30) =>
    request<{ busyEvents: CalendarEventItem[]; freeSlots: FreeSlot[]; summaryText: string }>(
      `/api/calendar/availability?days=${days}&duration=${duration}`
    ),

  addCalendarEvent: (payload: {
    summary: string;
    startIso: string;
    endIso: string;
    location?: string;
    meetingUrl?: string;
  }) =>
    request<{ event: CalendarEventItem }>('/api/calendar/events', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createMeetingInvite: (payload: {
    accountId: string;
    summary: string;
    startIso: string;
    endIso: string;
    location?: string;
    description?: string;
    attendees: Array<{ name?: string; email: string }>;
  }) =>
    request<{ attachment: MailAttachment; event: CalendarEventItem }>('/api/calendar/create-invite', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createInstantEvent: (payload: {
    threadId?: string | null;
    accountId: string;
    title: string;
    startIso: string;
    endIso: string;
    location?: string | null;
    description?: string | null;
    attendees?: Array<{ name?: string; email: string }>;
  }) =>
    request<{
      ok: boolean;
      provider: 'google' | 'outlook' | 'local';
      eventId: string | null;
      fallbackReason: string | null;
      attachment: MailAttachment | null;
      suggestedEvent: SuggestedEvent | null;
      freeSlots: FreeSlot[];
    }>('/api/calendar/instant-event', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  dismissSuggestedEvent: (threadId: string) =>
    request<{ ok: boolean }>(`/api/threads/${threadId}/dismiss-suggested-event`, { method: 'POST' }),

  // Expenses / Invoices
  getExpenses: (accountId = 'all', month?: string) => {
    const params = new URLSearchParams({ accountId });
    if (month) params.set('month', month);
    return request<{ expenses: ExpenseItem[] }>(`/api/expenses?${params.toString()}`);
  },

  scanExpenses: (accountId = 'all', useAi = false) =>
    request<{ scanned: number; detected: number; aiAnalyzed?: number; expenses: ExpenseItem[] }>('/api/expenses/scan', {
      method: 'POST',
      body: JSON.stringify({ accountId, useAi }),
    }),

  prepareFinancePack: (payload: { accountId: string; expenseIds?: string[]; month?: string }) =>
    request<{
      zipAttachment: MailAttachment;
      filesIncluded: string[];
      totalsSummary: string;
      suggestedSubject: string;
      suggestedBody: string;
      expenseIds: string[];
    }>('/api/expenses/prepare-finance-pack', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  markExpensesSubmitted: (expenseIds: string[]) =>
    request<{ ok: boolean; count: number }>('/api/expenses/mark-submitted', {
      method: 'POST',
      body: JSON.stringify({ expenseIds }),
    }),

  updateExpense: (id: string, patch: Partial<ExpenseItem>) =>
    request<{ expense: ExpenseItem }>(`/api/expenses/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteExpense: (id: string) => request<{ ok: boolean }>(`/api/expenses/${id}`, { method: 'DELETE' }),

  // Commitment & Follow-up Radar
  getCommitments: (accountId = 'all', threadId?: string) => {
    const params = new URLSearchParams({ accountId });
    if (threadId) params.set('threadId', threadId);
    return request<CommitmentRadarData>(`/api/commitments?${params.toString()}`);
  },

  updateCommitment: (id: string, patch: { status?: 'open' | 'done' | 'dismissed'; snoozedUntil?: string | null }) =>
    request<{ commitment: CommitmentItem }>(`/api/commitments/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  nudgeCommitment: (id: string, style: 'gentle' | 'direct' = 'gentle') =>
    request<{ threadId: string; draft: string }>(`/api/commitments/${id}/nudge`, {
      method: 'POST',
      body: JSON.stringify({ style }),
    }),

  scanCommitments: (accountId = 'all', rescan = false) =>
    request<{ ok: boolean; scanned: number; found: number }>('/api/commitments/scan', {
      method: 'POST',
      body: JSON.stringify({ accountId, rescan }),
    }),

  // Autopilot IM Notification Channels (Slack, Teams, Telegram, Feishu)
  getNotificationChannels: () =>
    request<{ channels: NotificationChannel[]; logs: NotificationLogItem[] }>('/api/notifications/channels'),

  createNotificationChannel: (payload: {
    name?: string;
    provider: NotificationProvider;
    enabled?: boolean;
    webhookUrl?: string;
    signingSecret?: string;
    botToken?: string;
    chatId?: string;
    allowCommands?: boolean;
    scheduleMorningEnabled?: boolean;
    scheduleMorningTime?: string;
    scheduleEveningEnabled?: boolean;
    scheduleEveningTime?: string;
    scheduleWeekdaysOnly?: boolean;
    scheduleMonthlyExpenseEnabled?: boolean;
    alertVipUrgent?: boolean;
    alert2faCodes?: boolean;
    alertRedFlags?: boolean;
    includeCommitments?: boolean;
    includeCalendar?: boolean;
    includeExpenses?: boolean;
    appUrl?: string | null;
  }) =>
    request<{ channel: NotificationChannel }>('/api/notifications/channels', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateNotificationChannel: (
    id: string,
    patch: Partial<{
      name: string;
      provider: NotificationProvider;
      enabled: boolean;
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
      appUrl: string | null;
    }>
  ) =>
    request<{ channel: NotificationChannel }>(`/api/notifications/channels/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteNotificationChannel: (id: string) =>
    request<{ ok: boolean }>(`/api/notifications/channels/${id}`, { method: 'DELETE' }),

  testNotificationChannel: (id: string) =>
    request<{ ok: boolean; channels?: NotificationChannel[]; logs?: NotificationLogItem[]; error?: string }>(
      `/api/notifications/channels/${id}/test`,
      { method: 'POST' }
    ),

  sendBriefNow: (id: string, kind: 'morning' | 'evening' = 'morning') =>
    request<{ ok: boolean; channels?: NotificationChannel[]; logs?: NotificationLogItem[]; error?: string }>(
      `/api/notifications/channels/${id}/send-brief`,
      { method: 'POST', body: JSON.stringify({ kind }) }
    ),

  detectTelegramChat: (botToken: string) =>
    request<{ botUsername?: string; chats: Array<{ chatId: string; title: string; type: string }> }>(
      '/api/notifications/telegram/detect-chat',
      { method: 'POST', body: JSON.stringify({ botToken }) }
    ),
};
