/**
 * Recover from stale script chunks after a deploy.
 *
 * Every deploy gives the page chunks new hashed file names and the old ones
 * disappear from the server. A phone that still has the previous version of
 * the app open will then fail the next time it lazy-loads a page, with
 * "Failed to fetch dynamically imported module" (Chrome), "Importing a module
 * script failed" (Safari) or "error loading dynamically imported module"
 * (Firefox). index.html is served no-cache, so a single reload picks up the
 * new asset names and the page loads normally.
 *
 * lazyWithReload() is a drop-in replacement for React.lazy() that does that
 * reload. A guard in sessionStorage stops a reload loop when a chunk is truly
 * missing: if we already reloaded in the last RELOAD_WINDOW_MS, the error is
 * rethrown instead so it surfaces (and reaches Sentry) as before.
 *
 * Only route chunks go through this. Background imports (analytics, Sentry,
 * idle prefetch) already swallow their own errors, and reloading because one
 * of those failed would interrupt someone mid score entry for no reason.
 */
import { lazy } from 'react';

export const RELOAD_KEY = 'c249-chunk-reload-at';
export const RELOAD_WINDOW_MS = 10_000;

const CHUNK_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i, // Chrome, Edge
  /importing a module script failed/i, // Safari
  /error loading dynamically imported module/i, // Firefox
  /unable to preload css/i, // Vite's CSS preload for a chunk
  /loading (css )?chunk \S+ failed/i, // webpack-style wording, just in case
];

export function isChunkLoadError(err) {
  if (!err) return false;
  if (err.name === 'ChunkLoadError') return true;
  const message = typeof err === 'string' ? err : err.message;
  return typeof message === 'string' && CHUNK_ERROR_PATTERNS.some((re) => re.test(message));
}

/**
 * Reload the page unless we already did so within RELOAD_WINDOW_MS.
 * Returns true when a reload was started.
 */
export function reloadOnce({
  storage = safeSessionStorage(),
  now = Date.now(),
  reload = () => window.location.reload(),
} = {}) {
  // Without storage we can't tell a first failure from a loop, so don't risk it.
  if (!storage) return false;
  try {
    const last = Number(storage.getItem(RELOAD_KEY));
    if (last && now - last < RELOAD_WINDOW_MS) return false;
    storage.setItem(RELOAD_KEY, String(now));
  } catch {
    return false;
  }
  reload();
  return true;
}

/**
 * Wrap a dynamic import factory so a stale chunk triggers one reload. While the
 * reload is under way the returned promise never settles, so React keeps
 * showing the Suspense fallback instead of flashing an error.
 */
export function withChunkReload(factory, options) {
  return () =>
    factory().catch((err) => {
      if (isChunkLoadError(err) && reloadOnce(options)) {
        return new Promise(() => {});
      }
      throw err;
    });
}

export function lazyWithReload(factory) {
  return lazy(withChunkReload(factory));
}

function safeSessionStorage() {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}
