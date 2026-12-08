export type NavSection = 'today' | 'inbox' | 'drafts' | 'rules' | 'settings';
export type InboxSplit = 'priority' | 'waiting' | 'fyi' | 'digest' | 'all' | 'starred' | 'sent' | 'archived';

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
      redirectUri: string;
    };
    outlook: {
      configured: boolean;
      source: 'database' | 'env' | 'none';
      clientIdPreview: string;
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
  isSentOnly: boolean;
  snoozedUntil: string | null;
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
  subject: string;
  bodyText: string;
  bodyHtml: string | null;
  sentAt: string;
  isFromMe: boolean;
  attachments: Array<{ filename: string; contentType: string; size: number }>;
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
}

export interface AiRule {
  id: string;
  name: string;
  instruction: string;
  actionType: 'categorize' | 'archive' | 'star' | 'highlight' | 'extract';
  targetCategory: string | null;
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
  theme: 'system' | 'light' | 'dark';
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
}

export interface AiProviderConfig {
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyPreview: string;
  source: 'database' | 'env';
}
