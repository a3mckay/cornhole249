import { useSyncExternalStore } from 'react';

/**
 * Client mirror of the sport-config registry (server/lib/sports.js).
 *
 * Light theming only: each sport carries an `accent` that overrides the shared
 * `--color-primary` / `--color-secondary` CSS vars (defined once in index.css)
 * when viewing a league of that sport. Everything else (surface, text, borders)
 * stays shared. Keep identity/accent fields in sync with the server registry.
 *
 * See MULTISPORT_MERGE_PLAN.md §2.2 / §2.4.
 *
 * Games stored in the database (Cribbage, …) aren't in this file: the server
 * sends their config and it's registered below (GAME_CREATOR_PLAN.md §2.1).
 */

export const SPORTS = {
  cornhole: {
    key: 'cornhole',
    displayName: 'Cornhole',
    emoji: '🌽',
    accent: { primary: '#3A6B35', secondary: '#D48B2D' },
    scoreModel: 'points', // numeric points — always show the scoreboard number
    outdoor: true, // weather is relevant — show weather card/badge
    // Team formats — drive every 1v1/2v2 toggle. A sport without '1v1' is
    // partners-only: its individual view comes from the 'players' standings.
    formats: ['1v1', '2v2'],
    formatLabels: { '1v1': '1v1', '2v2': '2v2', players: 'Players' },
    // Capabilities — gate features on these, never on `sport !== 'pool'`.
    scoringRules: true,   // Hamilton / ACA / Custom point rules
    raceToTarget: false,  // "Race to Rack #" league setting
    // Document-head / chrome theming (browser tab + navbar).
    chrome: {
      navbar: '#4A3728',     // wood-brown rail (shared default)
      themeColor: '#4A3728', // <meta name="theme-color">
      favicon: '/favicon.svg',
    },
    // Nav/tab icon overrides. Cornhole keeps the default board SVG (omitted →
    // BottomNav/Navbar render their built-in cornhole-board icon).
    icons: {},
  },
  pool: {
    key: 'pool',
    displayName: 'Pool',
    emoji: '🎱',
    accent: { primary: '#1f5c3d', secondary: '#caa45a' },
    scoreModel: 'racks', // numeric only in race-to-N leagues; else win/loss
    outdoor: false, // indoor — hide weather card/badge
    formats: ['1v1', '2v2'],
    variantFormats: ['cutthroat'], // its own game_type, picked as a variant when logging
    formatLabels: { '1v1': 'Singles', '2v2': 'Doubles', cutthroat: 'Cutthroat', players: 'Players' },
    scoringRules: false,
    raceToTarget: true,
    chrome: {
      navbar: '#14342a',     // dark felt-green rail
      themeColor: '#14342a',
      favicon: '/favicon-pool.svg',
    },
    // Pool's Games tab swaps the cornhole board for the 🎱 emoji.
    icons: { games: '🎱' },
  },
  // Sport #3 (EUCHRE_PLAN.md): partners only, card-room crimson theme.
  euchre: {
    key: 'euchre',
    displayName: 'Euchre',
    emoji: '♠️',
    accent: { primary: '#8E1B2C', secondary: '#C9A227' },
    scoreModel: 'points', // always a numeric score (10–6, 10–0, …)
    outdoor: false, // indoor — hide weather card/badge, no location prompt
    formats: ['2v2'], // partners only → 'players' + 'Partnerships' standings
    formatLabels: { '2v2': 'Partnerships', players: 'Players' },
    scoringRules: false,
    raceToTarget: false,
    skunk: true, // 10–0 is a skunk 🦨 (chips, standings column, achievement)
    lonersEuchres: true, // per-team 🐺 loners / 🛡️ euchres (entry, chips, Stats card)
    houseRules: true, // admins tick their table's house rules
    chrome: {
      navbar: '#2A1418',     // dark oxblood rail
      themeColor: '#2A1418',
      favicon: '/favicon-euchre.svg',
    },
    // Line-drawn spade (BottomNav SPORT_TAB_SVGS) — the ♠️ emoji is black and
    // disappeared on the dark oxblood bar.
    icons: { games: { svg: 'spade' } },
  },
};

export const DEFAULT_SPORT = 'cornhole';

// Display metadata for pool variants (used by GameCard/GameDetail badges, etc).
export const POOL_VARIANT_LABELS = {
  eight_ball:    { label: '8-Ball',        emoji: '🎱' },
  nine_ball:     { label: '9-Ball',        emoji: '9️⃣' },
  cutthroat:     { label: 'Cutthroat',     emoji: '🔪' },
  straight_pool: { label: 'Straight Pool', emoji: '🎯' },
};

/** Short human label for a game variant, or null if none/unknown. */
export function variantLabel(variant) {
  if (!variant) return null;
  const v = POOL_VARIANT_LABELS[variant];
  return v ? `${v.emoji} ${v.label}` : null;
}

// 8-ball early losses: the LOSER ended the game with a foul on the 8 — sinking
// it with their own balls still up, or scratching on it once only the 8 was
// left. Stored as games.eight_ball_end_condition.
export const EIGHT_BALL_END_CONDITIONS = [
  { key: 'sunk',    label: 'Loser sank the 8 early' },
  { key: 'scratch', label: 'Loser scratched on the 8' },
];

/**
 * One-line note for an early-loss game, e.g. "🎱 Andrew sank the 8 early · 3
 * balls left", or null for a normal finish. `loserName` is the losing side's
 * display name(s); `balls` is the loser's balls left on the table.
 */
