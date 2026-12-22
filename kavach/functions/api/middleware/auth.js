'use strict';

const catalyst = require('zcatalyst-sdk-node');
const { config } = require('../config');
const { KavachError, sendError } = require('../lib/errors');
const {
  defaultAccessElevationStore,
  DEMO_LOKESH_EMAIL,
  BASE_PAGES,
  FULL_PAGES,
} = require('../governance/accessElevation');

function normalizeUser(rawUser) {
  if (!rawUser) return null;
  const email = String(rawUser.email_id || '').trim().toLowerCase();
  if (!email) return null;

  let baseRoleName = (rawUser.role_details && rawUser.role_details.role_name) || rawUser.role_name || 'Analyst (Restricted)';
  if (config.supervisorEmails.includes(email)) {
    baseRoleName = 'Supervisor';
  } else if (config.restrictedEmails.includes(email)) {
    baseRoleName = 'Analyst (Restricted)';
  }
  const baseIsSupervisor = /supervisor|admin/i.test(baseRoleName);
  const displayName = [rawUser.first_name, rawUser.last_name].filter(Boolean).join(' ') || email.split('@')[0];

  // Safe downgrade-only preview mode for verified Supervisors testing Lokesh's restricted role
  if (baseIsSupervisor && defaultAccessElevationStore.isDemoPreviewActive(email)) {
    const elevated = defaultAccessElevationStore.getActiveElevation(DEMO_LOKESH_EMAIL);
    return {
      email: DEMO_LOKESH_EMAIL,
      name: 'Lokesh (Demo)',
      role: elevated ? 'Analyst (OTP Elevated)' : 'Analyst (Restricted)',
      isSupervisor: Boolean(elevated),
      baseEmail: email,
      baseIsSupervisor: true,
      isDemoPreview: true,
      elevated: Boolean(elevated),
      elevationExpiresAt: elevated ? elevated.expiresAt : null,
      pages: elevated ? [...FULL_PAGES] : [...BASE_PAGES],
      source: 'demo_preview_restricted',
    };
  }

  // Real non-supervisor user: check active time-bound OTP elevation granted by Supervisor
  if (!baseIsSupervisor) {
    const elevated = defaultAccessElevationStore.getActiveElevation(email);
    return {
      email,
      name: displayName,
      role: elevated ? `${baseRoleName} (OTP Elevated)` : (baseRoleName === 'App User' ? 'Analyst (Restricted)' : baseRoleName),
      isSupervisor: Boolean(elevated),
      baseEmail: email,
      baseIsSupervisor: false,
      isDemoPreview: false,
      elevated: Boolean(elevated),
      elevationExpiresAt: elevated ? elevated.expiresAt : null,
      pages: elevated ? [...FULL_PAGES] : [...BASE_PAGES],
      source: 'catalyst_session',
    };
  }

  return {
    email,
    name: displayName,
    role: baseRoleName,
    isSupervisor: true,
    baseEmail: email,
    baseIsSupervisor: true,
    isDemoPreview: false,
    elevated: false,
    elevationExpiresAt: null,
    pages: [...FULL_PAGES],
    source: 'catalyst_session',
  };
}

/**
 * Resolves authenticated user strictly from Catalyst backend context.
 * Never reads spoofable request body fields such as req.body.userEmail.
 */
async function resolveUser(catalystApp) {
  try {
    const rawUser = await catalystApp.userManagement().getCurrentUser();
    return normalizeUser(rawUser);
  } catch (_) {
    return null;
  }
}

function buildLocalDevUser() {
  const baseEmail = 'local-dev@internal';
  if (defaultAccessElevationStore.isDemoPreviewActive(baseEmail)) {
    const elevated = defaultAccessElevationStore.getActiveElevation(DEMO_LOKESH_EMAIL);
    return {
      email: DEMO_LOKESH_EMAIL,
      name: 'Lokesh (Demo)',
      role: elevated ? 'Analyst (OTP Elevated)' : 'Analyst (Restricted)',
      isSupervisor: Boolean(elevated),
      baseEmail,
      baseIsSupervisor: true,
      isDemoPreview: true,
      elevated: Boolean(elevated),
      elevationExpiresAt: elevated ? elevated.expiresAt : null,
      pages: elevated ? [...FULL_PAGES] : [...BASE_PAGES],
      source: 'allow_anon_dev',
    };
  }
  return {
    email: baseEmail,
    name: 'Local Dev (ALLOW_ANON_DEV)',
    role: 'Supervisor',
    isSupervisor: true,
    baseEmail,
    baseIsSupervisor: true,
    isDemoPreview: false,
    elevated: false,
    elevationExpiresAt: null,
    pages: [...FULL_PAGES],
    source: 'allow_anon_dev',
  };
}

async function attachAuth(req, res, next) {
  try {
    const catalystApp = catalyst.initialize(req);
    req.catalystApp = catalystApp;
    const user = await resolveUser(catalystApp);
    if (user) {
      req.kavachUser = user;
    } else if (config.allowAnonDev) {
      req.kavachUser = buildLocalDevUser();
    } else {
      req.kavachUser = null;
    }
    next();
  } catch (err) {
    req.kavachUser = null;
    next();
  }
}

async function requireAuth(req, res, next) {
  if (!req.catalystApp) {
    try { req.catalystApp = catalyst.initialize(req); } catch (_) {}
  }
  if (typeof req.kavachUser === 'undefined' && req.catalystApp) {
    req.kavachUser = await resolveUser(req.catalystApp);
    if (!req.kavachUser && config.allowAnonDev) {
      req.kavachUser = buildLocalDevUser();
    }
  }
  if (!req.kavachUser) {
    return sendError(res, new KavachError(
      'UNAUTHORIZED',
      'Authentication required. Please sign in with your Zoho account.',
      { status: 401, retryable: false }
    ));
  }
  return next();
}

function requireSupervisor(req, res, next) {
  return requireAuth(req, res, () => {
    if (!req.kavachUser.isSupervisor) {
      return sendError(res, new KavachError(
        'FORBIDDEN',
        'Supervisor access is required for this resource. Request temporary OTP-based elevation from a Supervisor.',
        { status: 403, retryable: false }
      ));
    }
    return next();
  });
}

function requireBaseSupervisor(req, res, next) {
  return requireAuth(req, res, () => {
    if (!req.kavachUser.baseIsSupervisor) {
      return sendError(res, new KavachError(
        'FORBIDDEN',
        'Base Supervisor role is required for persona preview controls.',
        { status: 403, retryable: false }
      ));
    }
    return next();
  });
}

function requireAdminKey(req, res) {
  const provided = String(req.headers['x-admin-key'] || req.query.key || '');
  if (!config.adminKey || provided !== config.adminKey) {
    res.status(403).json({
      code: 'FORBIDDEN',
      error: !config.adminKey
        ? 'Admin routes disabled — configure KAVACH_ADMIN_KEY in environment.'
        : 'Invalid admin key.',
    });
    return false;
  }
  return true;
}

module.exports = {
  normalizeUser,
  resolveUser,
  attachAuth,
  requireAuth,
  requireSupervisor,
  requireBaseSupervisor,
  requireAdminKey,
};
