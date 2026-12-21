import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArrowUpRight,
  BellRing,
  Brain,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileEdit,
  History,
  Inbox,
  Keyboard,
  Layers,
  Loader2,
  Mail,
  MailOpen,
  MessageSquareText,
  Moon,
  PenSquare,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  Send,
  Settings,
  SlidersHorizontal,
  Square,
  Star,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { AgentStepEvent, AskInboxResponse, InboxSplit, MailThread, NavSection } from '../types';
import { AgentProposalCard } from './AgentProposalCard';
import { MarkdownText } from './MarkdownText';

export interface CommandPaletteProps {
  open: boolean;
  initialMode?: 'commands' | 'ask';
  accountId: string | null;
  threads: MailThread[];
  selectedThread: MailThread | null;
  theme: 'light' | 'dark' | 'system';
  onClose: () => void;
  onOpenThread: (threadId: string) => void;
  onSelectNav: (nav: NavSection) => void;
  onSelectSplit: (split: InboxSplit) => void;
  onCompose: () => void;
  onSync: () => void;
  onOrganize: () => void;
  onArchive: (threadId: string) => void;
  onTrash: (threadId: string) => void;
  onToggleStar: (threadId: string) => void;
  onToggleUnread: (threadId: string) => void;
  onSnooze: (threadId: string, iso: string) => void;
  onToggleTheme: () => void;
  onOpenShortcuts: () => void;
  onInboxMutated?: () => void;
}

interface PaletteCommand {
  id: string;
  section: 'Current email' | 'Emails' | 'Go to' | 'Workspace' | 'Ask AI';
  label: string;
  subtitle?: string;
  shortcut?: string[];
  keywords: string;
  icon: React.ReactNode;
  run: () => void;
}

interface Exchange {
  question: string;
  result?: AskInboxResponse;
  error?: string;
  loading?: boolean;
  liveSteps?: AgentStepEvent[];
}

interface AgentSession {
  id: string;
  title: string;
  updatedAt: string;
  exchanges: Exchange[];
}

const SESSIONS_STORAGE_KEY = 'dailymail.agent.sessions.v1';

