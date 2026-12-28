export type NavSection = 'today' | 'inbox' | 'sent' | 'drafts' | 'snoozed' | 'scheduled' | 'expenses' | 'rules' | 'settings';
export type InboxSplit =
  | 'priority'
  | 'waiting'
  | 'fyi'
  | 'digest'
  | 'all'
  | 'starred'
  | 'sent'
  | 'archived'
  | 'trash'
  | 'spam';

export interface ProviderPreset {
  id: string;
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

export interface OAuthCapabilities {
  gmail: boolean;
  outlook: boolean;
  details: {
    gmail: {
      configured: boolean;
      source: 'database' | 'env' | 'none';
      clientIdPreview: string;
      redirectOrigin?: string;
      redirectUri: string;
      redirectUriWarning?: string;
    };
    outlook: {
      configured: boolean;
      mode?: 'tiiny_cloud' | 'custom_oauth' | 'none';
      cloudConfigured?: boolean;
      cloudBaseUrl?: string;
      source: 'tiiny_cloud' | 'database' | 'env' | 'none';
      clientIdPreview: string;
      redirectOrigin?: string;
      redirectUri: string;
    };
  };
}

export interface MailAccount {
  id: string;
  name: string;
  email: string;
  provider: string;
  authType: string;
  imapHost: string | null;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string | null;
  smtpPort: number;
  smtpSecure: boolean;
  username: string | null;
  syncDays: number;
  syncLimit: number;
  twoWaySync: boolean;
  signature?: string;
  signatureEnabled?: boolean;
  lastSyncedAt: string | null;
  syncStatus: string;
  syncError: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface ActionItem {
  id: string;
  text: string;
  dueDate?: string;
  done: boolean;
}

export interface ExtractedDate {
  label: string;
  date: string;
  type?: string;
}

export interface MatchedRule {
  ruleId: string;
  ruleName: string;
  action: string;
}

export interface ContractRedFlagReport {
  attachmentId: string;
  filename: string;
  documentType: string;
  overallRisk: 'high' | 'medium' | 'low';
  parseMethod: string;
  executiveSummary: string;
  keyTerms: Array<{ label: string; value: string }>;
  redFlags: Array<{
    severity: 'high' | 'medium' | 'low';
    clause: string;
    excerpt: string;
    risk: string;
    suggestion: string;
  }>;
  analyzedAt: string;
}

export interface AttachmentDiffReport {
  baseAttachmentId: string;
  baseFilename: string;
  compareAttachmentId: string;
  compareFilename: string;
  overallImpact: 'favorable' | 'neutral' | 'riskier';
  summary: string;
  changes: Array<{
    section: string;
    severity: 'high' | 'medium' | 'low';
    before: string;
    after: string;
    impact: string;
  }>;
}

export interface MailAttachment {
  id: string;
  messageId: string | null;
  threadId: string | null;
  filename: string;
  contentType: string;
  size: number;
  contentId: string | null;
  isInline: boolean;
  aiSummary: string | null;
  redFlags?: ContractRedFlagReport | null;
  downloadUrl: string | null;
}

export interface CalendarInvite {
  uid: string;
  summary: string;
  start: string;
  end?: string;
  location?: string;
  organizerName?: string;
  organizerEmail?: string;
  attendees: Array<{ name?: string; email: string; status?: string }>;
  description?: string;
  meetingUrl?: string;
  method?: string;
  rsvpStatus?: 'accepted' | 'tentative' | 'declined' | 'pending';
}

export interface SuggestedEventSlot {
  startIso: string;
  endIso: string;
  dayLabel: string;
  timeRange: string;
}

export interface SuggestedEvent {
  title: string;
  durationMin: number;
  location?: string | null;
  preferredTimeHint?: string | null;
  attendees: Array<{ name?: string; email: string }>;
  proposedSlots: SuggestedEventSlot[];
  createdEventId?: string | null;
  createdProvider?: 'google' | 'outlook' | 'local' | null;
  createdStartIso?: string | null;
  createdAt?: string | null;
}

export interface MailThread {
  id: string;
  accountId: string;
  subject: string;
  participants: Array<{ name: string; email: string }>;
  snippet: string;
  lastMessageAt: string;
  messageCount: number;
  isUnread: boolean;
  isStarred: boolean;
  isArchived: boolean;
  isTrashed: boolean;
  isSpam: boolean;
  unsubscribed: boolean;
  isSentOnly: boolean;
  snoozedUntil: string | null;
  remindIfNoReplyAt: string | null;
  hasAttachments: boolean;
  hasCalendarInvite: boolean;
  otpCode: string | null;
  isVipSender: boolean;
  labels: Array<{ id: string; name: string; color: string }>;
  aiTriaged: boolean;
  aiCategory: 'priority' | 'waiting' | 'fyi' | 'digest';
  aiUrgency: 'high' | 'normal' | 'low';
  aiNeedsReply: boolean;
  aiSummary: string | null;
  aiBrief: string[];
  aiActionItems: ActionItem[];
  aiDates: ExtractedDate[];
  aiTags: string[];
  aiMatchedRules: MatchedRule[];
  aiDraft: string | null;
  aiIntentChips: string[];
  aiDraftUpdatedAt: string | null;
  aiSuggestedEvent: SuggestedEvent | null;
}

export interface MailMessage {
  id: string;
  threadId: string;
  accountId: string;
  externalUid: number | null;
  messageIdHeader: string | null;
  inReplyTo: string | null;
  fromName: string;
  fromEmail: string;
  to: Array<{ name: string; email: string }>;
  cc: Array<{ name: string; email: string }>;
  bcc: Array<{ name: string; email: string }>;
  subject: string;
  bodyText: string;
  bodyHtml: string | null;
  listUnsubscribe: string | null;
  calendarInvite: CalendarInvite | null;
  sentAt: string;
  isFromMe: boolean;
  attachments: MailAttachment[];
}

export interface ThreadCounts {
  all: number;
  unread: number;
  priority: number;
  waiting: number;
  fyi: number;
  digest: number;
  drafts: number;
  starred: number;
  untriaged: number;
  sent?: number;
  snoozed: number;
  scheduled: number;
  trash: number;
  spam: number;
}

export interface ScheduledSend {
  id: string;
  accountId: string;
  threadId: string | null;
  inReplyTo: string | null;
  to: Array<{ name?: string; email: string }>;
  cc: Array<{ name?: string; email: string }>;
  bcc: Array<{ name?: string; email: string }>;
  subject: string;
  bodyText: string;
  bodyHtml: string | null;
  attachmentIds: string[];
  sendAt: string;
  isUndoWindow: boolean;
  remindIfNoReplyDays: number | null;
  status: string;
  error: string | null;
  createdAt: string;
}

export interface ContactItem {
  name: string;
  email: string;
  count: number;
  lastSeen: string;
}

export interface SenderPreference {
  id: string;
  emailOrDomain: string;
  matchType: 'email' | 'domain';
  forcedCategory: 'priority' | 'fyi' | 'digest' | 'spam' | null;
  isVip: boolean;
  isMuted: boolean;
  updatedAt: string;
}

export interface ReplySnippet {
  id: string;
  shortcut: string;
  title: string;
  content: string;
  createdAt: string;
}

export interface AiRule {
  id: string;
  name: string;
  instruction: string;
  actionType: 'categorize' | 'archive' | 'star' | 'highlight' | 'extract' | 'notify' | 'label';
  targetCategory: string | null;
  notifyChannelId?: string | null;
  notifyChannelName?: string | null;
  notifyProvider?: NotificationProvider | null;
  targetLabelId?: string | null;
  targetLabelName?: string | null;
  targetLabelColor?: string | null;
  targetLabelMissing?: boolean;
  enabled: boolean;
  isPreset: boolean;
  matchedCount: number;
  createdAt: string;
}

export interface PersonalProfile {
  displayName: string;
  roleBio: string;
  writingStyle: 'concise' | 'warm' | 'direct' | 'formal';
  signOff: string;
  customFacts: string;
  learnFromSent: boolean;
  autoDraftEnabled: boolean;
  autoTriageEnabled: boolean;
  summaryLanguage: 'auto' | 'en' | 'zh';
  undoSendSeconds: number;
  autoSyncIntervalSec: number;
  desktopNotificationsEnabled: boolean;
  internalDomains: string[];
  autoAnalyzeAttachments: boolean;
  autoCollectExpenses: boolean;
  autoMemoryEnabled?: boolean;
  theme: 'system' | 'light' | 'dark';
}

export interface MemoryItem {
  id: string;
  category: 'contact' | 'preference' | 'fact';
  scopeKey: string;
  content: string;
  evidenceQuote: string | null;
  sourceThreadId: string | null;
  source: 'auto' | 'explicit';
  createdAt: string;
  updatedAt: string;
}

export interface PersonProfileData {
  email: string;
  name: string;
  domain: string;
  stats: {
    totalThreads: number;
    receivedCount: number;
    sentCount: number;
    firstSeenAt: string | null;
    lastSeenAt: string | null;
  };
  behaviorHint: {
    email: string;
    sentCount: number;
    dominantLanguage: string | null;
    commonGreeting: string | null;
    typicalBrevity: 'brief' | 'detailed' | null;
  } | null;
  preference: SenderPreference | null;
  memories: MemoryItem[];
  commitments: CommitmentItem[];
  attachments: Array<{
    id: string;
    threadId: string;
    threadSubject: string;
    filename: string;
    contentType: string;
    size: number;
    aiSummary: string | null;
    createdAt: string;
    downloadUrl: string;
  }>;
  recentThreads: Array<{
    id: string;
    accountId: string;
    subject: string;
    snippet: string;
    lastMessageAt: string;
    messageCount: number;
    isUnread: boolean;
    isArchived: boolean;
    aiCategory: string;
  }>;
}

export interface ThreadLabel {
  id: string;
  name: string;
  color: string;
  count: number;
  createdAt: string;
}

export interface CalendarSource {
  id: string;
  name: string;
  provider: 'google' | 'outlook' | 'ics' | 'local';
  accountId: string | null;
  icsUrl: string | null;
  isEnabled: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  createdAt: string;
}

export interface CalendarEventItem {
  id: string;
  sourceId: string;
  externalId: string | null;
  summary: string;
  startAt: string;
  endAt: string;
  location: string | null;
  meetingUrl: string | null;
  isAllDay: boolean;
  status: string;
}

export interface FreeSlot {
  startIso: string;
  endIso: string;
  dayLabel: string;
  timeRange: string;
  durationMin: number;
}

export interface ExpenseItem {
  id: string;
  accountId: string;
  threadId: string;
  messageId: string;
  merchant: string;
  category: string;
  amount: number;
  netAmount?: number;
  taxAmount?: number;
  taxRate?: string | null;
  currency: string;
  expenseDate: string;
  invoiceNumber: string | null;
  attachmentId: string | null;
  filename: string | null;
  downloadUrl: string | null;
  subject: string;
  notes: string | null;
  aiVerified: boolean;
  status: string;
  createdAt: string;
}

export interface OrganizeStatus {
  accountId: string;
  running: boolean;
  total: number;
  completed: number;
  currentSubject: string;
  error?: string;
}

export interface BriefingData {
  generatedAt: string;
  greeting: string;
  headline: string;
  attentionItems: Array<{
    threadId: string;
    subject: string;
    sender: string;
    summary: string;
    urgency: 'high' | 'normal' | 'low';
    hasDraft: boolean;
    reason: string;
  }>;
  upcomingDates: Array<{
    threadId: string;
    subject: string;
    label: string;
    date: string;
    type: string;
  }>;
  waitingItems: Array<{
    threadId: string;
    subject: string;
    recipient: string;
    waitingDays: number;
    summary: string;
  }>;
  digestSummary: Array<{
    threadId: string;
    source: string;
    takeaway: string;
  }>;
  digestThreadIds: string[];
  counts: {
    priority: number;
    waiting: number;
    fyi: number;
    digest: number;
    draftsReady: number;
  };
}

export interface AskInboxAction {
  type: 'send_message' | 'send_brief' | 'create_rule' | 'setup_channel';
  ok: boolean;
  provider?: NotificationProvider | null;
  channelName?: string | null;
  ruleId?: string;
  ruleName?: string;
  instruction?: string;
  messagePreview?: string;
  error?: string;
}

export type BatchEmailActionType =
  | 'trash'
  | 'archive'
  | 'mark_read'
  | 'mark_unread'
  | 'star'
  | 'snooze'
  | 'label';

export interface AgentStepEvent {
  step: number;
  maxSteps: number;
  phase: 'thinking' | 'tool' | 'done';
  tool?: string;
  label: string;
  summary?: string;
  ms?: number;
}

export interface AgentBatchProposalItem {
  threadId: string;
  subject: string;
  fromName: string;
  fromEmail: string;
  date: string;
  category: string;
  isUnread: boolean;
  hasUnsubscribe: boolean;
  selected: boolean;
  reason: string;
}

export interface AgentBatchProposal {
  id: string;
  action: BatchEmailActionType;
  title: string;
  labelName?: string | null;
  snoozeHours?: number | null;
  suggestMuteSenders?: boolean;
  items: AgentBatchProposalItem[];
}

export interface BatchUndoToken {
  action: BatchEmailActionType;
  labelId?: string | null;
  mutedEmails?: string[];
  previousStates: Array<{
    id: string;
    isTrashed: number;
    isArchived: number;
    isUnread: number;
    isStarred: number;
    snoozedUntil: string | null;
  }>;
}

export interface AskInboxResponse {
  answer: string;
  citations: Array<{
    refIndex: number;
    threadId: string;
    subject: string;
    fromName: string;
    sentAt: string;
    excerpt: string;
  }>;
  action?: AskInboxAction | null;
  proposal?: AgentBatchProposal | null;
  usedMemories?: MemoryItem[];
  steps?: AgentStepEvent[];
  aborted?: boolean;
}

export interface AiProviderConfig {
  baseUrl: string;
  model: string;
  provider?: 'tiiny';
  hasApiKey: boolean;
  apiKeyPreview: string;
  source: 'database' | 'env' | 'discovery';
}

export interface CommitmentItem {
  id: string;
  accountId: string;
  threadId: string;
  threadSubject: string;
  direction: 'made_by_me' | 'waiting_on_them';
  counterpartyName: string;
  counterpartyEmail: string;
  summary: string;
  quote: string;
  dueDate: string | null;
  dueLabel: string | null;
  promisedAt: string;
  status: 'open' | 'done' | 'dismissed';
  snoozedUntil: string | null;
  isOverdue: boolean;
  isDueToday: boolean;
  daysOverdue: number;
  waitingDays: number;
  createdAt: string;
  updatedAt: string;
}

export interface CommitmentRadarData {
  madeByMe: CommitmentItem[];
  waitingOnThem: CommitmentItem[];
  overdueCount: number;
  totalOpen: number;
}

export interface AiModelInfo {
  id: string;
  aliases: string[];
  type?: string;
  supports_chat?: boolean;
  supports_vision?: boolean;
  context_window?: number;
}

export type NotificationProvider = 'slack' | 'teams' | 'telegram' | 'feishu';

export interface NotificationChannel {
  id: string;
  name: string;
  provider: NotificationProvider;
  enabled: boolean;
  configPreview: {
    webhookPreview?: string;
    hasSigningSecret?: boolean;
    botTokenPreview?: string;
    chatId?: string;
    allowCommands?: boolean;
  };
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
  lastSentAt: string | null;
  lastStatus: 'ok' | 'error' | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationLogItem {
  id: string;
  channelId: string;
  channelName: string;
  provider: string;
  eventType: string;
  title: string;
  status: 'sent' | 'failed';
  error: string | null;
  createdAt: string;
}
