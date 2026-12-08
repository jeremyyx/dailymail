import React from 'react';
import {
  Clock,
  FileEdit,
  Inbox,
  Layers,
  PanelLeft,
  PenSquare,
  Plus,
  RefreshCw,
  Send,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Sun,
} from 'lucide-react';
import type { MailAccount, NavSection, OrganizeStatus, ThreadCounts } from '../types';

interface Props {
  collapsed: boolean;
  onToggleCollapse: () => void;
  activeNav: NavSection;
  onSelectNav: (nav: NavSection) => void;
  counts: ThreadCounts;
  accounts: MailAccount[];
  activeAccountId: string | null;
  onSelectAccount: (id: string) => void;
  onOpenConnect: () => void;
  onOpenCompose: () => void;
  onOpenAsk: () => void;
  onSync: () => void;
  syncing: boolean;
  organizeStatus: OrganizeStatus | null;
}

export const Sidebar: React.FC<Props> = ({
  collapsed,
  onToggleCollapse,
  activeNav,
  onSelectNav,
  counts,
  accounts,
  activeAccountId,
  onSelectAccount,
  onOpenConnect,
  onOpenCompose,
  onOpenAsk,
  onSync,
  syncing,
  organizeStatus,
}) => {
  const navItems: Array<{
    id: NavSection;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    badgeAccent?: boolean;
  }> = [
    {
      id: 'today',
      label: 'Today',
      icon: <Sun size={16} strokeWidth={1.85} />,
      badge: counts.priority > 0 ? counts.priority : undefined,
      badgeAccent: true,
    },
    {
      id: 'inbox',
      label: 'Inbox',
      icon: <Inbox size={16} strokeWidth={1.85} />,
      badge: counts.all > 0 ? counts.all : undefined,
    },
    {
      id: 'drafts',
      label: 'Drafts',
      icon: <FileEdit size={16} strokeWidth={1.85} />,
      badge: counts.drafts > 0 ? counts.drafts : undefined,
      badgeAccent: counts.drafts > 0,
    },
    {
      id: 'snoozed',
      label: 'Snoozed',
      icon: <Clock size={16} strokeWidth={1.85} />,
      badge: counts.snoozed > 0 ? counts.snoozed : undefined,
    },
    {
      id: 'scheduled',
      label: 'Scheduled',
      icon: <Send size={16} strokeWidth={1.85} />,
      badge: counts.scheduled > 0 ? counts.scheduled : undefined,
    },
    {
      id: 'rules',
      label: 'Rules',
      icon: <SlidersHorizontal size={16} strokeWidth={1.85} />,
    },
  ];

  return (
    <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`}>
      {/* Header: Brand + collapse */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: collapsed ? 'center' : 'space-between',
          height: 36,
          padding: collapsed ? 0 : '0 6px 0 8px',
          marginBottom: 10,
        }}
      >
        {!collapsed && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <img src="/tiiny-logo.png" alt="Tiiny" className="tiiny-wordmark" />
            <span
              style={{
                font: 'var(--Title2-Emphasized)',
                color: 'var(--text-secondary)',
                letterSpacing: '-0.01em',
              }}
            >
              Mail
            </span>
          </div>
        )}
        <button
          className="icon-btn"
          onClick={onToggleCollapse}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label="Toggle sidebar"
        >
          <PanelLeft size={16} strokeWidth={1.75} />
        </button>
      </div>

      {/* Compose + Ask Inbox quick actions */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 14 }}>
        <button
          className="btn btn-solid btn-sm"
          onClick={onOpenCompose}
          style={{
            width: '100%',
            height: 36,
            borderRadius: 'var(--radius-12)',
            justifyContent: collapsed ? 'center' : 'flex-start',
            padding: collapsed ? 0 : '0 12px',
          }}
          title="Compose new email"
        >
          <PenSquare size={15} strokeWidth={1.9} />
          {!collapsed && <span>Compose</span>}
        </button>

        <button
          className="btn btn-outline btn-sm"
          onClick={onOpenAsk}
          style={{
            width: '100%',
            height: 32,
            borderRadius: 'var(--radius-10)',
            background: 'var(--fill-control-surface)',
            justifyContent: collapsed ? 'center' : 'space-between',
            padding: collapsed ? 0 : '0 10px',
            color: 'var(--text-secondary)',
          }}
          title="Ask your inbox (Cmd+K)"
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Sparkles size={14} strokeWidth={1.9} style={{ color: 'var(--icon-emphasis)' }} />
            {!collapsed && <span style={{ color: 'var(--text-primary)' }}>Ask Inbox</span>}
          </span>
          {!collapsed && (
            <kbd
              style={{
                font: 'var(--Label-regular)',
                color: 'var(--text-tertiary)',
                fontFamily: 'var(--font-family-code)',
                fontSize: 11,
              }}
            >
              ⌘K
            </kbd>
          )}
        </button>
      </div>

      {/* Primary navigation */}
      <nav style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {navItems.map((item) => {
          const isSelected = activeNav === item.id;
          return (
            <button
              key={item.id}
              className={`nav-row ${isSelected ? 'selected' : ''}`}
              onClick={() => onSelectNav(item.id)}
              title={collapsed ? item.label : undefined}
              style={collapsed ? { justifyContent: 'center', padding: 0 } : undefined}
            >
              <span className="nav-icon-frame">{item.icon}</span>
              {!collapsed && (
                <>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.label}
                  </span>
                  {item.badge !== undefined && (
                    <span className={`nav-badge ${item.badgeAccent ? 'accent' : ''}`}>{item.badge}</span>
                  )}
                </>
              )}
            </button>
          );
        })}
      </nav>

      {/* Organizing indicator */}
      {organizeStatus?.running && !collapsed && (
        <div
          style={{
            marginTop: 14,
            padding: '10px 12px',
            borderRadius: 'var(--radius-12)',
            background: 'var(--fill-control-surface)',
            border: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, font: 'var(--Label-Emphasized)', color: 'var(--state-info)' }}>
            <RefreshCw size={12} className="spin" />
            <span>
              Organizing… {organizeStatus.completed}/{organizeStatus.total}
            </span>
          </div>
          <div
            style={{
              height: 3,
              borderRadius: 99,
              background: 'var(--fill-hover)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                height: '100%',
                width: `${organizeStatus.total > 0 ? Math.round((organizeStatus.completed / organizeStatus.total) * 100) : 15}%`,
                background: 'var(--state-info)',
                transition: 'width 260ms ease',
              }}
            />
          </div>
        </div>
      )}

      {/* Spacer */}
      <div style={{ flex: 1 }} />

      {/* Connected Mailboxes */}
      {!collapsed && accounts.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '0 8px 6px 8px',
            }}
          >
            <span style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>Mailboxes</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
              <button
                className="icon-btn"
                style={{ width: 22, height: 22 }}
                onClick={onSync}
                title="Sync inbox"
                disabled={syncing}
              >
                <RefreshCw size={12} className={syncing ? 'spin' : ''} />
              </button>
              <button
                className="icon-btn"
                style={{ width: 22, height: 22 }}
                onClick={onOpenConnect}
                title="Connect another email account"
              >
                <Plus size={13} />
              </button>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {accounts.length > 1 && (
              <button
                onClick={() => onSelectAccount('all')}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '6px 8px',
                  borderRadius: 'var(--radius-10)',
                  border: 'none',
                  background: activeAccountId === 'all' ? 'var(--fill-hover)' : 'transparent',
                  cursor: 'pointer',
                  textAlign: 'left',
                  width: '100%',
                }}
              >
                <span
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: 'var(--radius-full)',
                    background: activeAccountId === 'all' ? 'var(--fill-primary)' : 'var(--border-default)',
                    color: activeAccountId === 'all' ? 'var(--text-primary-inverse)' : 'var(--text-primary)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <Layers size={12} />
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-primary)' }}>All inboxes</div>
                  <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
                    {accounts.length} mailboxes
                  </div>
                </div>
              </button>
            )}
            {accounts.map((acc) => {
              const isSelected = acc.id === activeAccountId;
              const initial = (acc.name || acc.email).slice(0, 1).toUpperCase();
              return (
                <button
                  key={acc.id}
                  onClick={() => onSelectAccount(acc.id)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '6px 8px',
                    borderRadius: 'var(--radius-10)',
                    border: 'none',
                    background: isSelected ? 'var(--fill-hover)' : 'transparent',
                    cursor: 'pointer',
                    textAlign: 'left',
                    width: '100%',
                  }}
                >
                  <span
                    style={{
                      width: 24,
                      height: 24,
                      borderRadius: 'var(--radius-full)',
                      background: isSelected ? 'var(--fill-primary)' : 'var(--border-default)',
                      color: isSelected ? 'var(--text-primary-inverse)' : 'var(--text-primary)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      font: 'var(--Label-Emphasized)',
                      flexShrink: 0,
                    }}
                  >
                    {initial}
                  </span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        font: 'var(--Label-Emphasized)',
                        color: 'var(--text-primary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {acc.name || acc.email}
                    </div>
                    <div
                      style={{
                        font: 'var(--Label-regular)',
                        color: 'var(--text-tertiary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {acc.email}
                    </div>
                  </div>
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 99,
                      background: acc.syncStatus === 'error' ? 'var(--state-error)' : 'var(--state-success)',
                      flexShrink: 0,
                    }}
                    title={acc.syncStatus === 'error' ? acc.syncError || 'Sync error' : 'Connected'}
                  />
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Bottom Settings row */}
      <button
        className={`nav-row ${activeNav === 'settings' ? 'selected' : ''}`}
        onClick={() => onSelectNav('settings')}
        title={collapsed ? 'Settings' : undefined}
        style={collapsed ? { justifyContent: 'center', padding: 0 } : undefined}
      >
        <span className="nav-icon-frame">
          <Settings size={16} strokeWidth={1.85} />
        </span>
        {!collapsed && <span>Settings</span>}
      </button>
    </aside>
  );
};
