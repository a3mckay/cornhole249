import { describe, test, expect, vi, beforeEach } from 'vitest';
import {
  isChunkLoadError,
  reloadOnce,
  withChunkReload,
  RELOAD_KEY,
  RELOAD_WINDOW_MS,
} from '../lib/chunkReload';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

const STALE = new TypeError(
  'Failed to fetch dynamically imported module: https://cornhole249.com/assets/LeagueWelcome-abc123.js'
);

describe('isChunkLoadError', () => {
  test.each([
    ['Chrome', STALE],
    ['Safari', new TypeError('Importing a module script failed.')],
    ['Firefox', new TypeError('error loading dynamically imported module: https://x/assets/a.js')],
    ['Vite CSS preload', new Error('Unable to preload CSS for /assets/Standings-1.css')],
  ])('recognises %s wording', (_, err) => {
    expect(isChunkLoadError(err)).toBe(true);
  });

  test('ignores ordinary errors', () => {
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});

describe('reloadOnce', () => {
  let storage;
  let reload;
  beforeEach(() => {
    storage = memoryStorage();
    reload = vi.fn();
  });

  test('reloads the first time and records when', () => {
    expect(reloadOnce({ storage, now: 1_000_000, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(storage.getItem(RELOAD_KEY)).toBe('1000000');
  });

  test('does not reload again inside the window (no loop)', () => {
    reloadOnce({ storage, now: 1_000_000, reload });
    expect(reloadOnce({ storage, now: 1_000_000 + RELOAD_WINDOW_MS - 1, reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('allows a reload again after the window (next deploy)', () => {
    reloadOnce({ storage, now: 1_000_000, reload });
    expect(reloadOnce({ storage, now: 1_000_000 + RELOAD_WINDOW_MS + 1, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  test('does not reload when storage is unavailable or throws', () => {
    expect(reloadOnce({ storage: null, reload })).toBe(false);
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => {} };
    expect(reloadOnce({ storage: broken, reload })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('withChunkReload', () => {
  test('passes the module through when the import works', async () => {
    const mod = { default: () => null };
    await expect(withChunkReload(() => Promise.resolve(mod))()).resolves.toBe(mod);
  });

  test('reloads on a stale chunk and keeps the promise pending', async () => {
    const reload = vi.fn();
    const p = withChunkReload(() => Promise.reject(STALE), { storage: memoryStorage(), reload })();
    const outcome = await Promise.race([
      p.then(() => 'settled', () => 'settled'),
      new Promise((r) => setTimeout(() => r('pending'), 20)),
    ]);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(outcome).toBe('pending');
  });

  test('rethrows when a reload just happened', async () => {
    const storage = memoryStorage();
    storage.setItem(RELOAD_KEY, String(Date.now()));
    const reload = vi.fn();
    await expect(withChunkReload(() => Promise.reject(STALE), { storage, reload })()).rejects.toBe(STALE);
    expect(reload).not.toHaveBeenCalled();
  });

  test('rethrows other errors without reloading', async () => {
    const reload = vi.fn();
    const err = new Error('boom');
    await expect(withChunkReload(() => Promise.reject(err), { storage: memoryStorage(), reload })()).rejects.toBe(err);
    expect(reload).not.toHaveBeenCalled();
  });
});