function createEmptySession(): AgentSession {
  return {
    id: `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    title: 'New chat',
    updatedAt: new Date().toISOString(),
    exchanges: [],
  };
}

function loadStoredSessions(): AgentSession[] {
  if (typeof window === 'undefined') return [createEmptySession()];
  try {
    const raw = window.localStorage.getItem(SESSIONS_STORAGE_KEY);
    if (!raw) return [createEmptySession()];
    const parsed = JSON.parse(raw) as AgentSession[];
    if (!Array.isArray(parsed) || parsed.length === 0) return [createEmptySession()];
    return parsed.slice(0, 25).map((s) => ({
      ...s,
      exchanges: (s.exchanges || []).map((ex) => ({ ...ex, loading: false })),
    }));
  } catch {
    return [createEmptySession()];
  }
}

function formatSessionTime(iso: string): string {
  const diff = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (diff < 60) return 'Just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

const STARTER_QUESTIONS = [
  'Find all promotional emails and clean them up',
  'When I receive a quote or urgent request from a client, notify me on Slack',
  'Which emails still need a reply from me?',
  'Send today’s priority summary to Slack',
];

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  initialMode = 'commands',
  accountId,
  threads,
  selectedThread,
  theme,
  onClose,
  onOpenThread,
  onSelectNav,
  onSelectSplit,
  onCompose,
  onSync,
  onOrganize,
  onArchive,
  onTrash,
  onToggleStar,
  onToggleUnread,
  onSnooze,
  onToggleTheme,
  onOpenShortcuts,
  onInboxMutated,
}) => {
  const [mode, setMode] = useState<'commands' | 'ask'>(initialMode);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const [sessions, setSessions] = useState<AgentSession[]>(() => loadStoredSessions());
  const [activeSessionId, setActiveSessionId] = useState<string>(() => '');
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [openTraceIdx, setOpenTraceIdx] = useState<number | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const askFeedRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || sessions[0],
    [sessions, activeSessionId]
  );
  const exchanges = activeSession?.exchanges || [];

  // Persist non-loading sessions in localStorage
  useEffect(() => {
    try {
      const currentId = activeSession?.id;
      const toStore = sessions
        .filter((s) => s.exchanges.length > 0 || s.id === currentId)
        .slice(0, 25)
        .map((s) => ({
          ...s,
          exchanges: s.exchanges.map((ex) => ({ ...ex, loading: false })),
        }));
      window.localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(toStore));
    } catch {
      // ignore storage quota issues
    }
  }, [sessions, activeSession?.id]);

  const updateActiveSession = (updater: (prev: AgentSession) => AgentSession) => {
    setSessions((prev) =>
      prev.map((s) => (s.id === activeSession.id ? updater(s) : s))
    );
  };

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setQuery('');
    setActiveIdx(0);
    setSessionMenuOpen(false);
    setTimeout(() => inputRef.current?.focus(), 25);
  }, [open, initialMode]);

  useEffect(() => {
    if (mode !== 'ask') return;
    const el = askFeedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [mode, exchanges.length, asking]);

  const stopAgent = () => {
    abortRef.current?.abort();
    abortRef.current = null;
  };

  const handleNewChat = () => {
    if (asking) stopAgent();
    setSessionMenuOpen(false);
    setOpenTraceIdx(null);
    // Reuse current session if already empty
    if (activeSession && activeSession.exchanges.length === 0) {
      inputRef.current?.focus();
      return;
    }
    const fresh = createEmptySession();
    setSessions((prev) => [fresh, ...prev.filter((s) => s.exchanges.length > 0)].slice(0, 25));
    setActiveSessionId(fresh.id);
    setTimeout(() => inputRef.current?.focus(), 20);
  };

  const handleSelectSession = (sid: string) => {
    if (asking) stopAgent();
    setActiveSessionId(sid);
    setSessionMenuOpen(false);
    setOpenTraceIdx(null);
    setTimeout(() => inputRef.current?.focus(), 20);
  };

  const handleDeleteSession = (sid: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSessions((prev) => {
      const remaining = prev.filter((s) => s.id !== sid);
      if (remaining.length === 0) {
        const fresh = createEmptySession();
        setActiveSessionId(fresh.id);
        return [fresh];
      }
      if (sid === activeSessionId) {
        setActiveSessionId(remaining[0].id);
      }
      return remaining;
    });
  };

  const askQuestion = async (q: string) => {
    const clean = q.trim();
    if (!clean || !accountId || asking) return;
    setMode('ask');
    setSessionMenuOpen(false);
    setQuery('');
    setAsking(true);

    const targetSessionId = activeSession.id;
    // Build multi-turn memory ONLY from this active session's previous completed turns
    const historyTurns: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const ex of activeSession.exchanges) {
      if (!ex.result?.answer) continue;
      historyTurns.push({ role: 'user', content: ex.question });
      let assistantSummary = ex.result.answer;
      if (ex.result.proposal?.items?.length) {
        const itemNotes = ex.result.proposal.items
          .slice(0, 12)
          .map((it) => `${it.subject} [${it.selected ? 'selected' : 'kept'}] (id=${it.threadId})`)
          .join('; ');
        assistantSummary += `\n[Staged ${ex.result.proposal.action} proposal items: ${itemNotes}]`;
      }
      historyTurns.push({ role: 'assistant', content: assistantSummary });
    }

    const ac = new AbortController();
    abortRef.current = ac;
    const nowIso = new Date().toISOString();

    setSessions((prev) =>
      prev.map((s) =>
        s.id === targetSessionId
          ? {
              ...s,
              title: s.exchanges.length === 0 ? clean.slice(0, 42) : s.title,
              updatedAt: nowIso,
              exchanges: [...s.exchanges, { question: clean, loading: true, liveSteps: [] }],
            }
          : s
      )
    );

    try {
      const result = await api.runAgentStream({
        accountId,
        question: clean,
        history: historyTurns,
        signal: ac.signal,
        onStep: (ev) => {
          setSessions((prev) =>
            prev.map((s) =>
              s.id === targetSessionId
                ? {
                    ...s,
                    exchanges: s.exchanges.map((ex, i) =>
                      i === s.exchanges.length - 1 ? { ...ex, liveSteps: [...(ex.liveSteps || []), ev] } : ex
                    ),
                  }
                : s
            )
          );
        },
      });
      setSessions((prev) =>
        prev.map((s) =>
          s.id === targetSessionId
            ? {
                ...s,
                updatedAt: new Date().toISOString(),
                exchanges: s.exchanges.map((ex, i) =>
                  i === s.exchanges.length - 1
                    ? { question: clean, result, liveSteps: result.steps || ex.liveSteps }
                    : ex
                ),
              }
            : s
        )
      );
    } catch (err) {
      if (ac.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        setSessions((prev) =>
          prev.map((s) =>
            s.id === targetSessionId
              ? {
                  ...s,
                  exchanges: s.exchanges.map((ex, i) =>
                    i === s.exchanges.length - 1
                      ? {
                          ...ex,
                          loading: false,
                          result: {
                            answer: 'Stopped by user.',
                            citations: [],
                            steps: ex.liveSteps || [],
                            aborted: true,
                          },
                        }
                      : ex
                  ),
                }
              : s
          )
        );
      } else {
        setSessions((prev) =>
          prev.map((s) =>
            s.id === targetSessionId
              ? {
                  ...s,
                  exchanges: s.exchanges.map((ex, i) =>
                    i === s.exchanges.length - 1
                      ? { question: clean, error: err instanceof Error ? err.message : 'Agent request failed' }
                      : ex
                  ),
                }
              : s
          )
        );
      }
    } finally {
      abortRef.current = null;
      setAsking(false);
    }
  };

  const commands = useMemo<PaletteCommand[]>(() => {
    const list: PaletteCommand[] = [];
    const now = new Date();
    const laterToday = new Date(now.getTime() + 3 * 3600 * 1000).toISOString();
    const tomorrow = new Date(now);
    tomorrow.setDate(now.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    const tomorrowIso = tomorrow.toISOString();

    if (selectedThread) {
      list.push(
        {
          id: 'act-archive',
          section: 'Current email',
          label: selectedThread.isArchived ? 'Move back to Inbox' : 'Archive conversation',
          subtitle: selectedThread.subject,
          shortcut: ['E'],
          keywords: 'archive done complete clear',
          icon: <Archive size={14} />,
          run: () => {
            onArchive(selectedThread.id);
            onClose();
          },
        },
        {
          id: 'act-star',
          section: 'Current email',
          label: selectedThread.isStarred ? 'Remove star' : 'Star conversation',
          shortcut: ['S'],
          keywords: 'star favorite bookmark important',
          icon: <Star size={14} />,
          run: () => {
            onToggleStar(selectedThread.id);
            onClose();
          },
        },
        {
          id: 'act-unread',
          section: 'Current email',
          label: selectedThread.isUnread ? 'Mark as read' : 'Mark as unread',
          shortcut: ['U'],
          keywords: 'unread read mark',
          icon: selectedThread.isUnread ? <MailOpen size={14} /> : <Mail size={14} />,
          run: () => {
            onToggleUnread(selectedThread.id);
            onClose();
          },
        },
        {
          id: 'act-snooze-later',
          section: 'Current email',
          label: 'Snooze until later today (+3h)',
          shortcut: ['H'],
          keywords: 'snooze remind later today defer',
          icon: <Clock size={14} />,
          run: () => {
            onSnooze(selectedThread.id, laterToday);
            onClose();
          },
        },
        {
          id: 'act-snooze-tomorrow',
          section: 'Current email',
          label: 'Snooze until tomorrow 9:00 AM',
          keywords: 'snooze remind tomorrow morning',
          icon: <Clock size={14} />,
          run: () => {
            onSnooze(selectedThread.id, tomorrowIso);
            onClose();
          },
        },
        {
          id: 'act-trash',
          section: 'Current email',
          label: 'Move conversation to Trash',
          shortcut: ['#'],
          keywords: 'trash delete remove',
          icon: <Trash2 size={14} />,
          run: () => {
            onTrash(selectedThread.id);
            onClose();
          },
        }
      );
    }

    // Matching emails when typing
    const q = query.trim().toLowerCase();
    if (q.length > 0) {
      const matchedThreads = threads
        .filter((t) => {
          const hay = `${t.subject} ${t.snippet} ${t.aiSummary || ''} ${t.participants.map((p) => `${p.name} ${p.email}`).join(' ')}`.toLowerCase();
          return hay.includes(q);
        })
        .slice(0, 5);

      for (const t of matchedThreads) {
        list.push({
          id: `thr-${t.id}`,
          section: 'Emails',
          label: t.subject,
          subtitle: t.participants[0]?.name || t.participants[0]?.email || '',
          keywords: `${t.subject} ${t.snippet}`,
          icon: <Mail size={14} />,
          run: () => {
            onOpenThread(t.id);
            onClose();
          },
        });
      }
    }

    // Global Workspace & Navigation
    list.push(
      {
        id: 'ws-compose',
        section: 'Workspace',
        label: 'Compose new email',
        shortcut: ['C'],
        keywords: 'compose new write send email draft',
        icon: <PenSquare size={14} />,
        run: () => {
          onCompose();
          onClose();
        },
      },
      {
        id: 'ws-sync',
        section: 'Workspace',
        label: 'Sync mail now',
        keywords: 'sync refresh fetch check mail',
        icon: <RefreshCw size={14} />,
        run: () => {
          onSync();
          onClose();
        },
      },
      {
        id: 'ws-organize',
        section: 'Workspace',
        label: 'Organize inbox with AI',
        keywords: 'organize triage sort ai',
        icon: <Layers size={14} />,
        run: () => {
          onOrganize();
          onClose();
        },
      },
      {
        id: 'ws-theme',
        section: 'Workspace',
        label: theme === 'dark' ? 'Switch to Light mode' : 'Switch to Dark mode',
        keywords: 'theme dark light appearance mode',
        icon: theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />,
        run: () => {
          onToggleTheme();
          onClose();
        },
      },
      {
        id: 'ws-shortcuts',
        section: 'Workspace',
        label: 'Keyboard shortcuts',
        shortcut: ['?'],
        keywords: 'shortcuts keys hotkeys help',
        icon: <Keyboard size={14} />,
        run: () => {
          onOpenShortcuts();
          onClose();
        },
      },
      {
        id: 'go-today',
        section: 'Go to',
        label: 'Go to Today briefing',
        shortcut: ['G', 'T'],
        keywords: 'today briefing home overview',
        icon: <Sun size={14} />,
        run: () => {
          onSelectNav('today');
          onClose();
        },
      },
      {
        id: 'go-inbox',
        section: 'Go to',
        label: 'Go to Inbox (All)',
        shortcut: ['G', 'I'],
        keywords: 'inbox all mail',
        icon: <Inbox size={14} />,
        run: () => {
          onSelectNav('inbox');
          onSelectSplit('all');
          onClose();
        },
      },
      {
        id: 'go-priority',
        section: 'Go to',
        label: 'Go to Priority split',
        keywords: 'priority urgent important inbox',
        icon: <Inbox size={14} />,
        run: () => {
          onSelectNav('inbox');
          onSelectSplit('priority');
          onClose();
        },
      },
      {
        id: 'go-waiting',
        section: 'Go to',
        label: 'Go to Waiting split',
        keywords: 'waiting followup reply',
        icon: <Clock size={14} />,
        run: () => {
          onSelectNav('inbox');
          onSelectSplit('waiting');
          onClose();
        },
      },
      {
        id: 'go-sent',
        section: 'Go to',
        label: 'Go to Sent',
        keywords: 'sent outbox emails I sent 已发送',
        icon: <Send size={14} />,
        run: () => {
          onSelectNav('sent');
          onClose();
        },
      },
      {
        id: 'go-drafts',
        section: 'Go to',
        label: 'Go to Drafts',
        shortcut: ['G', 'D'],
        keywords: 'drafts ready replies',
        icon: <FileEdit size={14} />,
        run: () => {
          onSelectNav('drafts');
          onClose();
        },
      },
      {
        id: 'go-snoozed',
        section: 'Go to',
        label: 'Go to Snoozed',
        shortcut: ['G', 'S'],
        keywords: 'snoozed deferred later',
        icon: <Clock size={14} />,
        run: () => {
          onSelectNav('snoozed');
          onClose();
        },
      },
      {
        id: 'go-expenses',
        section: 'Go to',
        label: 'Go to Expenses & Invoices',
        shortcut: ['G', 'X'],
        keywords: 'expenses invoices receipts reimbursement finance 报销 发票',
        icon: <Receipt size={14} />,
        run: () => {
          onSelectNav('expenses');
          onClose();
        },
      },
      {
        id: 'go-rules',
        section: 'Go to',
        label: 'Go to AI Rules',
        shortcut: ['G', 'R'],
        keywords: 'rules filters automation',
        icon: <SlidersHorizontal size={14} />,
        run: () => {
          onSelectNav('rules');
          onClose();
        },
      },
      {
        id: 'go-settings',
        section: 'Go to',
        label: 'Go to Settings & Calendar',
        keywords: 'settings preferences calendar oauth ai model',
        icon: <Settings size={14} />,
        run: () => {
          onSelectNav('settings');
          onClose();
        },
      }
    );

    const filtered = q
      ? list.filter((c) => {
          if (c.section === 'Emails') return true;
          return `${c.label} ${c.subtitle || ''} ${c.keywords}`.toLowerCase().includes(q);
        })
      : list;

    if (q) {
      filtered.push({
        id: 'ask-ai-query',
        section: 'Ask AI',
        label: `Ask AI: “${query.trim()}”`,
        subtitle: 'Search & reason across all emails with citations',
        shortcut: ['Tab'],
        keywords: q,
        icon: <MessageSquareText size={14} style={{ color: 'var(--state-info)' }} />,
        run: () => void askQuestion(query),
      });
    }

    return filtered;
  }, [
    selectedThread,
    threads,
    query,
    theme,
    onArchive,
    onClose,
    onToggleStar,
    onToggleUnread,
    onSnooze,
    onTrash,
    onOpenThread,
    onCompose,
    onSync,
    onOrganize,
    onToggleTheme,
    onOpenShortcuts,
    onSelectNav,
    onSelectSplit,
  ]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query, mode]);

  if (!open) return null;

  const groupedSections: Array<{ section: PaletteCommand['section']; items: Array<{ cmd: PaletteCommand; flatIdx: number }> }> = [];
  commands.forEach((cmd, flatIdx) => {
    let bucket = groupedSections.find((g) => g.section === cmd.section);
    if (!bucket) {
      bucket = { section: cmd.section, items: [] };
      groupedSections.push(bucket);
    }
    bucket.items.push({ cmd, flatIdx });
  });

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      setMode((m) => (m === 'commands' ? 'ask' : 'commands'));
      return;
    }
    if (mode === 'commands') {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((i) => Math.min(commands.length - 1, i + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => Math.max(0, i - 1));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const chosen = commands[activeIdx];
        if (chosen) chosen.run();
      }
    } else if (e.key === 'Enter' && query.trim()) {
      e.preventDefault();
      void askQuestion(query);
    }
  };

  return (
    <div
      className="modal-overlay instant"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{ alignItems: 'flex-start', paddingTop: '10vh' }}
    >
      <div
        className="modal-panel"
        style={{
          maxWidth: 620,
          width: '94vw',
          maxHeight: '76vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Top Spotlight Input + Mode Switch */}
        <div
          style={{
            padding: '11px 14px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
          }}
        >
          {mode === 'commands' ? (
            <Search size={15} style={{ color: 'var(--icon-secondary)', flexShrink: 0 }} />
          ) : (
            <MessageSquareText size={15} style={{ color: 'var(--state-info)', flexShrink: 0 }} />
          )}
          <input
            ref={inputRef}
            className="spotlight-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              mode === 'commands'
                ? 'Type a command, jump to an email, or press Tab to Ask AI…'
                : 'Ask anything across your inbox (e.g. “What needs my reply?”)…'
            }
            style={{
              flex: 1,
              minWidth: 0,
              border: 'none',
              outline: 'none',
              background: 'transparent',
              fontSize: 14,
              lineHeight: '20px',
              color: 'var(--text-primary)',
            }}
          />
          <div className="segment-control" style={{ padding: 2 }}>
            <button
              type="button"
              className={`segment-item ${mode === 'commands' ? 'selected' : ''}`}
              style={{ height: 24, padding: '0 9px', fontSize: 11.5 }}
              onClick={() => {
                setMode('commands');
                inputRef.current?.focus();
              }}
            >
              Commands
            </button>
            <button
              type="button"
              className={`segment-item ${mode === 'ask' ? 'selected' : ''}`}
              style={{ height: 24, padding: '0 9px', fontSize: 11.5 }}
              onClick={() => {
                setMode('ask');
                inputRef.current?.focus();
              }}
            >
              Ask AI
            </button>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </div>

        {/* Body */}
        {mode === 'commands' ? (
          <div ref={listRef} style={{ flex: 1, overflowY: 'auto', padding: '8px 8px 10px 8px' }}>
            {groupedSections.map((group) => (
              <div key={group.section} style={{ marginBottom: 8 }}>
                <div
                  style={{
                    padding: '5px 10px 3px 10px',
                    fontSize: 10.5,
                    fontWeight: 600,
                    letterSpacing: '0.05em',
                    textTransform: 'uppercase',
                    color: 'var(--text-tertiary)',
                  }}
                >
                  {group.section}
                </div>
                {group.items.map(({ cmd, flatIdx }) => {
                  const active = flatIdx === activeIdx;
                  return (
                    <button
                      key={cmd.id}
                      type="button"
                      onMouseEnter={() => setActiveIdx(flatIdx)}
                      onClick={() => cmd.run()}
                      style={{
                        width: '100%',
                        border: 'none',
                        borderRadius: 'var(--radius-8)',
                        padding: '7px 10px',
                        background: active ? 'var(--fill-hover)' : 'transparent',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                        <span style={{ color: 'var(--icon-secondary)', display: 'inline-flex', flexShrink: 0 }}>
                          {cmd.icon}
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              font: 'var(--Body2)',
                              fontWeight: active ? 500 : 400,
                              color: 'var(--text-primary)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {cmd.label}
                          </div>
                          {cmd.subtitle && (
                            <div
                              style={{
                                font: 'var(--Label-regular)',
                                color: 'var(--text-tertiary)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {cmd.subtitle}
                            </div>
                          )}
                        </div>
                      </div>
                      {cmd.shortcut && (
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0 }}>
                          {cmd.shortcut.map((k) => (
                            <kbd
                              key={k}
                              style={{
                                minWidth: 20,
                                height: 20,
                                padding: '0 5px',
                                borderRadius: 5,
                                border: '1px solid var(--border-default)',
                                background: 'var(--fill-control-surface)',
                                fontSize: 10.5,
                                fontFamily: 'var(--font-family-code)',
                                color: 'var(--text-secondary)',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              {k}
                            </kbd>
                          ))}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        ) : (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 360 }}>
            {/* Session Switcher & New Chat Bar */}
            <div
              style={{
                position: 'relative',
                padding: '6px 14px',
                borderBottom: '1px solid var(--border-subtle)',
                background: 'var(--fill-bg)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexShrink: 0,
              }}
            >
              <button
                type="button"
                onClick={() => setSessionMenuOpen((v) => !v)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  maxWidth: '70%',
                  height: 26,
                  padding: '0 9px',
                  borderRadius: 'var(--radius-8)',
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--fill-container)',
                  color: 'var(--text-primary)',
                  fontSize: 12,
                  fontWeight: 540,
                  cursor: 'pointer',
                }}
              >
                <History size={12} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {activeSession?.title || 'New chat'}
                </span>
                {sessions.filter((s) => s.exchanges.length > 0).length > 0 && (
                  <span style={{ fontSize: 11, color: 'var(--text-tertiary)', flexShrink: 0 }}>
                    ({sessions.filter((s) => s.exchanges.length > 0).length})
                  </span>
                )}
                <ChevronDown size={12} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
              </button>

              <button
                type="button"
                className="btn btn-outline btn-xs"
                style={{ height: 26, gap: 4 }}
                onClick={handleNewChat}
              >
                <Plus size={12} />
                <span>New chat</span>
              </button>

              {sessionMenuOpen && (
                <div
                  style={{
                    position: 'absolute',
                    top: 36,
                    left: 14,
                    width: 340,
                    maxWidth: 'calc(100% - 28px)',
                    maxHeight: 260,
                    overflowY: 'auto',
                    background: 'var(--fill-popover)',
                    border: '1px solid var(--border-default)',
                    borderRadius: 'var(--radius-10)',
                    boxShadow: 'var(--shadow-dropdown)',
                    padding: 6,
                    zIndex: 20,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                  }}
                >
                  <div
                    style={{
                      padding: '4px 8px',
                      fontSize: 10.5,
                      fontWeight: 620,
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                      color: 'var(--text-tertiary)',
                    }}
                  >
                    Agent sessions
                  </div>
                  {sessions.map((s) => {
                    const isCurrent = s.id === activeSession.id;
                    return (
                      <div
                        key={s.id}
                        onClick={() => handleSelectSession(s.id)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '7px 8px',
                          borderRadius: 'var(--radius-8)',
                          background: isCurrent ? 'var(--blue-10)' : 'transparent',
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div
                            style={{
                              fontSize: 12.5,
                              fontWeight: isCurrent ? 600 : 500,
                              color: isCurrent ? 'var(--blue)' : 'var(--text-primary)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {s.title}
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                            {s.exchanges.length} turn{s.exchanges.length === 1 ? '' : 's'} · {formatSessionTime(s.updatedAt)}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="icon-btn"
                          style={{ width: 22, height: 22 }}
                          title="Delete session"
                          onClick={(e) => handleDeleteSession(s.id, e)}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div
              ref={askFeedRef}
              style={{ flex: 1, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}
            >
            {exchanges.length === 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ font: 'var(--Body2)', color: 'var(--text-secondary)' }}>
                  Ask anything across your emails. Every answer cites exact source conversations.
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {STARTER_QUESTIONS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => void askQuestion(q)}
                      style={{
                        textAlign: 'left',
                        padding: '9px 12px',
                        borderRadius: 'var(--radius-10)',
                        border: '1px solid var(--border-subtle)',
                        background: 'var(--fill-bg)',
                        color: 'var(--text-primary)',
                        font: 'var(--Body2)',
                        cursor: 'pointer',
                      }}
                    >
                      “{q}”
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              exchanges.map((ex, i) => (
                <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div
                    style={{
                      alignSelf: 'flex-end',
                      background: 'var(--fill-primary)',
                      color: 'var(--text-primary-inverse)',
                      padding: '8px 12px',
                      borderRadius: 'var(--radius-12)',
                      font: 'var(--Body2)',
                      maxWidth: '85%',
                    }}
                  >
                    {ex.question}
                  </div>

                  {ex.loading && (
                    <div
                      style={{
                        background: 'var(--fill-bg)',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: 'var(--radius-10)',
                        padding: '10px 12px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-secondary)', font: 'var(--Body2)' }}>
                          <Loader2 size={14} className="spin" style={{ color: 'var(--blue)' }} />
                          <span>
                            {ex.liveSteps && ex.liveSteps.length > 0
                              ? `Step ${ex.liveSteps[ex.liveSteps.length - 1].step}/${ex.liveSteps[ex.liveSteps.length - 1].maxSteps} · ${ex.liveSteps[ex.liveSteps.length - 1].label}`
                              : 'Agent thinking…'}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn btn-outline btn-xs"
                          style={{ height: 24, gap: 4, color: 'var(--state-error)' }}
                          onClick={stopAgent}
                        >
                          <Square size={10} fill="currentColor" />
                          <span>Stop</span>
                        </button>
                      </div>
                      {ex.liveSteps && ex.liveSteps.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, paddingLeft: 22 }}>
                          {ex.liveSteps.slice(-4).map((st, sIdx) => (
                            <div key={`${st.step}-${sIdx}`} style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                              #{st.step} {st.tool ? `[${st.tool}] ` : ''}
                              {st.summary || st.label}
                              {st.ms ? ` (${(st.ms / 1000).toFixed(1)}s)` : ''}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {ex.error && (
                    <div style={{ color: 'var(--state-error)', font: 'var(--Body2)' }}>{ex.error}</div>
                  )}

                  {ex.result && (
                    <div
                      style={{
                        background: 'var(--fill-bg)',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: 'var(--radius-12)',
                        padding: '12px 14px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                      }}
                    >
                      {ex.result.steps && ex.result.steps.filter((s) => s.phase === 'tool').length > 0 && (
                        <div>
                          <button
                            type="button"
                            onClick={() => setOpenTraceIdx((cur) => (cur === i ? null : i))}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5,
                              background: 'var(--fill-container)',
                              border: '1px solid var(--border-subtle)',
                              borderRadius: 99,
                              padding: '2px 9px',
                              fontSize: 11,
                              color: 'var(--text-tertiary)',
                              cursor: 'pointer',
                            }}
                          >
                            <span>
                              Agent · {ex.result.steps.filter((s) => s.phase === 'tool').length} tool step
                              {ex.result.steps.filter((s) => s.phase === 'tool').length === 1 ? '' : 's'}
                            </span>
                            {openTraceIdx === i ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                          </button>
                          {openTraceIdx === i && (
                            <div
                              style={{
                                marginTop: 6,
                                padding: '7px 10px',
                                borderRadius: 8,
                                background: 'var(--fill-container)',
                                border: '1px solid var(--border-subtle)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 4,
                              }}
                            >
                              {ex.result.steps
                                .filter((s) => s.phase === 'tool')
                                .map((st, sIdx) => (
                                  <div key={`${st.step}-${sIdx}`} style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                                    <code style={{ color: 'var(--blue)', fontSize: 10.5 }}>
                                      #{st.step} {st.tool}
                                    </code>{' '}
                                    — {st.summary || st.label}
                                    {st.ms ? ` (${(st.ms / 1000).toFixed(1)}s)` : ''}
                                  </div>
                                ))}
                            </div>
                          )}
                        </div>
                      )}

                      <MarkdownText
                        content={ex.result.answer}
                        onCitationClick={(refIdx) => {
                          const match = ex.result?.citations.find((c) => c.refIndex === refIdx);
                          if (match) {
                            onOpenThread(match.threadId);
                            onClose();
                          }
                        }}
                      />

                      {ex.result.proposal && ex.result.proposal.items.length > 0 && (
                        <AgentProposalCard
                          proposal={ex.result.proposal}
                          onOpenThread={(tid) => {
                            onOpenThread(tid);
                            onClose();
                          }}
                          onInboxMutated={onInboxMutated}
                        />
                      )}

                      {ex.result.action && (
                        <div
                          style={{
                            padding: '10px 12px',
                            borderRadius: 'var(--radius-10)',
                            border: `1px solid ${
                              ex.result.action.type === 'setup_channel' || !ex.result.action.ok
                                ? 'var(--orange-20)'
                                : ex.result.action.type === 'create_rule'
                                  ? 'var(--blue-20)'
                                  : 'var(--green-20)'
                            }`,
                            background:
                              ex.result.action.type === 'setup_channel' || !ex.result.action.ok
                                ? 'var(--orange-05)'
                                : ex.result.action.type === 'create_rule'
                                  ? 'var(--blue-05)'
                                  : 'var(--green-05)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600 }}>
                              {ex.result.action.type === 'setup_channel' || !ex.result.action.ok ? (
                                <AlertCircle size={13} style={{ color: 'var(--orange)' }} />
                              ) : ex.result.action.type === 'create_rule' ? (
                                <BellRing size={13} style={{ color: 'var(--blue)' }} />
                              ) : (
                                <CheckCircle2 size={13} style={{ color: 'var(--green)' }} />
                              )}
                              <span style={{ color: 'var(--text-primary)' }}>
                                {ex.result.action.type === 'send_message' &&
                                  (ex.result.action.ok
                                    ? `Sent to ${ex.result.action.channelName || 'IM channel'}`
                                    : `Delivery failed`)}
                                {ex.result.action.type === 'send_brief' &&
                                  (ex.result.action.ok
                                    ? `Daily Brief delivered to ${ex.result.action.channelName || 'IM channel'}`
                                    : `Brief delivery failed`)}
                                {ex.result.action.type === 'create_rule' &&
                                  `Automation rule active · ${ex.result.action.ruleName || 'Notify rule'}`}
                                {ex.result.action.type === 'setup_channel' &&
                                  (ex.result.action.error || 'Connect an IM channel to enable sending')}
                              </span>
                            </div>
                            {ex.result.action.provider && (
                              <span className="pill pill-neutral" style={{ fontSize: 10.5, textTransform: 'uppercase' }}>
                                {ex.result.action.provider}
                              </span>
                            )}
                          </div>

                          {ex.result.action.instruction && (
                            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                              Trigger: {ex.result.action.instruction}
                            </div>
                          )}

                          {ex.result.action.error && ex.result.action.type === 'create_rule' && (
                            <div style={{ fontSize: 11.5, color: 'var(--orange)' }}>{ex.result.action.error}</div>
                          )}

                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            {(ex.result.action.type === 'setup_channel' ||
                              (ex.result.action.type === 'create_rule' && ex.result.action.error)) && (
                              <button
                                type="button"
                                className="btn btn-solid btn-xs"
                                onClick={() => {
                                  onSelectNav('settings');
                                  onClose();
                                }}
                              >
                                <Settings size={11} />
                                <span>Open Autopilot Channels</span>
                              </button>
                            )}
                            {ex.result.action.type === 'create_rule' && (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-outline btn-xs"
                                  onClick={() => {
                                    onSelectNav('rules');
                                    onClose();
                                  }}
                                >
                                  <SlidersHorizontal size={11} />
                                  <span>View in Rules</span>
                                </button>
                                {ex.result.action.ruleId && (
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-xs"
                                    style={{ color: 'var(--state-error)' }}
                                    onClick={async () => {
                                      const rid = ex.result?.action?.ruleId;
                                      if (!rid) return;
                                      await api.deleteRule(rid).catch(() => {});
                                      updateActiveSession((sess) => ({
                                        ...sess,
                                        exchanges: sess.exchanges.map((item, idx) =>
                                          idx === i && item.result
                                            ? {
                                                ...item,
                                                result: {
                                                  ...item.result,
                                                  answer: 'Rule removed.',
                                                  action: null,
                                                },
                                              }
                                            : item
                                        ),
                                      }));
                                    }}
                                  >
                                    <Trash2 size={11} />
                                    <span>Undo</span>
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      )}
                      {ex.result.citations.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, paddingTop: 6, borderTop: '1px solid var(--border-subtle)' }}>
                          <div style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>Sources</div>
                          {ex.result.citations.map((c) => (
                            <button
                              key={`${c.threadId}-${c.refIndex}`}
                              type="button"
                              onClick={() => {
                                onOpenThread(c.threadId);
                                onClose();
                              }}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                                padding: '6px 10px',
                                borderRadius: 'var(--radius-8)',
                                border: '1px solid var(--border-subtle)',
                                background: 'var(--fill-control-surface)',
                                cursor: 'pointer',
                                textAlign: 'left',
                              }}
                            >
                              <div style={{ minWidth: 0 }}>
                                <div style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  [{c.refIndex}] {c.subject}
                                </div>
                                <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {c.fromName}
                                </div>
                              </div>
                              <ArrowUpRight size={13} style={{ color: 'var(--icon-secondary)', flexShrink: 0 }} />
                            </button>
                          ))}
                        </div>
                      )}
                      {ex.result.usedMemories && ex.result.usedMemories.length > 0 && (
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 5,
                            paddingTop: 6,
                            borderTop: '1px solid var(--border-subtle)',
                          }}
                        >
                          <div
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              font: 'var(--Label-Emphasized)',
                              color: 'var(--text-tertiary)',
                            }}
                          >
                            <Brain size={11.5} />
                            <span>Memory ({ex.result.usedMemories.length})</span>
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                            {ex.result.usedMemories.map((m) => (
                              <span
                                key={m.id}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 5,
                                  padding: '3px 7px',
                                  borderRadius: 'var(--radius-6)',
                                  border: '1px solid var(--border-subtle)',
                                  background: 'var(--fill-bg)',
                                  fontSize: 11.5,
                                  color: 'var(--text-secondary)',
                                  maxWidth: '100%',
                                }}
                              >
                                <span
                                  style={{
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                    maxWidth: 320,
                                  }}
                                  title={m.content}
                                >
                                  {m.scopeKey ? `${m.scopeKey}: ` : ''}
                                  {m.content}
                                </span>
                                <button
                                  type="button"
                                  title="Delete memory (won’t be re-learned)"
                                  style={{
                                    border: 'none',
                                    background: 'transparent',
                                    padding: 0,
                                    cursor: 'pointer',
                                    color: 'var(--text-tertiary)',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                  }}
                                  onClick={async () => {
                                    setSessions((prev) =>
                                      prev.map((sess) => ({
                                        ...sess,
                                        exchanges: sess.exchanges.map((item) =>
                                          item.result?.usedMemories
                                            ? {
                                                ...item,
                                                result: {
                                                  ...item.result,
                                                  usedMemories: item.result.usedMemories.filter((x) => x.id !== m.id),
                                                },
                                              }
                                            : item
                                        ),
                                      }))
                                    );
                                    try {
                                      await api.deleteMemory(m.id);
                                    } catch {
                                      // ignore
                                    }
                                  }}
                                >
                                  <X size={11} />
                                </button>
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}
            </div>
          </div>
        )}

        {/* Footer Hints */}
        <div
          style={{
            padding: '8px 14px',
            borderTop: '1px solid var(--border-subtle)',
            background: 'var(--fill-bg)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            font: 'var(--Label-regular)',
            color: 'var(--text-tertiary)',
            fontSize: 11,
          }}
        >
          <span>↑↓ Navigate · ↵ Run · Tab Switch Commands / Ask AI</span>
          {mode === 'ask' && query.trim() ? (
            <button
              type="button"
              className="btn btn-solid btn-xs"
              style={{ height: 22 }}
              disabled={asking}
              onClick={() => void askQuestion(query)}
            >
              <Send size={10} />
              <span>Ask</span>
            </button>
          ) : (
            <span>Esc to close</span>
          )}
        </div>
      </div>
    </div>
  );
};
