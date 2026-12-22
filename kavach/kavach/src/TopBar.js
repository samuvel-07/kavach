import React from 'react';
import { IconMenu, IconSearch } from './components/ui/Icons';

const STATUS_META = {
  ready: { label: 'Local Ready', tone: 'ok' },
  cloud_ready: { label: 'Cloud Ready', tone: 'ok' },
  deterministic: { label: 'DB Router', tone: 'ok' },
  fallback_zia: { label: 'Zia Fallback', tone: 'warn' },
  local_offline: { label: 'Offline', tone: 'warn' },
  unconfigured: { label: 'Needs Env', tone: 'warn' },
  no_mic: { label: 'HTTPS Req.', tone: 'warn' },
  offline: { label: 'Offline', tone: 'err' },
  checking: { label: 'Checking', tone: 'muted' },
};

export default function TopBar({
  sectionTitle,
  pageLabel,
  onOpenNav,
  onOpenPalette,
  aiStatus,
  voiceStatus,
  user,
  onExport,
  canExport,
  onExitDemoPreview,
}) {
  const aiMeta = STATUS_META[aiStatus] || STATUS_META.checking;
  const voiceMeta = STATUS_META[voiceStatus] || STATUS_META.checking;
  const isSuper = Boolean(user?.isSupervisor) || /supervisor|admin/i.test(user?.role || '');
  const roleLabel = user?.elevated ? 'OTP Elevated' : (isSuper ? 'Supervisor' : 'Restricted');

  return (
    <header className="v2-topbar">
      <div className="v2-tb-left">
        <button className="v2-hamburger" onClick={onOpenNav} aria-label="Open navigation menu">
          <IconMenu size={18} />
        </button>
        <nav className="v2-breadcrumbs" aria-label="Breadcrumb">
          <span className="v2-bc-root">KAVACH</span>
          <span className="v2-bc-sep">/</span>
          <span className="v2-bc-sec">{sectionTitle}</span>
          <span className="v2-bc-sep">/</span>
          <span className="v2-bc-cur">{pageLabel}</span>
        </nav>
      </div>

      <button className="v2-cmd-trigger" onClick={onOpenPalette} aria-label="Open command palette">
        <IconSearch size={14} />
        <span>Search or jump…</span>
        <kbd>Ctrl K</kbd>
      </button>

      <div className="v2-tb-right">
        <span className="v2-env-pill" title="Connected data environment">
          Synthetic FIR · Catalyst
        </span>

        <span
          className={`v2-status-dot-pill tone-${aiMeta.tone}`}
          title="Live AI query service status from /server/api/health"
        >
          <i />
          <span>AI: {aiMeta.label}</span>
        </span>

        <span
          className={`v2-status-dot-pill tone-${voiceMeta.tone}`}
          title="Voice STT status (requires secure origin + configured Zia STT)"
        >
          <i />
          <span>Voice: {voiceMeta.label}</span>
        </span>

        {canExport && (
          <button className="btn-ghost v2-tb-export" onClick={onExport}>
            Export
          </button>
        )}

        {user?.baseIsSupervisor && user?.isDemoPreview && onExitDemoPreview && (
          <button
            type="button"
            className="btn-ghost v2-tb-export"
            style={{ borderColor: 'var(--accent-primary-border)', color: 'var(--accent-primary)' }}
            onClick={onExitDemoPreview}
          >
            Exit Lokesh Preview
          </button>
        )}

        <div className="v2-tb-user" title={user?.email || ''}>
          <span className="v2-tb-user-name">{user?.name || roleLabel}</span>
          <span className={`v2-role-chip ${isSuper ? 'super' : ''}`}>
            {roleLabel}
          </span>
        </div>
      </div>
    </header>
  );
}
