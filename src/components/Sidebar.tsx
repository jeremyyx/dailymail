import React, { useState } from 'react';
import {
  CalendarClock,
  Clock,
  FileEdit,
  Inbox,
  Keyboard,
  Layers,
  PanelLeft,
  PenSquare,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  Send,
  Settings,
  SlidersHorizontal,
  Sun,
  Tag,
  X,
} from 'lucide-react';
import type { MailAccount, NavSection, OrganizeStatus, ThreadCounts, ThreadLabel } from '../types';
import { getAccountColor } from '../utils/accountIdentity';
import { BrandMark } from './BrandMark';

const LABEL_COLORS = ['#0088FF', '#12B76A', '#FF8D28', '#A855F7', '#F04438', '#0EA5E9'];

interface Props {
  collapsed: boolean;
  onToggleCollapse: () => void;
  activeNav: NavSection;
  onSelectNav: (nav: NavSection) => void;
  counts: ThreadCounts;
  labels: ThreadLabel[];
  activeLabelId: string | null;
  onSelectLabel: (labelId: string | null) => void;
  onCreateLabel: (name: string, color: string) => Promise<void>;
  onDeleteLabel: (id: string) => Promise<void>;
  accounts: MailAccount[];
  activeAccountId: string | null;
  onSelectAccount: (id: string) => void;
  onOpenConnect: () => void;
  onOpenCompose: () => void;
  onOpenAsk: () => void;
  onOpenShortcuts: () => void;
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
  labels,
  activeLabelId,
  onSelectLabel,
  onCreateLabel,
  onDeleteLabel,
  accounts,
  activeAccountId,
  onSelectAccount,
  onOpenConnect,
  onOpenCompose,
  onOpenAsk,
  onOpenShortcuts,
  onSync,
  syncing,
  organizeStatus,
}) => {
  const [addingLabel, setAddingLabel] = useState(false);
  const [newLabelName, setNewLabelName] = useState('');
  const [newLabelColor, setNewLabelColor] = useState(LABEL_COLORS[0]);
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
      id: 'sent',
      label: 'Sent',
      icon: <Send size={16} strokeWidth={1.85} />,
      badge: counts.sent && counts.sent > 0 ? counts.sent : undefined,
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
      icon: <CalendarClock size={16} strokeWidth={1.85} />,
      badge: counts.scheduled > 0 ? counts.scheduled : undefined,
    },
    {
      id: 'expenses',
      label: 'Expenses',
      icon: <Receipt size={16} strokeWidth={1.85} />,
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
          height: 32,
          padding: collapsed ? 0 : '0 2px 0 8px',
          marginBottom: 10,
        }}
      >
        {!collapsed && <BrandMark size="sm" />}
        <button
          className="icon-btn"
          style={{ width: 26, height: 26 }}
          onClick={onToggleCollapse}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label="Toggle sidebar"
        >
          <PanelLeft size={15} strokeWidth={1.75} />
        </button>
      </div>

      {/* Compose + Ask Inbox quick actions */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 14 }}>
        <button
          className="btn btn-solid btn-sm"
          onClick={onOpenCompose}
          style={{
            width: '100%',
            height: 32,
            borderRadius: 'var(--radius-8)',
            justifyContent: collapsed ? 'center' : 'space-between',
            padding: collapsed ? 0 : '0 10px',
            fontWeight: 560,
          }}
          title="Compose new email (C)"
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <PenSquare size={14} strokeWidth={1.9} />
            {!collapsed && <span>Compose</span>}
          </span>
          {!collapsed && (
            <kbd
              style={{
                fontFamily: 'var(--font-family-code)',
                fontSize: 10.5,
                opacity: 0.55,
                padding: '0 4px',
                borderRadius: 4,
                border: '1px solid currentColor',
                lineHeight: '15px',
              }}
            >
              C
            </kbd>
          )}
        </button>

        <button
          className="btn btn-ghost btn-sm"
          onClick={onOpenAsk}
          style={{
            width: '100%',
            height: 30,
            borderRadius: 'var(--radius-8)',
            background: 'var(--fill-control-surface)',
            border: '1px solid var(--border-default)',
            boxShadow: 'var(--shadow-xs)',
            justifyContent: collapsed ? 'center' : 'space-between',
            padding: collapsed ? 0 : '0 9px',
            color: 'var(--text-secondary)',
          }}
          title="Command Palette & Ask AI (Cmd+K)"
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <Search size={13.5} strokeWidth={1.9} style={{ color: 'var(--icon-secondary)' }} />
            {!collapsed && <span style={{ color: 'var(--text-secondary)', fontSize: 12.5 }}>Search or ask…</span>}
          </span>
          {!collapsed && (
            <kbd
              style={{
                color: 'var(--text-tertiary)',
                fontFamily: 'var(--font-family-code)',
                fontSize: 10.5,
                padding: '0 4px',
                borderRadius: 4,
                background: 'var(--fill-bg)',
                border: '1px solid var(--border-subtle)',
                lineHeight: '16px',
              }}
            >
              ⌘K
            </kbd>
          )}
        </button>
      </div>

      {/* Primary navigation */}
      <nav style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        {navItems.map((item) => {
          const isSelected = activeNav === item.id && !(item.id === 'inbox' && activeLabelId);
          return (
            <button
              key={item.id}
              className={`nav-row ${isSelected ? 'selected' : ''}`}
              onClick={() => {
                if (activeLabelId) onSelectLabel(null);
                onSelectNav(item.id);
              }}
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

      {/* Custom Labels / Project Folders */}
      {!collapsed && (
        <div style={{ marginTop: 14, paddingTop: 10, borderTop: '1px solid var(--border-subtle)' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '0 4px 4px 9px',
            }}
          >
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                letterSpacing: '0.05em',
                textTransform: 'uppercase',
                color: 'var(--text-tertiary)',
              }}
            >
              Labels
            </span>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 20, height: 20 }}
              onClick={() => setAddingLabel((v) => !v)}
              title="New label"
            >
              <Plus size={12} />
            </button>
          </div>

          {addingLabel && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newLabelName.trim()) return;
                await onCreateLabel(newLabelName.trim(), newLabelColor);
                setNewLabelName('');
                setAddingLabel(false);
              }}
              style={{ padding: '4px 6px 8px 6px', display: 'flex', flexDirection: 'column', gap: 6 }}
            >
              <input
                className="input input-compact"
                style={{ height: 28, fontSize: 12 }}
                placeholder="e.g. Q4 Deal, Hiring…"
                value={newLabelName}
                onChange={(e) => setNewLabelName(e.target.value)}
                autoFocus
              />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                <div style={{ display: 'flex', gap: 4 }}>
                  {LABEL_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setNewLabelColor(c)}
                      style={{
                        width: 14,
                        height: 14,
                        borderRadius: 99,
                        background: c,
                        border: newLabelColor === c ? '2px solid var(--text-primary)' : 'none',
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    />
                  ))}
                </div>
                <button type="submit" className="btn btn-solid btn-xs" style={{ height: 22, padding: '0 8px' }}>
                  Add
                </button>
              </div>
            </form>
          )}

          {labels.length === 0 && !addingLabel ? (
            <div style={{ padding: '2px 10px', font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>
              No labels yet
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
              {labels.map((lbl) => {
                const selected = activeNav === 'inbox' && activeLabelId === lbl.id;
                return (
                  <div
                    key={lbl.id}
                    className={`nav-row ${selected ? 'selected' : ''}`}
                    style={{ paddingRight: 6, cursor: 'pointer' }}
                    onClick={() => {
                      onSelectLabel(lbl.id);
                      onSelectNav('inbox');
                    }}
                  >
                    <span className="nav-icon-frame">
                      <Tag size={13} style={{ color: lbl.color }} />
                    </span>
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {lbl.name}
                    </span>
                    {lbl.count > 0 && <span className="nav-badge">{lbl.count}</span>}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onDeleteLabel(lbl.id);
                      }}
                      title={`Delete label ${lbl.name}`}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--text-tertiary)',
                        cursor: 'pointer',
                        padding: 2,
                        display: 'inline-flex',
                        opacity: 0.65,
                      }}
                    >
                      <X size={11} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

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
        <div style={{ marginBottom: 8, paddingTop: 10, borderTop: '1px solid var(--border-subtle)' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '0 4px 6px 9px',
            }}
          >
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                letterSpacing: '0.05em',
                textTransform: 'uppercase',
                color: 'var(--text-tertiary)',
              }}
            >
              Mailboxes
            </span>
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
              const accColor = getAccountColor(acc.id, accounts);
              return (
                <button
                  key={acc.id}
                  onClick={() => onSelectAccount(acc.id)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '5px 8px',
                    borderRadius: 'var(--radius-8)',
                    border: isSelected ? 'var(--nav-selected-border)' : '1px solid transparent',
                    background: isSelected ? 'var(--nav-selected-bg)' : 'transparent',
                    boxShadow: isSelected ? 'var(--nav-selected-shadow)' : 'none',
                    cursor: 'pointer',
                    textAlign: 'left',
                    width: '100%',
                    transition: 'background 120ms ease',
                  }}
                >
                  <span
                    style={{
                      position: 'relative',
                      width: 22,
                      height: 22,
                      borderRadius: 'var(--radius-full)',
                      background: isSelected ? 'var(--fill-primary)' : 'var(--fill-hover)',
                      color: isSelected ? 'var(--text-primary-inverse)' : 'var(--text-primary)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: 11,
                      fontWeight: 600,
                      flexShrink: 0,
                    }}
                  >
                    {initial}
                    {accounts.length > 1 && (
                      <span
                        style={{
                          position: 'absolute',
                          right: -1,
                          bottom: -1,
                          width: 7,
                          height: 7,
                          borderRadius: 99,
                          background: accColor,
                          border: '1.5px solid var(--sidebar-bg, var(--fill-bg))',
                        }}
                      />
                    )}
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

      {/* Bottom Settings + Shortcuts row */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <button
          className={`nav-row ${activeNav === 'settings' ? 'selected' : ''}`}
          onClick={() => onSelectNav('settings')}
          title={collapsed ? 'Settings' : undefined}
          style={{ flex: 1, ...(collapsed ? { justifyContent: 'center', padding: 0 } : {}) }}
        >
          <span className="nav-icon-frame">
            <Settings size={16} strokeWidth={1.85} />
          </span>
          {!collapsed && <span>Settings</span>}
        </button>
        {!collapsed && (
          <button
            type="button"
            className="icon-btn"
            style={{ width: 32, height: 32 }}
            onClick={onOpenShortcuts}
            title="Keyboard shortcuts (?)"
          >
            <Keyboard size={15} />
          </button>
        )}
      </div>
    </aside>
  );
};
