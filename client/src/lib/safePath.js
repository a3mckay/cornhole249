const BASE = 'http://local.invalid';

/**
 * Returns `p` if it is a path on this site, else `fallback`. Uses the same URL
 * parser browsers do, so "//evil.com", "/\evil.com" and "/\t/evil.com" are
 * caught. Mirrors server/lib/authRedirect.js.
 */
export function safeLocalPath(p, fallback = '/') {
  if (typeof p !== 'string' || !p.startsWith('/')) return fallback;
  try {
    const u = new URL(p, BASE);
    return u.origin === BASE ? u.pathname + u.search + u.hash : fallback;
  } catch {
    return fallback;
  }
}
