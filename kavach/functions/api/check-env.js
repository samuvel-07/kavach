'use strict';

/**
 * Safe environment diagnostic CLI — prints ONLY CONFIGURED / MISSING.
 * Never prints or leaks credential values.
 * Usage: node kavach/functions/api/check-env.js
 */

const { getSafeEnvReport, config } = require('./config');

const report = getSafeEnvReport();
console.log('KAVACH 2.0 Safe Credential Diagnostic');
console.log('-------------------------------------');
for (const [k, status] of Object.entries(report)) {
  console.log(`${k}: ${status}`);
}
console.log('-------------------------------------');
console.log(`Loaded .env files: ${config.loadedEnvFiles.length ? config.loadedEnvFiles.join(', ') : '(none)'}`);
console.log(`Synthetic external fallback: ${config.allowSyntheticExternalFallback ? 'ENABLED' : 'DISABLED'}`);
console.log(`Provider priority: ${config.providerPriority.join(' -> ')}`);
