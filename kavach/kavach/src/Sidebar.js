import React from 'react';
import {
  IconOverview, IconChat, IconVoice, IconNetwork,
  IconMap, IconAnalytics, IconAudit, IconSettings,
  IconShield, IconPanelLeft, IconLock, IconLogout,
} from './components/ui/Icons';
import { signOutCatalyst } from './utils/auth';

export const NAV_SECTIONS = [
  {
    title: 'Workspace',
    items: [
      { id: 'overview', label: 'Overview', icon: IconOverview },
      { id: 'chat', label: 'AI Assistant', icon: IconChat },
      { id: 'voice', label: 'Voice Intelligence', icon: IconVoice },
    ],
  },
  {
    title: 'Intelligence',
    items: [
      { id: 'network', label: 'Network', icon: IconNetwork },
      { id: 'map', label: 'Geospatial Map', icon: IconMap },
      { id: 'dashboard', label: 'Analytics', icon: IconAnalytics, supervisorOnly: true },
    ],
  },
  {
    title: 'Operations',
    items: [
      { id: 'aiops', label: 'AI Operations', icon: IconAnalytics, supervisorOnly: true },
      { id: 'governance', label: 'Governance', icon: IconShield, supervisorOnly: true },
      { id: 'audit', label: 'Audit Log', icon: IconAudit, supervisorOnly: true },
    ],
  },
  {
    title: 'System',
    items: [
      { id: 'settings', label: 'Settings', icon: IconSettings },
    ],
  },
];

function userInitials(name, email) {
  const src = (name || email || 'U').trim();
  const parts = src.split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return src.slice(0, 2).toUpperCase();
}

export default function Sidebar({ active, onNav, allowedPages, open, collapsed, onToggleCollapse, onNavClick, user }) {
  const handleSelect = (id) => {
    onNav(id);
    if (onNavClick) onNavClick();
  };

  const isAllowed = (item) => {
    if (!item.supervisorOnly) return true;
    if (!allowedPages) return true;
    return allowedPages.includes(item.id);
  };

  return (
    <aside className={`v2-sidebar ${open ? 'open' : ''} ${collapsed ? 'collapsed' : ''}`} aria-label="Primary navigation">
      <div className="v2-sb-brand">
        <div className="v2-sb-logo">
          <IconShield size={18} />
        </div>
        {!collapsed && (
          <div className="v2-sb-title">
            <div className="v2-sb-name">
              <span>KAVACH</span>
              <span className="v2-sb-ver">V2.0</span>
            </div>
            <div className="v2-sb-sub">Crime Intelligence</div>
          </div>
        )}
        <button
          className="v2-sb-collapse"
          onClick={onToggleCollapse}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          <IconPanelLeft size={15} />
        </button>
      </div>

      <nav className="v2-sb-nav">
        {NAV_SECTIONS.map(section => (
          <div key={section.title} className="v2-sb-group">
            {!collapsed && <div className="v2-sb-group-title">{section.title}</div>}
            {section.items.map(item => {
              const Icon = item.icon;
              const allowed = isAllowed(item);
              const isActive = active === item.id;
              return (
                <button
                  key={item.id}
                  className={`v2-sb-item ${isActive ? 'active' : ''} ${!allowed ? 'locked' : ''}`}
                  onClick={() => handleSelect(item.id)}
                  title={!allowed ? `${item.label} · requires Supervisor role` : item.label}
                  aria-current={isActive ? 'page' : undefined}
                >
                  <Icon size={16} className="v2-sb-icon" />
                  {!collapsed && (
                    <>
                      <span className="v2-sb-label">{item.label}</span>
                      {!allowed && <IconLock size={12} className="v2-sb-lock" />}
                    </>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="v2-sb-foot">
        <button
          className="v2-profile-btn"
          onClick={() => handleSelect('settings')}
          title={user?.email || 'User profile & settings'}
        >
          <span className="v2-avatar">{userInitials(user?.name, user?.email)}</span>
          {!collapsed && (
            <span className="v2-profile-text">
              <strong>{user?.name || 'Officer'}</strong>
              <span>{user?.role || 'Authorized'}</span>
            </span>
          )}
        </button>
        {!collapsed && (
          <button
            type="button"
            onClick={signOutCatalyst}
            className="v2-logout-btn"
            title="Sign out"
            aria-label="Sign out"
            style={{ background: 'transparent', cursor: 'pointer' }}
          >
            <IconLogout size={15} />
          </button>
        )}
      </div>
    </aside>
  );
}
