import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Mail, ShieldCheck } from 'lucide-react';
import { api } from './api';
import type {
  AiRule,
  BriefingData,
  CommitmentItem,
  CommitmentRadarData,
  InboxSplit,
  MailAccount,
  MailMessage,
  MailThread,
  NavSection,
  OAuthCapabilities,
  OrganizeStatus,
  PersonalProfile,
  ScheduledSend,
  ThreadCounts,
  ThreadLabel,
} from './types';
import { Sidebar } from './components/Sidebar';
import { BrandMark } from './components/BrandMark';
import { FirstSyncOnboarding, type OnboardingFocusId } from './components/FirstSyncOnboarding';
import { TodayView } from './components/TodayView';
import { InboxView } from './components/InboxView';
import { ScheduledView } from './components/ScheduledView';
import { ExpensesView } from './components/ExpensesView';
import { RulesView } from './components/RulesView';
import { SettingsView } from './components/SettingsView';
import { CommandPalette } from './components/CommandPalette';
import { ConnectModal } from './components/ConnectModal';
import { ComposeModal } from './components/ComposeModal';
import { PeopleDrawer } from './components/PeopleDrawer';
import { ShortcutsModal } from './components/ShortcutsModal';
import { ToastStack, type ToastMessage } from './components/ToastStack';

const EMPTY_COUNTS: ThreadCounts = {
  all: 0,
  unread: 0,
  priority: 0,
  waiting: 0,
  fyi: 0,
  digest: 0,
  drafts: 0,
  starred: 0,
  untriaged: 0,
  sent: 0,
  snoozed: 0,
  scheduled: 0,
  trash: 0,
  spam: 0,
};

const VALID_NAVS: NavSection[] = ['today', 'inbox', 'sent', 'drafts', 'snoozed', 'scheduled', 'expenses', 'rules', 'settings'];
const VALID_SPLITS: InboxSplit[] = ['all', 'priority', 'waiting', 'fyi', 'digest', 'starred', 'sent', 'archived', 'trash', 'spam'];

interface AppRoute {
  nav: NavSection;
  split: InboxSplit;
  labelId: string | null;
  threadId: string | null;
}

function parseRouteHash(rawHash: string): AppRoute {
  const cleaned = rawHash.replace(/^#\/?/, '').trim();
  if (!cleaned) {
    return { nav: 'today', split: 'all', labelId: null, threadId: null };
  }
  const parts = cleaned.split('/').map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  });
  const nav = VALID_NAVS.includes(parts[0] as NavSection) ? (parts[0] as NavSection) : 'today';
  let split: InboxSplit = 'all';
  let labelId: string | null = null;
  let threadId: string | null = null;

  if (nav === 'inbox') {
    if (parts[1] === 'label' && parts[2]) {
      labelId = parts[2];
      if (parts[3] === 't' && parts[4]) threadId = parts[4];
    } else {
      if (VALID_SPLITS.includes(parts[1] as InboxSplit)) {
        split = parts[1] as InboxSplit;
      }
      if (parts[2] === 't' && parts[3]) threadId = parts[3];
    }
  } else if (nav === 'sent' || nav === 'drafts' || nav === 'snoozed') {
    if (parts[1] === 't' && parts[2]) threadId = parts[2];
  }

  return { nav, split, labelId, threadId };
}

function buildRouteHash(route: AppRoute): string {
  if (route.nav === 'inbox') {
    if (route.labelId) {
      const base = `#inbox/label/${encodeURIComponent(route.labelId)}`;
      return route.threadId ? `${base}/t/${encodeURIComponent(route.threadId)}` : base;
    }
    const base = `#inbox/${route.split}`;
    return route.threadId ? `${base}/t/${encodeURIComponent(route.threadId)}` : base;
  }
  if ((route.nav === 'sent' || route.nav === 'drafts' || route.nav === 'snoozed') && route.threadId) {
    return `#${route.nav}/t/${encodeURIComponent(route.threadId)}`;
  }
  return `#${route.nav}`;
}

const ONBOARDED_STORAGE_KEY = 'dailymail.onboarded.v1';
const ONBOARDING_FOCUS_KEY = 'dailymail.onboarding.focus.v1';
const WELCOME_AHA_DISMISSED_KEY = 'dailymail.welcome_aha_dismissed.v1';
const ACTIVE_ACCOUNT_STORAGE_KEY = 'dailymail.active_account.v1';

