/**
 * KAVACH 2.0 | Strict Allowlisted UI Action Dispatcher
 * Rejects any action type outside ALLOWED_UI_ACTIONS or unsafe payloads.
 * Never executes arbitrary JavaScript or unrestricted navigation.
 */

export const ALLOWED_UI_ACTIONS = Object.freeze([
  'OPEN_MAP',
  'APPLY_MAP_FILTERS',
  'OPEN_DASHBOARD',
  'APPLY_DASHBOARD_FILTERS',
  'RENDER_CHART',
  'SHOW_EVIDENCE',
  'OPEN_REPORT_PREVIEW',
]);

const DATE_OR_MONTH = /^\d{4}-\d{2}(-\d{2})?$/;

function isSafeString(s, maxLen = 200) {
  if (typeof s !== 'string') return false;
  if (s.length > maxLen) return false;
  if (/<\s*script|javascript:|onerror\s*=|onload\s*=/i.test(s)) return false;
  return true;
}

export function dispatchUiAction(action, handlers = {}) {
  if (!action || typeof action !== 'object') {
    return { ok: false, reason: 'Invalid action object' };
  }
  const { type, payload = {} } = action;
  if (!ALLOWED_UI_ACTIONS.includes(type)) {
    return { ok: false, reason: `Action type "${String(type)}" is not allowlisted` };
  }

  switch (type) {
    case 'OPEN_MAP': {
      handlers.setMapPreset?.({
        mode: ['heat', 'both', 'points'].includes(payload.mode) ? payload.mode : 'heat',
        tick: Date.now(),
      });
      handlers.navigate?.('map');
      return { ok: true, type };
    }
    case 'APPLY_MAP_FILTERS': {
      const next = { tick: Date.now() };
      if (isSafeString(payload.crimeType, 8)) next.crimeType = payload.crimeType;
      if (isSafeString(payload.district, 80)) next.district = payload.district;
      if (['all', 'heinous', 'standard'].includes(payload.gravity)) next.gravity = payload.gravity;
      if (isSafeString(payload.status, 4)) next.status = payload.status;
      if (typeof payload.from === 'string' && DATE_OR_MONTH.test(payload.from)) next.from = payload.from.slice(0, 7);
      if (typeof payload.to === 'string' && DATE_OR_MONTH.test(payload.to)) next.to = payload.to.slice(0, 7);
      if (['heat', 'both', 'points'].includes(payload.mode)) next.mode = payload.mode;
      handlers.setMapPreset?.(next);
      handlers.navigate?.('map');
      return { ok: true, type };
    }
    case 'OPEN_DASHBOARD': {
      if (!handlers.isSupervisor) {
        handlers.showToast?.('Analytics Dashboard requires Supervisor access');
        return { ok: false, reason: 'FORBIDDEN' };
      }
      handlers.navigate?.('dashboard');
      return { ok: true, type };
    }
    case 'APPLY_DASHBOARD_FILTERS': {
      if (!handlers.isSupervisor) {
        handlers.showToast?.('Analytics Dashboard requires Supervisor access');
        return { ok: false, reason: 'FORBIDDEN' };
      }
      const next = { tick: Date.now() };
      if (typeof payload.year === 'string' && /^\d{4}$/.test(payload.year)) next.year = payload.year;
      if (isSafeString(payload.district, 80)) next.district = payload.district;
      if (['all', 'heinous', 'standard'].includes(payload.gravity)) next.gravity = payload.gravity;
      handlers.setDashboardPreset?.(next);
      handlers.navigate?.('dashboard');
      return { ok: true, type };
    }
    case 'RENDER_CHART': {
      if (!Array.isArray(payload.data) || !Array.isArray(payload.series)) {
        return { ok: false, reason: 'Invalid chart payload' };
      }
      handlers.onChart?.(payload);
      return { ok: true, type };
    }
    case 'SHOW_EVIDENCE': {
      const safeCrimeNos = Array.isArray(payload.crimeNos)
        ? payload.crimeNos.filter(c => typeof c === 'string' && /^\d{6,24}$/.test(c)).slice(0, 25)
        : [];
      handlers.onShowEvidence?.({
        crimeNos: safeCrimeNos,
        title: isSafeString(payload.title, 140) ? payload.title : 'Verified Evidence',
      });
      return { ok: true, type };
    }
    case 'OPEN_REPORT_PREVIEW': {
      if (!isSafeString(payload.title, 140)) {
        return { ok: false, reason: 'Invalid report title' };
      }
      handlers.onOpenReportPreview?.(payload);
      return { ok: true, type };
    }
    default:
      return { ok: false, reason: 'Unhandled action' };
  }
}

export function actionLabel(action) {
  if (!action) return '';
  switch (action.type) {
    case 'OPEN_MAP': return 'Open Map';
    case 'APPLY_MAP_FILTERS': return 'Open Filtered Map';
    case 'OPEN_DASHBOARD': return 'Open Dashboard';
    case 'APPLY_DASHBOARD_FILTERS': return 'Open Filtered Dashboard';
    case 'RENDER_CHART': return 'View Chart';
    case 'SHOW_EVIDENCE': return 'Inspect Evidence';
    case 'OPEN_REPORT_PREVIEW': return 'Preview Report';
    default: return '';
  }
}
