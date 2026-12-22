/**
 * Official Zoho Catalyst Hosted Auth sign-out helper.
 * Replaces the invalid /__catalyst/auth/logout URL (404 INVALID_URL_PATTERN).
 */
export function signOutCatalyst() {
  try {
    sessionStorage.removeItem('kavach_v2_agent_session_id');
  } catch (_) {}

  const redirectUrl = `${window.location.origin}/__catalyst/auth/login`;
  try {
    if (window.catalyst && window.catalyst.auth && typeof window.catalyst.auth.signOut === 'function') {
      window.catalyst.auth.signOut(redirectUrl);
      return true;
    }
  } catch (err) {
    console.warn('[auth] catalyst.auth.signOut failed:', err);
  }

  // Fallback redirect if CDN Web SDK failed to load
  window.location.href = redirectUrl;
  return false;
}
