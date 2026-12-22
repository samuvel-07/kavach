import React from 'react';
import { IconRefresh } from './components/ui/Icons';
import { signOutCatalyst } from './utils/auth';
import AccessRequestPanel from './components/auth/AccessRequestPanel';

export default function SettingsView({
  settings,
  updateSetting,
  user,
  health,
  onCheckHealth,
  onClearHistory,
  historyCount,
  onRefreshUser,
  onSwitchDemoPersona,
}) {
  return (
    <div className="page-body v2-scroll-page">
      <div className="v2-page-inner settings-page">
        <div className="ov-header">
          <div>
            <h1 className="ov-title">Settings &amp; Profile</h1>
            <p className="ov-subtitle">Workspace preferences, accessibility controls, and live service diagnostics</p>
          </div>
          <button className="btn-ghost ov-refresh-btn" onClick={onCheckHealth}>
            <IconRefresh size={14} /> Re-check Health
          </button>
        </div>

        <section className="set-card">
          <h3>Authenticated Profile</h3>
          <div className="set-kv-grid">
            <div><span>Name</span><strong>{user?.name || 'N/A'}</strong></div>
            <div><span>Email</span><strong className="mono">{user?.email || 'N/A'}</strong></div>
            <div><span>Role</span><strong>{user?.role || 'N/A'}</strong></div>
            <div><span>Auth Source</span><strong className="mono">{user?.authSource || 'catalyst_session'}</strong></div>
          </div>
          <div className="set-row-actions">
            <button type="button" onClick={signOutCatalyst} className="btn-ghost">Sign out of Zoho Session</button>
          </div>
        </section>

        <section className="set-card">
          <h3>Role &amp; Elevated Access</h3>
          {user?.baseIsSupervisor && (
            <div className="set-pref-row" style={{ marginBottom: 14 }}>
              <div>
                <strong>Demo Restricted Role | Lokesh</strong>
                <span>
                  {user?.isDemoPreview
                    ? 'Currently viewing KAVACH as Lokesh (restricted from Analytics, AI Operations, Governance, Audit Log).'
                    : 'Safely preview the restricted Analyst role to test Gmail + OTP elevation requests end-to-end.'}
                </span>
              </div>
              <button
                type="button"
                className={user?.isDemoPreview ? 'action-cta-btn' : 'btn-ghost'}
                onClick={() => onSwitchDemoPersona?.(user?.isDemoPreview ? 'supervisor' : 'lokesh')}
              >
                {user?.isDemoPreview ? 'Exit Preview → Supervisor' : 'Preview as Lokesh'}
              </button>
            </div>
          )}
          {(!user?.isSupervisor || user?.elevated || user?.isDemoPreview) && (
            <AccessRequestPanel
              user={user}
              compact
              onRefreshUser={onRefreshUser}
              onExitDemoPreview={user?.baseIsSupervisor ? () => onSwitchDemoPersona?.('supervisor') : undefined}
            />
          )}
        </section>

        <section className="set-card">
          <h3>Interface Preferences</h3>
          <div className="set-pref-row">
            <div>
              <strong>Default Query Language</strong>
              <span>Applied to AI Assistant and Voice Intelligence</span>
            </div>
            <div className="map-mode-toggle">
              <button
                className={`mode-btn ${settings.defaultLanguage === 'en' ? 'on' : ''}`}
                onClick={() => updateSetting('defaultLanguage', 'en')}
              >English</button>
              <button
                className={`mode-btn ${settings.defaultLanguage === 'kn' ? 'on' : ''}`}
                onClick={() => updateSetting('defaultLanguage', 'kn')}
              >ಕನ್ನಡ</button>
            </div>
          </div>

          <label className="set-pref-row set-toggle">
            <div>
              <strong>Auto Read-Aloud (Voice Mode)</strong>
              <span>Automatically speak verified answers using browser speech synthesis</span>
            </div>
            <input
              type="checkbox"
              checked={settings.autoReadAloud}
              onChange={e => updateSetting('autoReadAloud', e.target.checked)}
            />
          </label>

          <label className="set-pref-row set-toggle">
            <div>
              <strong>Show Pipeline Trace by Default</strong>
              <span>Display intent, source, request ID, and stage timings below answers</span>
            </div>
            <input
              type="checkbox"
              checked={settings.showTraceByDefault}
              onChange={e => updateSetting('showTraceByDefault', e.target.checked)}
            />
          </label>

          <label className="set-pref-row set-toggle">
            <div>
              <strong>Reduce Motion</strong>
              <span>Disable non-essential UI animations and pulsing states</span>
            </div>
            <input
              type="checkbox"
              checked={settings.reducedMotion}
              onChange={e => updateSetting('reducedMotion', e.target.checked)}
            />
          </label>
        </section>

        <section className="set-card">
          <h3>Local Session History</h3>
          <div className="set-pref-row">
            <div>
              <strong>Stored Recent Queries</strong>
              <span>Saved only in this browser’s localStorage ({historyCount} entries)</span>
            </div>
            <button className="btn-ghost map-reset-btn" onClick={onClearHistory} disabled={historyCount === 0}>
              Clear History
            </button>
          </div>
        </section>

        <section className="set-card">
          <h3>Service Diagnostics</h3>
          <div className="set-kv-grid">
            <div><span>API Status</span><strong className={health.apiOnline ? 'txt-success' : 'txt-danger'}>{health.apiOnline ? 'Online' : 'Offline'}</strong></div>
            <div><span>API Version</span><strong className="mono">{health.version || 'N/A'}</strong></div>
            <div><span>AI Credentials</span><strong className={health.aiConfigured ? 'txt-success' : 'txt-warning'}>{health.aiConfigured ? 'Configured' : 'Missing in .env'}</strong></div>
            <div><span>Last Checked</span><strong className="mono">{health.lastCheckedAt ? new Date(health.lastCheckedAt).toLocaleTimeString() : 'N/A'}</strong></div>
          </div>
        </section>
      </div>
    </div>
  );
}