export function earlyLossNote(condition, loserName, balls) {
  if (condition === 'scratch') return `🎱 ${loserName} scratched on the 8`;
  if (condition === 'sunk') {
    const left = balls > 0 ? ` · ${balls} ball${balls === 1 ? '' : 's'} left` : '';
    return `🎱 ${loserName} sank the 8 early${left}`;
  }
  return null;
}

// ── Stored games ─────────────────────────────────────────────────────────────
// Config objects from the server, same shape as SPORTS entries plus `custom`,
// `gameTypes`, `scoring`, `specials`, `stats`, `rules`… A league's own config
// (its formats and game length) replaces the public default while you're in it.

const stored = new Map();
let storedVersion = 0;
const listeners = new Set();
const changed = () => { storedVersion += 1; listeners.forEach((fn) => fn()); };

/** Use this league's version of a stored game from now on. */
export function registerSport(config) {
  if (!config?.key || SPORTS[config.key]) return;
  stored.set(config.key, config);
  changed();
}

/** Add the public stored games, without replacing a league's own version. */
export function registerPublicSports(configs) {
  const fresh = (configs || []).filter((c) => c?.key && !SPORTS[c.key] && !stored.has(c.key));
  if (!fresh.length) return;
  fresh.forEach((c) => stored.set(c.key, c));
  changed();
}

/** Every sport a league can be created for: built-in first, then stored games. */
export function allSports() {
  return [...Object.values(SPORTS), ...stored.values()];
}

/** Is this one of the sports that ships with the app? */
export function isBuiltIn(key) {
  return !!SPORTS[key];
}

/** Re-render when stored games arrive (for screens outside a league). */
export function useStoredSports() {
  return useSyncExternalStore(
    (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    () => storedVersion,
  );
}

// A game we have no config for yet. Neutral on purpose: it must never borrow
// Cornhole's name, rules or colours.
function unknownSport(key) {
  return {
    key,
    displayName: key.charAt(0).toUpperCase() + key.slice(1).replace(/_/g, ' '),
    emoji: '🎲',
    accent: { primary: '#475569', secondary: '#94A3B8' },
    scoreModel: 'points',
    outdoor: false,
    formats: ['1v1', '2v2'],
    formatLabels: { '1v1': 'Singles', '2v2': 'Doubles', ffa: 'Free-for-all', players: 'Players' },
    scoringRules: false,
    raceToTarget: false,
    chrome: { navbar: '#1E293B', themeColor: '#1E293B' },
    icons: { games: '🎲' },
  };
}

export function getSport(key) {
  if (!key) return SPORTS[DEFAULT_SPORT];
  return SPORTS[key] || stored.get(key) || unknownSport(key);
}

/** The full config of a stored game, or null for a built-in sport. */
export function customGame(key) {
  const s = getSport(key);
  return s.custom ? s : null;
}

/** Does this sport keep a table of named teams? */
export function hasNamedTeams(key) {
  const game = customGame(key);
  return !!game?.team?.named && game.gameTypes.includes('team');
}

/** Everything the league can log: team formats, plus 'ffa' for stored games. */
export function gameTypes(key) {
  return getSport(key).gameTypes || sportFormats(key);
}

/** Every kind of game that records and lists can be narrowed to: adds pool's cutthroat. */
export function recordTypes(key) {
  return [...gameTypes(key), ...(getSport(key).variantFormats || [])];
}

/** Team formats a sport plays, e.g. ['1v1','2v2'] or ['2v2'] (partners-only). */
export function sportFormats(key) {
  return getSport(key).formats || ['1v1', '2v2'];
}

/** Does the sport play this format ('1v1' | '2v2')? */
export function hasFormat(key, format) {
  return sportFormats(key).includes(format);
}

/** Display label for a format/view key in this sport ('1v1', '2v2', 'players'). */
export function formatLabel(key, format) {
  const labels = getSport(key).formatLabels || {};
  return labels[format] || format;
}

/**
 * The standings views a sport offers, in display order. Sports with singles
 * keep the familiar 1v1 / 2v2 pair. Partners-only sports (no 1v1) get an
 * individual 'players' view (each person's record with any partner) plus the
 * existing pair view.
 * Stored games get one view per format, then everyone's combined record. The
 * 'team' view is a table of named teams, or of everyone's team games.
 */
export function standingsViews(key) {
  const game = customGame(key);
  if (game) {
    if (game.gameTypes.length === 1) {
      if (game.gameTypes[0] === '2v2') return ['players', '2v2'];
      return game.gameTypes[0] === 'team' && game.team.named ? ['team', 'players'] : game.gameTypes;
    }
    return [...game.gameTypes, 'players'];
  }
  return hasFormat(key, '1v1') ? ['1v1', '2v2'] : ['players', '2v2'];
}

/** Default game_type for a new game/series/tournament in this sport. */
export function defaultFormat(key) {
  return sportFormats(key)[0];
}

/**
 * Apply a sport's accent to a DOM element's inline style (scoped override of the
 * shared CSS vars). Pass a ref/element when entering a league view; pass null to
 * read the default theme. Returns the style object for React inline use too.
 *
 *   const style = sportAccentStyle(league.sport);
 *   <div style={style}> ...league UI... </div>
 */
export function sportAccentStyle(sportKey) {
  const { accent } = getSport(sportKey);
  return {
    '--color-primary': accent.primary,
    '--color-secondary': accent.secondary,
  };
}
