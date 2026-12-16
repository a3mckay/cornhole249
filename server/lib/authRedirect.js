/**
 * Where to send someone after Google sign-in.
 */

const BASE = 'http://local.invalid';

/**
 * Returns `p` if it is a path on this site, else null. Parsed with the WHATWG
 * URL parser (what browsers use), so "//evil.com", "/\evil.com" and paths
 * with stripped tab/newline tricks ("/\t/evil.com") all resolve off-site and
 * are rejected.
 */
function safeLocalPath(p) {
  if (typeof p !== 'string' || !p.startsWith('/')) return null;
  try {
    const u = new URL(p, BASE);
    return u.origin === BASE ? u.pathname + u.search + u.hash : null;
  } catch {
    return null;
  }
}

/**
 * Existing users go back to where they started (or home). Brand-new Google
 * accounts first choose their display name + nickname (Google only gives us
 * their full name), then carry on — to league creation by default.
 */
function googleRedirectPath(user, authRedirect) {
  const dest = safeLocalPath(authRedirect);
  if (!user?._isNewAccount) return dest || '/';
  return `/choose-name?next=${encodeURIComponent(dest || '/leagues/new')}`;
}

module.exports = { safeLocalPath, googleRedirectPath };