function readStoredAccountId(): string | null {
  try {
    const raw = localStorage.getItem(ACTIVE_ACCOUNT_STORAGE_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

function writeStoredAccountId(accountId: string | null): void {
  try {
    if (accountId) {
      localStorage.setItem(ACTIVE_ACCOUNT_STORAGE_KEY, accountId);
    } else {
      localStorage.removeItem(ACTIVE_ACCOUNT_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function readStoredFocus(): OnboardingFocusId[] {
  try {
    const raw = localStorage.getItem(ONBOARDING_FOCUS_KEY);
    if (!raw) return ['noise', 'commitments'];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.filter((x): x is OnboardingFocusId =>
        x === 'noise' || x === 'commitments' || x === 'expenses' || x === 'im'
      );
    }
  } catch {
    // ignore
  }
  return ['noise', 'commitments'];
}

export function App() {
  const initialRouteRef = useRef<AppRoute>(
    typeof window !== 'undefined'
      ? parseRouteHash(window.location.hash)
      : { nav: 'today', split: 'all', labelId: null, threadId: null }
  );
  const lastSyncedHashRef = useRef<string>(buildRouteHash(initialRouteRef.current));

  const [initializing, setInitializing] = useState(true);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [activeNav, setActiveNav] = useState<NavSection>(initialRouteRef.current.nav);
  const [inboxSplit, setInboxSplit] = useState<InboxSplit>(initialRouteRef.current.split);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterHasAttachment, setFilterHasAttachment] = useState(false);
  const [filterUnreadOnly, setFilterUnreadOnly] = useState(false);

  const [accounts, setAccounts] = useState<MailAccount[]>([]);
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null);
  const [profile, setProfile] = useState<PersonalProfile | null>(null);

  const [threads, setThreads] = useState<MailThread[]>([]);
  const [loadedViewKey, setLoadedViewKey] = useState<string>('');
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [archivingBulk, setArchivingBulk] = useState(false);
  const [counts, setCounts] = useState<ThreadCounts>(EMPTY_COUNTS);
  const [focusedThreadId, setFocusedThreadId] = useState<string | null>(initialRouteRef.current.threadId);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(initialRouteRef.current.threadId);
  const [selectedThread, setSelectedThread] = useState<MailThread | null>(null);
  const [selectedMessages, setSelectedMessages] = useState<MailMessage[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const threadsCacheRef = useRef<Map<string, MailThread[]>>(new Map());
  const threadsReqSeqRef = useRef(0);
  const threadsSkeletonTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const detailReqSeqRef = useRef(0);
  const detailSkeletonTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const threadDetailCacheRef = useRef<Map<string, { thread: MailThread; messages: MailMessage[] }>>(new Map());

  const [scheduledItems, setScheduledItems] = useState<ScheduledSend[]>([]);
  const [labels, setLabels] = useState<ThreadLabel[]>([]);
  const [activeLabelId, setActiveLabelId] = useState<string | null>(initialRouteRef.current.labelId);
  const [briefing, setBriefing] = useState<BriefingData | null>(null);
  const [loadingBriefing, setLoadingBriefing] = useState(false);
  const briefingReqSeqRef = useRef(0);
  const [commitments, setCommitments] = useState<CommitmentRadarData | null>(null);
  const [scanningCommitments, setScanningCommitments] = useState(false);
  const [rules, setRules] = useState<AiRule[]>([]);

  const [organizeStatus, setOrganizeStatus] = useState<OrganizeStatus | null>(null);
  const [organizePollNonce, setOrganizePollNonce] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const manualSyncInFlightRef = useRef(false);
  const [oauthCaps, setOauthCaps] = useState<OAuthCapabilities | null>(null);

  const [askOpen, setAskOpen] = useState(false);
  const [paletteMode, setPaletteMode] = useState<'commands' | 'ask'>('commands');
  const [connectOpen, setConnectOpen] = useState(false);
  const [connectProvider, setConnectProvider] = useState<string | null>('gmail');
  const [connectOAuthSetup, setConnectOAuthSetup] = useState(false);
  const [composeOpen, setComposeOpen] = useState(false);
  const [activePerson, setActivePerson] = useState<{ email: string; name?: string } | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [onboardingFocus, setOnboardingFocus] = useState<OnboardingFocusId[]>(() => readStoredFocus());
  const [welcomeAhaOpen, setWelcomeAhaOpen] = useState<boolean>(false);
  const [expenseCount, setExpenseCount] = useState<number>(0);
  const [hasImChannel, setHasImChannel] = useState<boolean>(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const seenThreadIdsRef = useRef<Set<string>>(new Set());
  const seededNotifBaselineRef = useRef<boolean>(false);
  const lastUndoRef = useRef<{ label: string; run: () => Promise<void> } | null>(null);
  const prefetchingIdsRef = useRef<Set<string>>(new Set());

  const pushToast = useCallback((text: string, actionLabel?: string, onAction?: () => void, durationMs = 5500) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [{ id, text, actionLabel, onAction }, ...prev].slice(0, 2));
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, durationMs);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Theme application
  useEffect(() => {
    const theme = profile?.theme || 'light';
    const resolved =
      theme === 'system'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light'
        : theme;
    document.documentElement.setAttribute('data-theme', resolved);
  }, [profile?.theme]);

  // Persist selected mailbox ("all" or specific account ID) across reloads and sessions
  useEffect(() => {
    if (activeAccountId) {
      writeStoredAccountId(activeAccountId);
    }
  }, [activeAccountId]);

  const loadAccounts = useCallback(async (preferredId?: string) => {
    const res = await api.getAccounts();
    setAccounts(res.accounts);
    const isValidSelection = (id: string | null | undefined): id is string =>
      Boolean(
        id &&
          ((id === 'all' && res.accounts.length > 1) || res.accounts.some((a) => a.id === id))
      );

    if (isValidSelection(preferredId)) {
      setActiveAccountId(preferredId);
    } else if (res.accounts.length > 0) {
      const storedId = readStoredAccountId();
      setActiveAccountId((curr) => {
        if (isValidSelection(curr)) return curr;
        if (isValidSelection(storedId)) return storedId;
        return res.accounts.length > 1 ? 'all' : res.accounts[0].id;
      });
    } else {
      setActiveAccountId(null);
      writeStoredAccountId(null);
    }
    return res.accounts;
  }, []);

  const loadRules = useCallback(async () => {
    try {
      const res = await api.getRules();
      setRules(res.rules);
    } catch {
      // ignore
    }
  }, []);

  const loadScheduled = useCallback(async (accId: string) => {
    try {
      const res = await api.getScheduled(accId);
      setScheduledItems(res.scheduled);
    } catch {
      // ignore
    }
  }, []);

  const loadLabels = useCallback(async (accId?: string | null) => {
    try {
      const res = await api.getLabels(accId || 'all');
      setLabels(res.labels);
    } catch {
      // ignore
    }
  }, []);

  const loadCommitments = useCallback(async (accId?: string | null) => {
    try {
      const res = await api.getCommitments(accId || 'all');
      setCommitments(res);
    } catch {
      // ignore
    }
  }, []);

  // Initial boot
  useEffect(() => {
    (async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const oauthConnected = params.get('connected');
        const oauthError = params.get('oauth_error');
        const initHash = buildRouteHash(initialRouteRef.current);
        if (oauthError) {
          pushToast(`Sign-in error: ${oauthError}`);
          window.history.replaceState(initialRouteRef.current, '', `${window.location.pathname}${initHash}`);
        } else if (oauthConnected) {
          pushToast('Mailbox connected');
          window.history.replaceState(initialRouteRef.current, '', `${window.location.pathname}${initHash}`);
        } else if (window.location.hash !== initHash) {
          window.history.replaceState(initialRouteRef.current, '', `${window.location.pathname}${window.location.search}${initHash}`);
        }

        const [profRes, oauthRes, loadedAccs] = await Promise.all([
          api.getProfile(),
          api.getOAuthConfig().catch(() => null),
          loadAccounts(oauthConnected || undefined),
          loadRules(),
        ]);
        setProfile(profRes.profile);
        setOauthCaps(oauthRes);

        try {
          const alreadyOnboarded = localStorage.getItem(ONBOARDED_STORAGE_KEY) === '1';
          if (oauthConnected && !alreadyOnboarded) {
            setOnboardingOpen(true);
          } else if (loadedAccs.length > 0 && !alreadyOnboarded) {
            // Existing already-connected mailbox: mark onboarded silently without interrupting daily work
            localStorage.setItem(ONBOARDED_STORAGE_KEY, '1');
          }
        } catch {
          // ignore storage errors
        }
      } finally {
        setInitializing(false);
      }
    })();
  }, [loadAccounts, loadRules, pushToast]);

  const currentViewParam =
    activeNav === 'sent'
      ? 'sent'
      : activeNav === 'drafts'
        ? 'drafts'
        : activeNav === 'snoozed'
          ? 'snoozed'
          : inboxSplit;

  const makeViewKey = useCallback(
    (accId: string, view: string, q: string) =>
      `${accId}|${view}|${q}|${filterHasAttachment ? 1 : 0}|${filterUnreadOnly ? 1 : 0}|${activeLabelId || ''}`,
    [filterHasAttachment, filterUnreadOnly, activeLabelId]
  );

  const currentViewKey = activeAccountId ? makeViewKey(activeAccountId, currentViewParam, searchQuery) : '';
  const threadsViewReady = !currentViewKey || loadedViewKey === currentViewKey;

  const loadThreads = useCallback(
    async (accId: string, view: string, q: string, options?: { silent?: boolean }) => {
      const viewKey = makeViewKey(accId, view, q);
      const reqSeq = ++threadsReqSeqRef.current;

      if (threadsSkeletonTimerRef.current) {
        clearTimeout(threadsSkeletonTimerRef.current);
        threadsSkeletonTimerRef.current = null;
      }

      const cached = threadsCacheRef.current.get(viewKey);
      if (cached && !options?.silent) {
        // Stale-while-revalidate: render cached threads immediately with zero flicker
        setThreads(cached);
        setLoadedViewKey(viewKey);
        setLoadingThreads(false);
      } else if (!options?.silent) {
        // Delay showing skeleton by 160ms so fast local SQLite queries swap cleanly in 1 frame
        threadsSkeletonTimerRef.current = setTimeout(() => {
          if (threadsReqSeqRef.current === reqSeq) {
            setLoadingThreads(true);
          }
        }, 160);
      }

      try {
        const res = await api.getThreads(accId, view, q, {
          hasAttachment: filterHasAttachment,
          unreadOnly: filterUnreadOnly,
          labelId: activeLabelId,
        });
        if (threadsReqSeqRef.current !== reqSeq) return;
        if (threadsSkeletonTimerRef.current) {
          clearTimeout(threadsSkeletonTimerRef.current);
          threadsSkeletonTimerRef.current = null;
        }
        threadsCacheRef.current.set(viewKey, res.threads);
        setThreads(res.threads);
        setLoadedViewKey(viewKey);
        setCounts(res.counts);
        setLoadingThreads(false);

        // VIP & 2FA-only Desktop Notifications (never fire on first load, never notify for Digests/FYI)
        if (!seededNotifBaselineRef.current) {
          for (const t of res.threads) seenThreadIdsRef.current.add(t.id);
          seededNotifBaselineRef.current = true;
        } else if (
          profile?.desktopNotificationsEnabled !== false &&
          typeof window !== 'undefined' &&
          'Notification' in window &&
          Notification.permission === 'granted'
        ) {
          for (const t of res.threads) {
            if (seenThreadIdsRef.current.has(t.id)) continue;
            seenThreadIdsRef.current.add(t.id);
            if (!t.isUnread) continue;
            const isUrgentVip = t.aiCategory === 'priority' && (t.isVipSender || t.aiUrgency === 'high');
            if (t.otpCode) {
              const n = new Notification(`Verification code: ${t.otpCode}`, {
                body: `${t.participants[0]?.name || t.subject} — click to copy`,
                tag: `otp-${t.id}`,
              });
              n.onclick = () => {
                void navigator.clipboard?.writeText(t.otpCode!).catch(() => {});
                window.focus();
              };
            } else if (isUrgentVip) {
              const n = new Notification(t.participants[0]?.name || 'Priority email', {
                body: t.subject,
                tag: `vip-${t.id}`,
              });
              n.onclick = () => window.focus();
            }
          }
        }
      } catch {
        if (threadsReqSeqRef.current === reqSeq) {
          if (threadsSkeletonTimerRef.current) {
            clearTimeout(threadsSkeletonTimerRef.current);
            threadsSkeletonTimerRef.current = null;
          }
          setLoadingThreads(false);
        }
      }
    },
    [filterHasAttachment, filterUnreadOnly, activeLabelId, makeViewKey, profile?.desktopNotificationsEnabled]
  );

  const loadBriefing = useCallback(async (accId: string, refresh = false, options?: { silent?: boolean }) => {
    const reqSeq = ++briefingReqSeqRef.current;
    if (!options?.silent) setLoadingBriefing(true);
    try {
      const res = await api.getBriefing(accId, refresh);
      if (briefingReqSeqRef.current !== reqSeq) return;
      setBriefing(res.briefing);
    } catch {
      // ignore
    } finally {
      if (!options?.silent && briefingReqSeqRef.current === reqSeq) setLoadingBriefing(false);
    }
  }, []);

  const closeThreadDetail = useCallback(() => {
    setSelectedThreadId((curr) => {
      if (curr) setFocusedThreadId(curr);
      return null;
    });
    setSelectedThread(null);
    setSelectedMessages([]);
    setLoadingDetail(false);
  }, []);

  const openThreadDetail = useCallback(
    async (threadId: string) => {
      const reqSeq = ++detailReqSeqRef.current;
      setFocusedThreadId(threadId);
      setSelectedThreadId(threadId);

      if (detailSkeletonTimerRef.current) {
        clearTimeout(detailSkeletonTimerRef.current);
        detailSkeletonTimerRef.current = null;
      }

      // Show cached detail immediately if previously opened, avoiding any flicker
      const cached = threadDetailCacheRef.current.get(threadId);
      if (cached) {
        setSelectedThread(cached.thread);
        setSelectedMessages(cached.messages);
        setLoadingDetail(false);
      } else {
        // Only display skeleton if fetch takes longer than 160ms
        detailSkeletonTimerRef.current = setTimeout(() => {
          if (detailReqSeqRef.current === reqSeq) {
            setLoadingDetail(true);
          }
        }, 160);
      }

      try {
        const res = await api.getThread(threadId);
        if (detailReqSeqRef.current !== reqSeq) return;
        if (detailSkeletonTimerRef.current) {
          clearTimeout(detailSkeletonTimerRef.current);
          detailSkeletonTimerRef.current = null;
        }
        const displayThread = res.thread.isUnread ? { ...res.thread, isUnread: false } : res.thread;
        threadDetailCacheRef.current.set(threadId, { thread: displayThread, messages: res.messages });
        setSelectedThread(displayThread);
        setSelectedMessages(res.messages);
        setLoadingDetail(false);

        if (res.thread.isUnread) {
          setThreads((prev) => prev.map((t) => (t.id === threadId ? { ...t, isUnread: false } : t)));
          setCounts((c) => ({ ...c, unread: Math.max(0, c.unread - 1) }));
          void api.updateThread(threadId, { isUnread: false }).catch(() => {});
        }
      } catch (err) {
        if (detailReqSeqRef.current !== reqSeq) return;
        if (detailSkeletonTimerRef.current) {
          clearTimeout(detailSkeletonTimerRef.current);
          detailSkeletonTimerRef.current = null;
        }
        setLoadingDetail(false);
        pushToast(err instanceof Error ? err.message : 'Failed to load conversation');
      }
    },
    [pushToast]
  );

  // Hydrate opened thread when reloading directly on a deep-link hash (e.g. #inbox/all/t/thr-...)
  const hydratedInitialThreadRef = useRef(false);
  useEffect(() => {
    if (initializing || hydratedInitialThreadRef.current) return;
    hydratedInitialThreadRef.current = true;
    const initThreadId = initialRouteRef.current.threadId;
    if (initThreadId && accounts.length > 0) {
      void openThreadDetail(initThreadId);
    }
  }, [initializing, accounts.length, openThreadDetail]);

  // Sync in-app navigation (nav, split, label, opened thread) to browser History API
  useEffect(() => {
    if (initializing) return;
    const route: AppRoute = {
      nav: activeNav,
      split: inboxSplit,
      labelId: activeNav === 'inbox' ? activeLabelId : null,
      threadId:
        activeNav === 'inbox' || activeNav === 'sent' || activeNav === 'drafts' || activeNav === 'snoozed'
          ? selectedThreadId
          : null,
    };
    const nextHash = buildRouteHash(route);
    if (nextHash === lastSyncedHashRef.current) return;
    lastSyncedHashRef.current = nextHash;
    window.history.pushState(route, '', `${window.location.pathname}${window.location.search}${nextHash}`);
  }, [initializing, activeNav, inboxSplit, activeLabelId, selectedThreadId]);

  // Handle browser Back / Forward buttons & trackpad swipe gestures seamlessly inside the app
  useEffect(() => {
    const onPopState = (e: PopStateEvent) => {
      const state = e.state as Partial<AppRoute> | null;
      const route: AppRoute =
        state && typeof state.nav === 'string' && VALID_NAVS.includes(state.nav as NavSection)
          ? {
              nav: state.nav as NavSection,
              split: VALID_SPLITS.includes(state.split as InboxSplit) ? (state.split as InboxSplit) : 'all',
              labelId: state.labelId || null,
              threadId: state.threadId || null,
            }
          : parseRouteHash(window.location.hash);

      lastSyncedHashRef.current = buildRouteHash(route);
      setAskOpen(false);
      setComposeOpen(false);
      setConnectOpen(false);
      setShortcutsOpen(false);

      setActiveNav(route.nav);
      setInboxSplit(route.split);
      setActiveLabelId(route.labelId);

      if (route.threadId) {
        void openThreadDetail(route.threadId);
      } else {
        setSelectedThreadId((curr) => {
          if (curr) setFocusedThreadId(curr);
          return null;
        });
        setSelectedThread(null);
        setSelectedMessages([]);
        setLoadingDetail(false);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [openThreadDetail]);

  // Keep keyboard cursor valid whenever thread list changes
  useEffect(() => {
    if (threads.length === 0) {
      setFocusedThreadId(null);
      return;
    }
    if (!focusedThreadId || !threads.some((t) => t.id === focusedThreadId)) {
      setFocusedThreadId(threads[0].id);
    }
  }, [threads, focusedThreadId]);

  // Silently prefetch focused & adjacent threads into detail cache so Enter, J/K, and Archive Auto-Advance render in 0ms
  useEffect(() => {
    if (threads.length === 0) return;
    const anchorId = selectedThreadId || focusedThreadId;
    if (!anchorId) return;
    const idx = threads.findIndex((t) => t.id === anchorId);
    if (idx < 0) return;
    const candidates = selectedThreadId
      ? ([threads[idx + 1]?.id, threads[idx - 1]?.id].filter(Boolean) as string[])
      : ([threads[idx]?.id, threads[idx + 1]?.id].filter(Boolean) as string[]);
    const timer = setTimeout(() => {
      for (const nid of candidates) {
        if (threadDetailCacheRef.current.has(nid) || prefetchingIdsRef.current.has(nid)) continue;
        prefetchingIdsRef.current.add(nid);
        void api
          .getThread(nid)
          .then((res) => {
            threadDetailCacheRef.current.set(nid, { thread: res.thread, messages: res.messages });
          })
          .catch(() => {})
          .finally(() => {
            prefetchingIdsRef.current.delete(nid);
          });
      }
    }, 65);
    return () => clearTimeout(timer);
  }, [selectedThreadId, focusedThreadId, threads]);

  // Keep auxiliary invoice & IM channel counts fresh for onboarding & Today First-Aha banner
  const refreshAuxCounts = useCallback(async (accId: string) => {
    const [expRes, chRes] = await Promise.all([
      api.getExpenses(accId).catch(() => ({ expenses: [] })),
      api.getNotificationChannels().catch(() => ({ channels: [] })),
    ]);
    setExpenseCount(expRes.expenses.length);
    setHasImChannel(chRes.channels.some((c) => c.enabled));
  }, []);

  // Keep latest state in a ref so background status pollers don't re-fire on every tab/thread click
  const latestQueryRef = useRef({
    accountId: activeAccountId,
    activeNav,
    currentViewParam,
    searchQuery,
    selectedThreadId,
    untriagedCount: counts.untriaged,
    syncing,
    loadThreads,
    loadBriefing,
    loadCommitments,
    loadScheduled,
    loadRules,
    loadLabels,
    refreshAuxCounts,
    pushToast,
  });
  latestQueryRef.current = {
    accountId: activeAccountId,
    activeNav,
    currentViewParam,
    searchQuery,
    selectedThreadId,
    untriagedCount: counts.untriaged,
    syncing,
    loadThreads,
    loadBriefing,
    loadCommitments,
    loadScheduled,
    loadRules,
    loadLabels,
    refreshAuxCounts,
    pushToast,
  };

  useEffect(() => {
    if (!activeAccountId) return;
    void loadThreads(activeAccountId, currentViewParam, searchQuery);
  }, [activeAccountId, currentViewParam, searchQuery, loadThreads]);

  useEffect(() => {
    if (!activeAccountId) return;
    void loadLabels(activeAccountId);
  }, [activeAccountId, loadLabels]);

  useEffect(() => {
    if (!activeAccountId) return;
    void refreshAuxCounts(activeAccountId);
    if (!onboardingOpen) return;
    const interval = setInterval(() => {
      void refreshAuxCounts(activeAccountId);
      void loadCommitments(activeAccountId);
      void loadThreads(activeAccountId, 'all', '', { silent: true });
      void api
        .getOrganizeStatus(activeAccountId)
        .then(({ status }) => setOrganizeStatus(status))
        .catch(() => {});
    }, 1500);
    return () => clearInterval(interval);
  }, [activeAccountId, onboardingOpen, refreshAuxCounts, loadCommitments, loadThreads]);

  useEffect(() => {
    if (!activeAccountId) return;
    if (activeNav === 'today') {
      void loadBriefing(activeAccountId, false);
      void loadCommitments(activeAccountId);
    } else if (activeNav === 'scheduled') {
      void loadScheduled(activeAccountId);
    }
  }, [activeAccountId, activeNav, loadBriefing, loadCommitments, loadScheduled]);

  // Continuously watch backend background auto-sync (supports both "All inboxes" and single mailbox)
  useEffect(() => {
    if (!activeAccountId) {
      if (!manualSyncInFlightRef.current) setSyncing(false);
      return;
    }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;
    let wasSyncing = false;
    let seededBaseline = false;
    let hiddenAt: number | null = null;
    let lastCheckedAt = 0;
    const knownSyncedAt = new Map<string, string | null>();
    const knownErrors = new Map<string, string | null>();
    let lastAccountSignature = '';

    const IDLE_POLL_MS = 15_000;
    const ACTIVE_POLL_MS = 1_500;

    const scheduleNext = (delayMs: number) => {
      if (!alive) return;
      if (timer) clearTimeout(timer);
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      timer = setTimeout(() => {
        void checkSync(false);
      }, delayMs);
    };

    const refreshCurrentViews = async () => {
      const q = latestQueryRef.current;
      threadsCacheRef.current.clear();
      threadDetailCacheRef.current.clear();
      await q.loadThreads(activeAccountId, q.currentViewParam, q.searchQuery, { silent: true });
      if (!alive) return;
      void q.loadBriefing(activeAccountId, false, { silent: true });
      void q.loadCommitments(activeAccountId);
      if (q.activeNav === 'scheduled') {
        void q.loadScheduled(activeAccountId);
      }
      void q.refreshAuxCounts(activeAccountId);
      const openedId = latestQueryRef.current.selectedThreadId;
      if (openedId) {
        void api
          .getThread(openedId)
          .then((r) => {
            threadDetailCacheRef.current.set(r.thread.id, { thread: r.thread, messages: r.messages });
            if (latestQueryRef.current.selectedThreadId === openedId) {
              setSelectedThread(r.thread);
              setSelectedMessages(r.messages);
            }
          })
          .catch(() => {});
      }
      // Wake organize poller in case background auto-sync triggered AI triage for new emails
      setOrganizePollNonce((n) => n + 1);
    };

    const checkSync = async (forceRefreshAfterLongHide: boolean) => {
      if (!alive || inFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      inFlight = true;
      lastCheckedAt = Date.now();
      try {
        const res = await api.getAccounts();
        if (!alive) return;

        const relevant =
          activeAccountId === 'all'
            ? res.accounts.filter((a) => a.isActive && a.provider !== 'demo')
            : res.accounts.filter((a) => a.id === activeAccountId);

        const nextSignature = res.accounts
          .map((a) => `${a.id}:${a.syncStatus}:${a.lastSyncedAt || ''}:${a.syncError || ''}:${a.isActive ? 1 : 0}`)
          .join('|');
        if (nextSignature !== lastAccountSignature) {
          lastAccountSignature = nextSignature;
          setAccounts(res.accounts);
        }

        let syncAdvanced = false;
        let newSyncError: string | null = null;
        for (const acc of relevant) {
          const prevTs = knownSyncedAt.get(acc.id);
          const nextTs = acc.lastSyncedAt ?? null;
          if (seededBaseline && nextTs && nextTs !== prevTs) {
            syncAdvanced = true;
          }
          knownSyncedAt.set(acc.id, nextTs);

          const prevErr = knownErrors.get(acc.id) ?? null;
          const nextErr = acc.syncError ?? null;
          if (seededBaseline && nextErr && nextErr !== prevErr) {
            newSyncError = nextErr;
          }
          knownErrors.set(acc.id, nextErr);
        }
        seededBaseline = true;

        const anySyncing = relevant.some((a) => a.syncStatus === 'syncing');

        if (anySyncing) {
          wasSyncing = true;
          setSyncing(true);
          scheduleNext(ACTIVE_POLL_MS);
          return;
        }

        const finishedSync = wasSyncing;
        wasSyncing = false;
        if (!manualSyncInFlightRef.current) setSyncing(false);

        if ((finishedSync || syncAdvanced || forceRefreshAfterLongHide) && !manualSyncInFlightRef.current) {
          await refreshCurrentViews();
          if (newSyncError) {
            latestQueryRef.current.pushToast(newSyncError);
          }
        }

        scheduleNext(IDLE_POLL_MS);
      } catch {
        if (!alive) return;
        if (!manualSyncInFlightRef.current) {
          wasSyncing = false;
          setSyncing(false);
        }
        scheduleNext(IDLE_POLL_MS);
      } finally {
        inFlight = false;
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        return;
      }
      const awayMs = hiddenAt ? Date.now() - hiddenAt : 0;
      hiddenAt = null;
      void checkSync(awayMs >= 30_000);
    };

    const onWindowFocus = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastCheckedAt >= 5_000) {
        void checkSync(false);
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onWindowFocus);
    void checkSync(false);

    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onWindowFocus);
      if (!manualSyncInFlightRef.current) setSyncing(false);
    };
  }, [activeAccountId]);

  // Poll organize job status while running (re-checks on account switch or after background sync)
  useEffect(() => {
    if (!activeAccountId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let wasRunning = false;

    const poll = async () => {
      try {
        const { status } = await api.getOrganizeStatus(activeAccountId);
        if (!active) return;
        setOrganizeStatus(status);
        const q = latestQueryRef.current;
        if (status.running) {
          wasRunning = true;
          void q.loadThreads(activeAccountId, q.currentViewParam, q.searchQuery, { silent: true });
          timer = setTimeout(poll, 1400);
        } else if (wasRunning) {
          wasRunning = false;
          threadsCacheRef.current.clear();
          threadDetailCacheRef.current.clear();
          void q.loadThreads(activeAccountId, q.currentViewParam, q.searchQuery, { silent: true });
          void q.loadBriefing(activeAccountId, false, { silent: true });
          void q.loadCommitments(activeAccountId);
          void q.loadRules();
          void q.loadLabels(activeAccountId);
          const openedId = latestQueryRef.current.selectedThreadId;
          if (openedId) {
            void api
              .getThread(openedId)
              .then((r) => {
                threadDetailCacheRef.current.set(r.thread.id, { thread: r.thread, messages: r.messages });
                if (latestQueryRef.current.selectedThreadId === openedId) {
                  setSelectedThread(r.thread);
                  setSelectedMessages(r.messages);
                }
              })
              .catch(() => {});
          }
          if (status.error) {
            q.pushToast(status.error);
          } else {
            q.pushToast('Inbox organized by Personal AI');
          }
        } else if (q.syncing || q.untriagedCount > 0) {
          // Keep watching while initial IMAP sync is finishing or untriaged threads remain queued
          timer = setTimeout(poll, 2000);
        }
      } catch {
        // ignore
      }
    };

    void poll();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [activeAccountId, organizePollNonce]);

  const handleRunOrganize = useCallback(
    async (forceAll = false) => {
      if (!activeAccountId) return;
      const accountId = activeAccountId;
      try {
        const res = await api.organizeAccount(accountId, forceAll);
        setOrganizeStatus(res.status);
        const pollLoop = async () => {
          const q = latestQueryRef.current;
          // Stop if the user switched mailbox while the job is running.
          if (q.accountId !== accountId) return;
          const { status } = await api.getOrganizeStatus(accountId);
          if (latestQueryRef.current.accountId !== accountId) return;
          setOrganizeStatus(status);
          // Reload whatever view is actually on screen now, without a skeleton.
          // Capturing currentViewParam here made Inbox/Drafts flash and briefly
          // show the previous view's threads while organizing.
          void q.loadThreads(accountId, q.currentViewParam, q.searchQuery, { silent: true });
          if (status.running) {
            setTimeout(pollLoop, 1300);
          } else {
            void q.loadBriefing(accountId, true);
            void q.loadRules();
            void q.loadLabels(accountId);
            if (q.selectedThreadId) {
              const r = await api.getThread(q.selectedThreadId);
              setSelectedThread(r.thread);
              setSelectedMessages(r.messages);
            }
            if (status.error) {
              q.pushToast(status.error);
            } else {
              q.pushToast('Inbox organized');
            }
          }
        };
        setTimeout(pollLoop, 900);
      } catch (err) {
        latestQueryRef.current.pushToast(err instanceof Error ? err.message : 'Could not organize inbox');
      }
    },
    [activeAccountId]
  );

  const openConnectFor = (provider: string | null = null, oauthSetup = false) => {
    setConnectProvider(provider);
    setConnectOAuthSetup(oauthSetup);
    setConnectOpen(true);
  };

  const handleQuickOAuthOrModal = async (provider: 'gmail' | 'outlook') => {
    if (provider === 'outlook' && oauthCaps?.details.outlook.mode === 'tiiny_cloud') {
      openConnectFor('outlook');
      return;
    }
    const ready = provider === 'gmail' ? oauthCaps?.gmail : oauthCaps?.outlook;
    if (ready) {
      try {
        const { url } = await api.startOAuth(provider);
        window.location.href = url;
        return;
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Sign-in failed');
      }
    }
    openConnectFor(provider);
  };

  const handleSync = async () => {
    if (!activeAccountId || manualSyncInFlightRef.current) return;
    manualSyncInFlightRef.current = true;
    setSyncing(true);
    try {
      const res = await api.syncAccount(activeAccountId);
      threadsCacheRef.current.clear();
      threadDetailCacheRef.current.clear();
      const latest = latestQueryRef.current;
      await latest.loadThreads(activeAccountId, latest.currentViewParam, latest.searchQuery, { silent: true });
      if (activeNav === 'today') {
        void loadBriefing(activeAccountId, true);
      }
      if (latest.selectedThreadId) {
        void api.getThread(latest.selectedThreadId).then((r) => {
          threadDetailCacheRef.current.set(r.thread.id, { thread: r.thread, messages: r.messages });
          setSelectedThread(r.thread);
          setSelectedMessages(r.messages);
        }).catch(() => {});
      }
      if (res.syncedCount && res.syncedCount > 0) {
        pushToast(`Synced ${res.syncedCount} new emails`);
        void handleRunOrganize(false);
      } else {
        pushToast('Inbox is up to date');
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'AbortError'
          ? 'Sync timed out — please try again'
          : err instanceof Error
            ? err.message
            : 'Sync failed';
      pushToast(msg);
    } finally {
      manualSyncInFlightRef.current = false;
      setSyncing(false);
    }
  };

  const handleQueuedSend = useCallback(
    (scheduledId: string, recipientLabel: string, isScheduledLater: boolean) => {
      const undoSec = profile?.undoSendSeconds ?? 8;
      if (isScheduledLater) {
        pushToast(
          `Scheduled email to ${recipientLabel}`,
          'Undo',
          () => {
            void api.cancelScheduled(scheduledId).then(() => {
              if (activeAccountId) void loadScheduled(activeAccountId);
              if (selectedThreadId) void openThreadDetail(selectedThreadId);
              pushToast('Scheduled send cancelled — draft restored');
            });
          },
          7000
        );
        if (activeAccountId) {
          void loadScheduled(activeAccountId);
          void loadThreads(activeAccountId, currentViewParam, searchQuery);
        }
        return;
      }

      pushToast(
        `Sending to ${recipientLabel}…`,
        undoSec > 0 ? 'Undo' : undefined,
        undoSec > 0
          ? () => {
              void api
                .cancelScheduled(scheduledId)
                .then(() => {
                  if (selectedThreadId) void openThreadDetail(selectedThreadId);
                  pushToast('Send recalled — draft restored');
                })
                .catch((err) => {
                  pushToast(err instanceof Error ? err.message : 'Already sent');
                });
            }
          : undefined,
        Math.max(4500, (undoSec + 1) * 1000)
      );

      // Refresh thread after Undo Send window elapses so the sent message appears cleanly
      setTimeout(() => {
        if (activeAccountId) void loadThreads(activeAccountId, currentViewParam, searchQuery);
        if (selectedThreadId) void openThreadDetail(selectedThreadId);
      }, (undoSec + 2) * 1000);
    },
    [profile?.undoSendSeconds, activeAccountId, currentViewParam, searchQuery, selectedThreadId, loadScheduled, loadThreads, openThreadDetail, pushToast]
  );

  const invalidateCaches = useCallback((threadId?: string) => {
    threadsCacheRef.current.clear();
    if (threadId) threadDetailCacheRef.current.delete(threadId);
    else threadDetailCacheRef.current.clear();
  }, []);

  /**
   * 0ms Optimistic removal + Superhuman Auto-Advance to next thread.
   * Returns a rollback function in case the background API call fails.
   */
  const optimisticallyRemoveAndAdvance = useCallback(
    (threadId: string, kind: 'archive' | 'trash' | 'spam' | 'snooze') => {
      const prevThreads = threads;
      const prevCounts = counts;
      const prevSelectedId = selectedThreadId;
      const prevSelectedThread = selectedThread;
      const prevSelectedMessages = selectedMessages;

      const idx = prevThreads.findIndex((t) => t.id === threadId);
      const removed = idx >= 0 ? prevThreads[idx] : selectedThread;
      const nextList = prevThreads.filter((t) => t.id !== threadId);

      // 0ms list + count update
      setThreads(nextList);
      if (removed) {
        setCounts((c) => {
          const next = { ...c };
          if (removed.isUnread) next.unread = Math.max(0, next.unread - 1);
          if (!removed.isArchived && !removed.isTrashed && !removed.isSpam && !removed.snoozedUntil) {
            next.all = Math.max(0, next.all - 1);
            if (removed.aiCategory === 'priority') next.priority = Math.max(0, next.priority - 1);
            if (removed.aiCategory === 'waiting') next.waiting = Math.max(0, next.waiting - 1);
            if (removed.aiCategory === 'fyi') next.fyi = Math.max(0, next.fyi - 1);
            if (removed.aiCategory === 'digest') next.digest = Math.max(0, next.digest - 1);
          }
          if (kind === 'trash') next.trash = next.trash + 1;
          if (kind === 'spam') next.spam = next.spam + 1;
          if (kind === 'snooze') next.snoozed = next.snoozed + 1;
          return next;
        });
      }

      // Auto-Advance to next thread immediately (0ms via neighbor prefetch cache!)
      const prevFocusedId = focusedThreadId;
      const nextTarget = nextList[idx] || nextList[idx - 1] || null;
      if (selectedThreadId === threadId) {
        if (nextTarget) {
          void openThreadDetail(nextTarget.id);
        } else {
          setSelectedThreadId(null);
          setSelectedThread(null);
          setSelectedMessages([]);
        }
      } else if (focusedThreadId === threadId) {
        setFocusedThreadId(nextTarget ? nextTarget.id : null);
      }

      return () => {
        setThreads(prevThreads);
        setCounts(prevCounts);
        setFocusedThreadId(prevFocusedId);
        setSelectedThreadId(prevSelectedId);
        setSelectedThread(prevSelectedThread);
        setSelectedMessages(prevSelectedMessages);
      };
    },
    [threads, counts, focusedThreadId, selectedThreadId, selectedThread, selectedMessages, openThreadDetail]
  );

  const handleToggleStar = useCallback(
    async (threadId: string) => {
      const target = threads.find((t) => t.id === threadId) || (selectedThread?.id === threadId ? selectedThread : null);
      if (!target) return;
      const nextStarred = !target.isStarred;
      const patch = (t: MailThread) => (t.id === threadId ? { ...t, isStarred: nextStarred } : t);
      setThreads((prev) => prev.map(patch));
      setSelectedThread((prev) => (prev && prev.id === threadId ? { ...prev, isStarred: nextStarred } : prev));
      setCounts((c) => ({ ...c, starred: Math.max(0, c.starred + (nextStarred ? 1 : -1)) }));
      const cached = threadDetailCacheRef.current.get(threadId);
      if (cached) threadDetailCacheRef.current.set(threadId, { ...cached, thread: { ...cached.thread, isStarred: nextStarred } });
      try {
        await api.updateThread(threadId, { isStarred: nextStarred });
        threadsCacheRef.current.clear();
      } catch {
        setThreads((prev) => prev.map((t) => (t.id === threadId ? { ...t, isStarred: !nextStarred } : t)));
        setSelectedThread((prev) => (prev && prev.id === threadId ? { ...prev, isStarred: !nextStarred } : prev));
        setCounts((c) => ({ ...c, starred: Math.max(0, c.starred + (nextStarred ? -1 : 1)) }));
        pushToast('Failed to update star');
      }
    },
    [threads, selectedThread, pushToast]
  );

  const handleToggleUnread = useCallback(
    async (threadId: string) => {
      const target = threads.find((t) => t.id === threadId) || (selectedThread?.id === threadId ? selectedThread : null);
      if (!target) return;
      const nextUnread = !target.isUnread;
      setThreads((prev) => prev.map((t) => (t.id === threadId ? { ...t, isUnread: nextUnread } : t)));
      setSelectedThread((prev) => (prev && prev.id === threadId ? { ...prev, isUnread: nextUnread } : prev));
      setCounts((c) => ({ ...c, unread: Math.max(0, c.unread + (nextUnread ? 1 : -1)) }));
      const cached = threadDetailCacheRef.current.get(threadId);
      if (cached) threadDetailCacheRef.current.set(threadId, { ...cached, thread: { ...cached.thread, isUnread: nextUnread } });
      try {
        await api.updateThread(threadId, { isUnread: nextUnread });
        threadsCacheRef.current.clear();
        pushToast(nextUnread ? 'Marked unread' : 'Marked read');
      } catch {
        setThreads((prev) => prev.map((t) => (t.id === threadId ? { ...t, isUnread: !nextUnread } : t)));
        setSelectedThread((prev) => (prev && prev.id === threadId ? { ...prev, isUnread: !nextUnread } : prev));
        setCounts((c) => ({ ...c, unread: Math.max(0, c.unread + (nextUnread ? -1 : 1)) }));
        pushToast('Failed to update read status');
      }
    },
    [threads, selectedThread, pushToast]
  );

  const handleArchive = useCallback(
    async (threadId: string) => {
      const target = threads.find((t) => t.id === threadId) || selectedThread;
      const nextArchived = target ? !target.isArchived : true;
      const rollback = nextArchived ? optimisticallyRemoveAndAdvance(threadId, 'archive') : null;

      const undoAction = async () => {
        await api.updateThread(threadId, { isArchived: false });
        invalidateCaches(threadId);
        if (activeAccountId) {
          await loadThreads(activeAccountId, currentViewParam, searchQuery, { silent: true });
          void openThreadDetail(threadId);
        }
        pushToast('Restored conversation to inbox');
      };

      if (nextArchived) {
        lastUndoRef.current = { label: 'archive', run: undoAction };
        pushToast('Conversation archived · Z to undo', 'Undo', () => {
          lastUndoRef.current = null;
          void undoAction();
        });
      }

      try {
        await api.updateThread(threadId, { isArchived: nextArchived, isUnread: false });
        invalidateCaches(threadId);
        if (activeAccountId) {
          void loadThreads(activeAccountId, currentViewParam, searchQuery, { silent: true });
          if (activeNav === 'today') void loadBriefing(activeAccountId, true);
        }
        if (!nextArchived) {
          pushToast('Moved back to inbox');
        }
      } catch (err) {
        rollback?.();
        pushToast(err instanceof Error ? err.message : 'Archive failed');
      }
    },
    [
      threads,
      selectedThread,
      activeAccountId,
      currentViewParam,
      searchQuery,
      activeNav,
      loadThreads,
      loadBriefing,
      pushToast,
      invalidateCaches,
      optimisticallyRemoveAndAdvance,
      openThreadDetail,
    ]
  );

  const handleTrash = useCallback(
    async (threadId: string) => {
      const target = threads.find((t) => t.id === threadId) || selectedThread;
      const nextTrashed = target ? !target.isTrashed : true;
      const rollback = nextTrashed ? optimisticallyRemoveAndAdvance(threadId, 'trash') : null;

      const undoAction = async () => {
        await api.updateThread(threadId, { isTrashed: false });
        invalidateCaches(threadId);
        if (activeAccountId) {
          await loadThreads(activeAccountId, currentViewParam, searchQuery, { silent: true });
          void openThreadDetail(threadId);
        }
        pushToast('Restored from Trash');
      };

      if (nextTrashed) {
        lastUndoRef.current = { label: 'trash', run: undoAction };
        pushToast('Moved to Trash · Z to undo', 'Undo', () => {
          lastUndoRef.current = null;
          void undoAction();
        });
      }

      try {
        await api.updateThread(threadId, { isTrashed: nextTrashed, isUnread: false });
        invalidateCaches(threadId);
        if (activeAccountId) void loadThreads(activeAccountId, currentViewParam, searchQuery, { silent: true });
        if (!nextTrashed) pushToast('Restored to inbox');
      } catch (err) {
        rollback?.();
        pushToast(err instanceof Error ? err.message : 'Move to Trash failed');
      }
    },
    [
      threads,
      selectedThread,
      activeAccountId,
      currentViewParam,
      searchQuery,
      loadThreads,
      pushToast,
      invalidateCaches,
      optimisticallyRemoveAndAdvance,
      openThreadDetail,
    ]
  );

  const handleSpam = useCallback(
    async (threadId: string) => {
      const target = threads.find((t) => t.id === threadId) || selectedThread;
      const nextSpam = target ? !target.isSpam : true;
      const rollback = nextSpam ? optimisticallyRemoveAndAdvance(threadId, 'spam') : null;

      try {
        await api.updateThread(threadId, { isSpam: nextSpam, isUnread: false });
        invalidateCaches(threadId);
        if (activeAccountId) void loadThreads(activeAccountId, currentViewParam, searchQuery, { silent: true });
        pushToast(nextSpam ? 'Reported as spam' : 'Moved out of spam');
      } catch (err) {
        rollback?.();
        pushToast(err instanceof Error ? err.message : 'Spam update failed');
      }
    },
    [threads, selectedThread, activeAccountId, currentViewParam, searchQuery, loadThreads, pushToast, invalidateCaches, optimisticallyRemoveAndAdvance]
  );

  const handleSnooze = useCallback(
    async (threadId: string, snoozedUntil: string | null) => {
      const rollback = snoozedUntil ? optimisticallyRemoveAndAdvance(threadId, 'snooze') : null;

      const undoAction = async () => {
        await api.snoozeThread(threadId, null);
        invalidateCaches(threadId);
        if (activeAccountId) {
          await loadThreads(activeAccountId, currentViewParam, searchQuery, { silent: true });
          void openThreadDetail(threadId);
        }
        pushToast('Snooze cancelled');
      };

      if (snoozedUntil) {
        lastUndoRef.current = { label: 'snooze', run: undoAction };
        pushToast(
          `Snoozed until ${new Date(snoozedUntil).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} · Z to undo`,
          'Undo',
          () => {
            lastUndoRef.current = null;
            void undoAction();
          }
        );
      }

      try {
        await api.snoozeThread(threadId, snoozedUntil);
        invalidateCaches(threadId);
        if (activeAccountId) {
          void loadThreads(activeAccountId, currentViewParam, searchQuery, { silent: true });
          if (activeNav === 'today') void loadBriefing(activeAccountId, true);
        }
        if (!snoozedUntil) pushToast('Moved back to inbox');
      } catch (err) {
        rollback?.();
        pushToast(err instanceof Error ? err.message : 'Snooze failed');
      }
    },
    [
      activeAccountId,
      currentViewParam,
      searchQuery,
      activeNav,
      loadThreads,
      loadBriefing,
      pushToast,
      invalidateCaches,
      optimisticallyRemoveAndAdvance,
      openThreadDetail,
    ]
  );

  const handleBulkArchive = async (ids: string[]) => {
    if (!activeAccountId || ids.length === 0) return;
    setArchivingBulk(true);
    try {
      await api.bulkArchive(activeAccountId, ids);
      invalidateCaches();
      if (selectedThreadId && ids.includes(selectedThreadId)) {
        setSelectedThreadId(null);
        setSelectedThread(null);
        setSelectedMessages([]);
      }
      setBriefing((prev) =>
        prev
          ? { ...prev, digestSummary: [], digestThreadIds: [], counts: { ...prev.counts, digest: 0 } }
          : prev
      );
      await loadThreads(activeAccountId, currentViewParam, searchQuery, { silent: true });
      pushToast(`Archived ${ids.length} email${ids.length === 1 ? '' : 's'}`);
      void loadBriefing(activeAccountId, true);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to archive emails');
    } finally {
      setArchivingBulk(false);
    }
  };

  const handleBulkAction = async (
    ids: string[],
    action: 'archive' | 'trash' | 'restore' | 'spam' | 'markRead' | 'markUnread' | 'moveCategory',
    category?: string
  ) => {
    if (!activeAccountId || ids.length === 0) return;
    await api.bulkAction({ threadIds: ids, action, category });
    invalidateCaches();
    if (selectedThreadId && ids.includes(selectedThreadId) && ['archive', 'trash', 'spam'].includes(action)) {
      setSelectedThreadId(null);
      setSelectedThread(null);
      setSelectedMessages([]);
    }
    await loadThreads(activeAccountId, currentViewParam, searchQuery, { silent: true });
    pushToast(`Updated ${ids.length} email${ids.length === 1 ? '' : 's'}`);
  };

  const handleJumpToThread = async (threadId: string) => {
    const reqSeq = ++detailReqSeqRef.current;
    if (detailSkeletonTimerRef.current) {
      clearTimeout(detailSkeletonTimerRef.current);
      detailSkeletonTimerRef.current = null;
    }
    try {
      const res = await api.getThread(threadId);
      if (detailReqSeqRef.current !== reqSeq) return;
      const targetSplit: InboxSplit = res.thread.isTrashed
        ? 'trash'
        : res.thread.isSpam
          ? 'spam'
          : res.thread.isArchived
            ? 'archived'
            : res.thread.aiTriaged
              ? res.thread.aiCategory
              : 'all';

      const displayThread = res.thread.isUnread ? { ...res.thread, isUnread: false } : res.thread;
      threadDetailCacheRef.current.set(threadId, { thread: displayThread, messages: res.messages });

      // Update nav, split, and detail together in one batch so the list never flashes the wrong tab
      setActiveNav('inbox');
      setInboxSplit(targetSplit);
      setFocusedThreadId(threadId);
      setSelectedThreadId(threadId);
      setSelectedThread(displayThread);
      setSelectedMessages(res.messages);
      setLoadingDetail(false);

      if (res.thread.isUnread) {
        void api.updateThread(threadId, { isUnread: false }).catch(() => {});
      }
    } catch (err) {
      setLoadingDetail(false);
      pushToast(err instanceof Error ? err.message : 'Failed to open conversation');
    }
  };

  // Global Superhuman keyboard shortcuts + G-chord navigation
  useEffect(() => {
    let gChordActive = false;
    let gChordTimer: ReturnType<typeof setTimeout> | null = null;

    const clearGChord = () => {
      gChordActive = false;
      if (gChordTimer) {
        clearTimeout(gChordTimer);
        gChordTimer = null;
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteMode('commands');
        setAskOpen((v) => !v);
        return;
      }
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const isEditingField =
        tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target?.isContentEditable);

      if (e.key === 'Escape') {
        clearGChord();
        if (askOpen || connectOpen || composeOpen || shortcutsOpen) {
          setAskOpen(false);
          setConnectOpen(false);
          setComposeOpen(false);
          setShortcutsOpen(false);
          return;
        }
        if (isEditingField) {
          target?.blur();
          return;
        }
        if (
          (activeNav === 'inbox' || activeNav === 'sent' || activeNav === 'drafts' || activeNav === 'snoozed') &&
          selectedThreadId
        ) {
          e.preventDefault();
          closeThreadDetail();
          return;
        }
        return;
      }

      if (isEditingField) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const lower = e.key.toLowerCase();

      // Handle G + <key> navigation chord
      if (gChordActive) {
        clearGChord();
        if (lower === 'i') {
          e.preventDefault();
          setActiveNav('inbox');
          closeThreadDetail();
          return;
        }
        if (lower === 't') {
          e.preventDefault();
          setActiveNav('today');
          return;
        }
        if (lower === 'x') {
          e.preventDefault();
          setActiveNav('expenses');
          return;
        }
        if (lower === 'd') {
          e.preventDefault();
          setActiveNav('drafts');
          closeThreadDetail();
          return;
        }
        if (lower === 's') {
          e.preventDefault();
          setActiveNav('snoozed');
          closeThreadDetail();
          return;
        }
        if (lower === 'r') {
          e.preventDefault();
          setActiveNav('rules');
          return;
        }
      }

      if (lower === 'g') {
        gChordActive = true;
        gChordTimer = setTimeout(clearGChord, 850);
        return;
      }

      if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }

      if (lower === 'z' && lastUndoRef.current) {
        e.preventDefault();
        const pending = lastUndoRef.current;
        lastUndoRef.current = null;
        void pending.run();
        return;
      }

      if (lower === 'c' && activeAccountId) {
        e.preventDefault();
        setComposeOpen(true);
        return;
      }

      if (
        (activeNav === 'inbox' || activeNav === 'sent' || activeNav === 'drafts' || activeNav === 'snoozed') &&
        threads.length > 0
      ) {
        if (selectedThreadId) {
          // Stage 2: Focused Reader navigation & instant triage
          const idx = threads.findIndex((t) => t.id === selectedThreadId);
          if (lower === 'j') {
            e.preventDefault();
            const next = threads[Math.min(threads.length - 1, idx + 1)] || threads[0];
            if (next) void openThreadDetail(next.id);
          } else if (lower === 'k') {
            e.preventDefault();
            const prev = threads[Math.max(0, idx - 1)] || threads[0];
            if (prev) void openThreadDetail(prev.id);
          } else if (lower === 'e') {
            e.preventDefault();
            void handleArchive(selectedThreadId);
          } else if (lower === 's') {
            e.preventDefault();
            void handleToggleStar(selectedThreadId);
          } else if (lower === 'u') {
            e.preventDefault();
            void handleToggleUnread(selectedThreadId);
          } else if (e.key === '#') {
            e.preventDefault();
            void handleTrash(selectedThreadId);
          }
        } else {
          // Stage 1: Full-Width Stream cursor navigation & instant list triage
          const idx = threads.findIndex((t) => t.id === focusedThreadId);
          const activeTargetId = (idx >= 0 ? threads[idx]?.id : threads[0]?.id) || null;
          if (lower === 'j' || e.key === 'ArrowDown') {
            e.preventDefault();
            const nextIdx = idx < 0 ? 0 : Math.min(threads.length - 1, idx + 1);
            if (threads[nextIdx]) setFocusedThreadId(threads[nextIdx].id);
          } else if (lower === 'k' || e.key === 'ArrowUp') {
            e.preventDefault();
            const prevIdx = idx <= 0 ? 0 : idx - 1;
            if (threads[prevIdx]) setFocusedThreadId(threads[prevIdx].id);
          } else if ((e.key === 'Enter' || lower === 'o') && activeTargetId) {
            if (!target?.closest('.inbox-flow-row') || lower === 'o') {
              e.preventDefault();
              void openThreadDetail(activeTargetId);
            }
          } else if (lower === 'e' && activeTargetId) {
            e.preventDefault();
            void handleArchive(activeTargetId);
          } else if (lower === 's' && activeTargetId) {
            e.preventDefault();
            void handleToggleStar(activeTargetId);
          } else if (lower === 'u' && activeTargetId) {
            e.preventDefault();
            void handleToggleUnread(activeTargetId);
          } else if (lower === 'h' && activeTargetId) {
            e.preventDefault();
            const d = new Date();
            d.setDate(d.getDate() + 1);
            d.setHours(9, 0, 0, 0);
            void handleSnooze(activeTargetId, d.toISOString());
          } else if (e.key === '#' && activeTargetId) {
            e.preventDefault();
            void handleTrash(activeTargetId);
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      clearGChord();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [
    activeAccountId,
    activeNav,
    askOpen,
    connectOpen,
    composeOpen,
    shortcutsOpen,
    threads,
    focusedThreadId,
    selectedThreadId,
    openThreadDetail,
    closeThreadDetail,
    handleArchive,
    handleSnooze,
    handleToggleStar,
    handleToggleUnread,
    handleTrash,
  ]);

  const handleScanCommitments = useCallback(async () => {
    if (!activeAccountId || scanningCommitments) return;
    setScanningCommitments(true);
    try {
      const res = await api.scanCommitments(activeAccountId, true);
      await loadCommitments(activeAccountId);
      pushToast(
        res.found > 0
          ? `Radar scanned ${res.scanned} threads — ${res.found} active commitment${res.found === 1 ? '' : 's'} tracked`
          : `Radar scanned ${res.scanned} threads — all clear`
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Commitment scan failed');
    } finally {
      setScanningCommitments(false);
    }
  }, [activeAccountId, scanningCommitments, loadCommitments, pushToast]);

  const removeCommitmentOptimistically = useCallback((id: string) => {
    setCommitments((prev) => {
      if (!prev) return prev;
      const madeByMe = prev.madeByMe.filter((c) => c.id !== id);
      const waitingOnThem = prev.waitingOnThem.filter((c) => c.id !== id);
      const all = [...madeByMe, ...waitingOnThem];
      return {
        madeByMe,
        waitingOnThem,
        overdueCount: all.filter((c) => c.isOverdue).length,
        totalOpen: all.length,
      };
    });
  }, []);

  const handleMarkCommitmentDone = useCallback(
    (item: CommitmentItem) => {
      removeCommitmentOptimistically(item.id);
      void api.updateCommitment(item.id, { status: 'done' }).catch(() => {
        if (activeAccountId) void loadCommitments(activeAccountId);
      });
      pushToast('Marked commitment completed', 'Undo', () => {
        void api.updateCommitment(item.id, { status: 'open' }).then(() => {
          if (activeAccountId) void loadCommitments(activeAccountId);
        });
      });
    },
    [activeAccountId, loadCommitments, pushToast, removeCommitmentOptimistically]
  );

  const handleDismissCommitment = useCallback(
    (item: CommitmentItem) => {
      removeCommitmentOptimistically(item.id);
      void api.updateCommitment(item.id, { status: 'dismissed' }).catch(() => {
        if (activeAccountId) void loadCommitments(activeAccountId);
      });
      pushToast('Dismissed commitment', 'Undo', () => {
        void api.updateCommitment(item.id, { status: 'open' }).then(() => {
          if (activeAccountId) void loadCommitments(activeAccountId);
        });
      });
    },
    [activeAccountId, loadCommitments, pushToast, removeCommitmentOptimistically]
  );

  const handleNudgeCommitment = useCallback(
    async (item: CommitmentItem) => {
      try {
        const res = await api.nudgeCommitment(item.id, 'gentle');
        invalidateCaches(res.threadId);
        await handleJumpToThread(res.threadId);
        pushToast(
          item.direction === 'waiting_on_them'
            ? 'Gentle nudge draft ready — press ⌘Enter to send'
            : 'Follow-through draft ready — press ⌘Enter to send'
        );
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Could not draft follow-up');
      }
    },
    [handleJumpToThread, invalidateCaches, pushToast]
  );

  const activeAccount =
    activeAccountId === 'all' ? accounts[0] || null : accounts.find((a) => a.id === activeAccountId) || null;
  const undoSendSeconds = profile?.undoSendSeconds ?? 8;

  // Keep the app shell off-screen until the initial profile/accounts/rules load,
  // otherwise Today briefly renders an empty Sync mail / Organize state.
  if (initializing) {
    return (
      <div
        className="app-shell"
        style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}
      >
        <BrandMark size="lg" />
      </div>
    );
  }

  // Welcome / Direct Mailbox Connect screen
  if (accounts.length === 0) {
    return (
      <div className="app-shell" style={{ padding: 12 }}>
        <div className="workspace" style={{ alignItems: 'center', justifyContent: 'center', padding: 32 }}>
          <div
            style={{
              maxWidth: 460,
              width: '100%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              textAlign: 'center',
              gap: 18,
            }}
          >
            <BrandMark size="lg" />

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <h1 style={{ font: 'var(--Large-Title-Emphasized)', margin: 0 }}>Connect your personal inbox</h1>
              <p style={{ font: 'var(--Body1)', color: 'var(--text-secondary)', margin: 0 }}>
                Organize emails, surface what matters, and draft replies in your own voice.
              </p>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%', maxWidth: 320, marginTop: 6 }}>
              <button
                className="btn btn-solid btn-lg"
                style={{ width: '100%', justifyContent: 'space-between', padding: '0 20px' }}
                onClick={() => handleQuickOAuthOrModal('gmail')}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                  <Mail size={17} />
                  <span>Continue with Gmail</span>
                </span>
                <ArrowRight size={16} />
              </button>

              <button
                className="btn btn-secondary btn-lg"
                style={{ width: '100%', justifyContent: 'space-between', padding: '0 20px' }}
                onClick={() => handleQuickOAuthOrModal('outlook')}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                  <Mail size={17} />
                  <span>Continue with Outlook</span>
                </span>
                <ArrowRight size={16} />
              </button>

              <button
                className="btn btn-outline btn-lg"
                style={{ width: '100%', height: 42, fontSize: 14 }}
                onClick={() => openConnectFor(null)}
              >
                iCloud, Fastmail, Yahoo, QQ &amp; Custom IMAP
              </button>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 6, marginTop: 4 }}>
              {[
                { id: 'icloud', label: 'iCloud Mail' },
                { id: 'fastmail', label: 'Fastmail' },
                { id: 'yahoo', label: 'Yahoo' },
                { id: 'zoho', label: 'Zoho' },
                { id: 'qq', label: 'QQ Mail' },
                { id: '163', label: '163 Mail' },
                { id: 'custom', label: 'Custom IMAP' },
              ].map((p) => (
                <button key={p.id} className="chip-btn" onClick={() => openConnectFor(p.id)}>
                  {p.label}
                </button>
              ))}
            </div>

            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                font: 'var(--Label-regular)',
                color: 'var(--text-tertiary)',
                marginTop: 4,
              }}
            >
              <ShieldCheck size={14} style={{ color: 'var(--state-success)' }} />
              <span>100% local on Tiiny · Read-only sync by default · Never sends without your click</span>
            </div>
          </div>
        </div>

        <ConnectModal
          open={connectOpen}
          initialProvider={connectProvider}
          initialOAuthSetup={connectOAuthSetup}
          onClose={() => {
            setConnectOpen(false);
            void api.getOAuthConfig().then(setOauthCaps).catch(() => {});
          }}
          onConnected={(acc) => {
            setOnboardingOpen(true);
            void loadAccounts(acc.id);
            setActiveNav('today');
          }}
          onToast={pushToast}
        />
        <ToastStack toasts={toasts} onDismiss={dismissToast} />
      </div>
    );
  }

  // Stage 2 Cold-Start Onboarding — Live Local First-Sync & 2-Click Personalization
  if (onboardingOpen && activeAccount) {
    const finalizeOnboarding = () => {
      try {
        localStorage.setItem(ONBOARDED_STORAGE_KEY, '1');
        localStorage.removeItem(WELCOME_AHA_DISMISSED_KEY);
      } catch {
        // ignore
      }
      setWelcomeAhaOpen(true);
      setOnboardingOpen(false);
      setActiveNav('today');
      if (activeAccountId) {
        void loadBriefing(activeAccountId, true);
        void loadCommitments(activeAccountId);
        void refreshAuxCounts(activeAccountId);
      }
    };

    return (
      <>
        <FirstSyncOnboarding
          account={activeAccount}
          profile={profile}
          counts={counts}
          syncing={syncing}
          organizeStatus={organizeStatus}
          expenseCount={expenseCount}
          commitmentCount={commitments?.totalOpen || 0}
          initialFocus={onboardingFocus}
          onFinish={async ({ summaryLanguage, autoSyncIntervalSec, focus }) => {
            setOnboardingFocus(focus);
            try {
              localStorage.setItem(ONBOARDING_FOCUS_KEY, JSON.stringify(focus));
            } catch {
              // ignore
            }
            const patch: Partial<PersonalProfile> = {};
            if (profile && summaryLanguage !== profile.summaryLanguage) {
              patch.summaryLanguage = summaryLanguage;
            }
            if (!profile || autoSyncIntervalSec !== profile.autoSyncIntervalSec) {
              patch.autoSyncIntervalSec = autoSyncIntervalSec;
            }
            if (profile && focus.includes('expenses') && !profile.autoCollectExpenses) {
              patch.autoCollectExpenses = true;
            }
            if (Object.keys(patch).length > 0) {
              try {
                const updated = await api.updateProfile(patch);
                setProfile(updated.profile);
              } catch {
                // non-blocking
              }
            }
            finalizeOnboarding();
          }}
          onSkip={finalizeOnboarding}
        />
        <ToastStack toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  return (
    <div className="app-shell">
      <Sidebar
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        activeNav={activeNav}
        onSelectNav={(nav) => {
          setActiveNav(nav);
          if (nav === 'inbox' || nav === 'sent' || nav === 'drafts' || nav === 'snoozed') {
            closeThreadDetail();
          }
        }}
        counts={counts}
        labels={labels}
        activeLabelId={activeLabelId}
        onSelectLabel={(id) => {
          setActiveLabelId(id);
          setSelectedThreadId(null);
          setSelectedThread(null);
        }}
        onCreateLabel={async (name, color) => {
          try {
            await api.createLabel({ name, color });
            await loadLabels(activeAccountId);
            pushToast(`Created label "${name}"`);
          } catch (err) {
            pushToast(err instanceof Error ? err.message : 'Could not create label');
          }
        }}
        onDeleteLabel={async (id) => {
          await api.deleteLabel(id);
          if (activeLabelId === id) setActiveLabelId(null);
          invalidateCaches();
          await loadLabels(activeAccountId);
          void loadRules();
          if (activeAccountId) void loadThreads(activeAccountId, currentViewParam, searchQuery, { silent: true });
          pushToast('Label deleted');
        }}
        accounts={accounts}
        activeAccountId={activeAccountId}
        onSelectAccount={(id) => {
          setActiveAccountId(id);
          setSelectedThreadId(null);
          setSelectedThread(null);
          // Keep the current briefing on screen while the new mailbox's briefing
          // loads in the background; clearing it flashed Today's empty Sync/Organize state.
        }}
        onOpenConnect={() => openConnectFor(null)}
        onOpenCompose={() => setComposeOpen(true)}
        onOpenAsk={() => {
          setPaletteMode('commands');
          setAskOpen(true);
        }}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onSync={handleSync}
        syncing={syncing}
        organizeStatus={organizeStatus}
      />

      <main className="workspace">
        {activeNav === 'today' && (
          <TodayView
            briefing={briefing}
            commitments={commitments}
            scanningCommitments={scanningCommitments}
            loading={loadingBriefing}
            syncing={syncing}
            archivingDigests={archivingBulk}
            organizeStatus={organizeStatus}
            untriagedCount={counts.untriaged}
            welcomeAha={{
              open: welcomeAhaOpen,
              totalCount: counts.all,
              priorityCount: counts.priority,
              digestCount: counts.digest,
              expenseCount,
              commitmentCount: commitments?.totalOpen || 0,
              hasImChannel,
              focus: onboardingFocus,
              onDismiss: () => {
                setWelcomeAhaOpen(false);
                try {
                  localStorage.setItem(WELCOME_AHA_DISMISSED_KEY, '1');
                } catch {
                  // ignore
                }
              },
              onOpenExpenses: () => setActiveNav('expenses'),
              onOpenImSetup: () => setActiveNav('settings'),
            }}
            onSync={handleSync}
            onRefreshBriefing={() => {
              if (activeAccountId) {
                void loadBriefing(activeAccountId, true);
                void loadCommitments(activeAccountId);
              }
            }}
            onRunOrganize={handleRunOrganize}
            onOpenThread={handleJumpToThread}
            onArchiveDigests={handleBulkArchive}
            onOpenAsk={() => {
              setPaletteMode('ask');
              setAskOpen(true);
            }}
            onOpenInbox={() => {
              setActiveNav('inbox');
              setInboxSplit('all');
              closeThreadDetail();
            }}
            onJumpSplit={(target) => {
              setActiveLabelId(null);
              closeThreadDetail();
              if (target === 'drafts') {
                setActiveNav('drafts');
              } else {
                setActiveNav('inbox');
                setInboxSplit(target);
              }
            }}
            onScanCommitments={() => void handleScanCommitments()}
            onMarkCommitmentDone={handleMarkCommitmentDone}
            onDismissCommitment={handleDismissCommitment}
            onNudgeCommitment={handleNudgeCommitment}
            onDismissDate={(threadId) => {
              setBriefing((prev) =>
                prev
                  ? { ...prev, upcomingDates: prev.upcomingDates.filter((d) => d.threadId !== threadId) }
                  : prev
              );
              void api
                .updateThread(threadId, { aiDates: [] })
                .then(() => {
                  invalidateCaches(threadId);
                  pushToast('Dismissed from Today');
                })
                .catch(() => {
                  if (activeAccountId) void loadBriefing(activeAccountId, true);
                });
            }}
            onArchiveThread={(threadId) => {
              setBriefing((prev) =>
                prev
                  ? {
                      ...prev,
                      attentionItems: prev.attentionItems.filter((a) => a.threadId !== threadId),
                      waitingItems: prev.waitingItems.filter((w) => w.threadId !== threadId),
                      upcomingDates: prev.upcomingDates.filter((d) => d.threadId !== threadId),
                      counts: {
                        ...prev.counts,
                        priority: Math.max(0, prev.counts.priority - (prev.attentionItems.some((a) => a.threadId === threadId) ? 1 : 0)),
                      },
                    }
                  : prev
              );
              void handleArchive(threadId).then(() => {
                if (activeAccountId) void loadBriefing(activeAccountId, true);
              });
            }}
            onDemoteThread={(threadId) => {
              const wasPriority = Boolean(briefing?.attentionItems.some((a) => a.threadId === threadId));
              setBriefing((prev) =>
                prev
                  ? {
                      ...prev,
                      attentionItems: prev.attentionItems.filter((a) => a.threadId !== threadId),
                      waitingItems: prev.waitingItems.filter((w) => w.threadId !== threadId),
                      counts: {
                        ...prev.counts,
                        priority: Math.max(0, prev.counts.priority - (wasPriority ? 1 : 0)),
                      },
                    }
                  : prev
              );
              void api
                .updateThread(threadId, { aiCategory: 'fyi', aiNeedsReply: false })
                .then(() => {
                  invalidateCaches(threadId);
                  if (activeAccountId) {
                    void loadThreads(activeAccountId, currentViewParam, searchQuery, { silent: true });
                    void loadBriefing(activeAccountId, true);
                  }
                  pushToast('Moved out of Today (to FYI)');
                })
                .catch(() => {
                  if (activeAccountId) void loadBriefing(activeAccountId, true);
                });
            }}
            onSpamThread={(threadId) => {
              setBriefing((prev) =>
                prev
                  ? {
                      ...prev,
                      attentionItems: prev.attentionItems.filter((a) => a.threadId !== threadId),
                      waitingItems: prev.waitingItems.filter((w) => w.threadId !== threadId),
                      upcomingDates: prev.upcomingDates.filter((d) => d.threadId !== threadId),
                      counts: {
                        ...prev.counts,
                        priority: Math.max(0, prev.counts.priority - (prev.attentionItems.some((a) => a.threadId === threadId) ? 1 : 0)),
                      },
                    }
                  : prev
              );
              void handleSpam(threadId).then(() => {
                if (activeAccountId) void loadBriefing(activeAccountId, true);
              });
            }}
            onTrashThread={(threadId) => {
              setBriefing((prev) =>
                prev
                  ? {
                      ...prev,
                      attentionItems: prev.attentionItems.filter((a) => a.threadId !== threadId),
                      waitingItems: prev.waitingItems.filter((w) => w.threadId !== threadId),
                      upcomingDates: prev.upcomingDates.filter((d) => d.threadId !== threadId),
                      counts: {
                        ...prev.counts,
                        priority: Math.max(0, prev.counts.priority - (prev.attentionItems.some((a) => a.threadId === threadId) ? 1 : 0)),
                      },
                    }
                  : prev
              );
              void handleTrash(threadId).then(() => {
                if (activeAccountId) void loadBriefing(activeAccountId, true);
              });
            }}
          />
        )}

        {(activeNav === 'inbox' || activeNav === 'sent' || activeNav === 'drafts' || activeNav === 'snoozed') && (
          <InboxView
            mode={activeNav}
            accounts={accounts}
            isAllAccounts={activeAccountId === 'all'}
            split={inboxSplit}
            onSelectSplit={(s) => {
              setInboxSplit(s);
              setSelectedThreadId(null);
              setSelectedThread(null);
            }}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            filterHasAttachment={filterHasAttachment}
            onToggleHasAttachment={() => setFilterHasAttachment((v) => !v)}
            filterUnreadOnly={filterUnreadOnly}
            onToggleUnreadOnly={() => setFilterUnreadOnly((v) => !v)}
            threads={threads}
            threadsReady={threadsViewReady}
            loadingThreads={loadingThreads}
            archivingBulk={archivingBulk}
            counts={counts}
            focusedThreadId={focusedThreadId}
            onFocusThread={setFocusedThreadId}
            selectedThreadId={selectedThreadId}
            selectedThread={selectedThread}
            selectedMessages={selectedMessages}
            loadingDetail={loadingDetail}
            accountEmail={activeAccount?.email || ''}
            internalDomains={profile?.internalDomains || []}
            undoSendSeconds={undoSendSeconds}
            labels={labels}
            activeLabelId={activeLabelId}
            onClearLabel={() => setActiveLabelId(null)}
            onToggleThreadLabel={async (threadId, labelId, attach) => {
              const res = await api.toggleThreadLabel(threadId, labelId, attach);
              setSelectedThread(res.thread);
              setThreads((prev) => prev.map((t) => (t.id === res.thread.id ? res.thread : t)));
              invalidateCaches(threadId);
              void loadLabels(activeAccountId);
            }}
            onCreateLabel={async (name, color) => {
              const res = await api.createLabel({ name, color });
              await loadLabels(activeAccountId);
              if (selectedThreadId) {
                const updated = await api.toggleThreadLabel(selectedThreadId, res.label.id, true);
                setSelectedThread(updated.thread);
                setThreads((prev) => prev.map((t) => (t.id === updated.thread.id ? updated.thread : t)));
                void loadLabels(activeAccountId);
              }
              pushToast(`Created label "${name}"`);
            }}
            syncing={syncing}
            organizeStatus={organizeStatus}
            onSync={handleSync}
            onSelectThread={openThreadDetail}
            onCloseThread={closeThreadDetail}
            onUpdateThread={(updated) => {
              setSelectedThread(updated);
              setThreads((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
              const cached = threadDetailCacheRef.current.get(updated.id);
              if (cached) threadDetailCacheRef.current.set(updated.id, { ...cached, thread: updated });
              threadsCacheRef.current.clear();
            }}
            onMessagesUpdated={(msgs) => setSelectedMessages(msgs)}
            onQueuedSend={handleQueuedSend}
            onArchive={handleArchive}
            onTrash={handleTrash}
            onSpam={handleSpam}
            onSnooze={handleSnooze}
            onToggleStar={handleToggleStar}
            onToggleUnread={handleToggleUnread}
            onBulkArchive={handleBulkArchive}
            onBulkAction={handleBulkAction}
            onRunOrganize={handleRunOrganize}
            onOpenPerson={(email, name) => setActivePerson({ email, name })}
            onToast={pushToast}
          />
        )}

        {activeNav === 'scheduled' && (
          <ScheduledView
            items={scheduledItems}
            onRefresh={() => activeAccountId && void loadScheduled(activeAccountId)}
            onCancel={async (id) => {
              try {
                await api.cancelScheduled(id);
                if (activeAccountId) {
                  await loadScheduled(activeAccountId);
                  await loadThreads(activeAccountId, currentViewParam, searchQuery);
                }
                pushToast('Scheduled send cancelled');
              } catch (err) {
                pushToast(err instanceof Error ? err.message : 'Could not cancel');
              }
            }}
          />
        )}

        {activeNav === 'expenses' && (
          <ExpensesView
            accountId={activeAccountId}
            undoSendSeconds={undoSendSeconds}
            onOpenThread={handleJumpToThread}
            onQueuedSend={handleQueuedSend}
            onToast={pushToast}
          />
        )}

        {activeNav === 'rules' && (
          <RulesView
            rules={rules}
            labels={labels}
            onRefreshRules={loadRules}
            onRefreshLabels={() => void loadLabels(activeAccountId)}
            onApplyRules={() => handleRunOrganize(true)}
            organizing={Boolean(organizeStatus?.running)}
            onToast={pushToast}
          />
        )}

        {activeNav === 'settings' && (
          <SettingsView
            accounts={accounts}
            profile={profile}
            onProfileUpdated={setProfile}
            onAccountsChanged={() => void loadAccounts()}
            onOpenConnect={(prov, oauthSetup) => openConnectFor(prov || null, Boolean(oauthSetup))}
            onReplayOnboarding={() => {
              try {
                localStorage.removeItem('dailymail.hint.inbox_peek.v1');
                localStorage.removeItem(WELCOME_AHA_DISMISSED_KEY);
                window.dispatchEvent(new Event('dailymail:reset-hints'));
              } catch {
                // ignore
              }
              setOnboardingOpen(true);
            }}
            onToast={pushToast}
          />
        )}
      </main>

      <CommandPalette
        open={askOpen}
        initialMode={paletteMode}
        accountId={activeAccountId}
        threads={threads}
        selectedThread={selectedThread}
        theme={profile?.theme || 'light'}
        onClose={() => setAskOpen(false)}
        onOpenThread={handleJumpToThread}
        onSelectNav={(nav) => {
          setActiveLabelId(null);
          setActiveNav(nav);
          if (nav === 'inbox' || nav === 'sent' || nav === 'drafts' || nav === 'snoozed') {
            closeThreadDetail();
          }
        }}
        onSelectSplit={(s) => {
          setActiveLabelId(null);
          setInboxSplit(s);
          closeThreadDetail();
        }}
        onCompose={() => setComposeOpen(true)}
        onSync={() => void handleSync()}
        onOrganize={() => void handleRunOrganize(false)}
        onArchive={(tid) => void handleArchive(tid)}
        onTrash={(tid) => void handleTrash(tid)}
        onToggleStar={(tid) => void handleToggleStar(tid)}
        onToggleUnread={(tid) => void handleToggleUnread(tid)}
        onSnooze={(tid, iso) => void handleSnooze(tid, iso)}
        onToggleTheme={() => {
          const nextTheme = profile?.theme === 'dark' ? 'light' : 'dark';
          void api.updateProfile({ theme: nextTheme }).then((r) => setProfile(r.profile));
        }}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onInboxMutated={() => {
          if (activeAccountId) void loadThreads(activeAccountId, currentViewParam, searchQuery, { silent: true });
        }}
      />

      <ConnectModal
        open={connectOpen}
        initialProvider={connectProvider}
        initialOAuthSetup={connectOAuthSetup}
        onClose={() => {
          setConnectOpen(false);
          void api.getOAuthConfig().then(setOauthCaps).catch(() => {});
        }}
        onConnected={(acc) => {
          void loadAccounts(acc.id);
          setActiveNav('today');
        }}
        onToast={pushToast}
      />

      <ComposeModal
        open={composeOpen}
        accountId={activeAccount?.id || null}
        accountEmail={activeAccount?.email || ''}
        accounts={accounts}
        internalDomains={profile?.internalDomains || []}
        undoSendSeconds={undoSendSeconds}
        onClose={() => setComposeOpen(false)}
        onQueuedSend={handleQueuedSend}
        onToast={pushToast}
      />

      <PeopleDrawer
        email={activePerson?.email || null}
        name={activePerson?.name}
        currentThreadId={selectedThreadId}
        onClose={() => setActivePerson(null)}
        onOpenThread={handleJumpToThread}
        onToast={pushToast}
      />

      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

export default App;
