/**
 * Sport-config registry — the multi-sport keystone.
 *
 * Single source of truth for per-sport identity, theming, score model, allowed
 * formats/variants, and ELO margin math. Mirrored on the client as
 * `client/src/sports.js` (light theming reads `accent`); keep the two in sync.
 *
 * Design rules:
 *  - This module only depends on gameDefs.js, which is pure (elo.js imports
 *    sports.js, never the reverse) — avoids a require cycle.
 *  - Cornhole, Pool and Euchre are hand-built entries here. Every other game is
 *    a definition in the `sports` table, loaded into STORED by
 *    lib/storedGames.js at startup and turned into the same shape.
 *  - A stored game's formats and limits depend on the LEAGUE's settings. When
 *    you have a league row, use leagueSport(league), not getSport(league.sport).
 *
 * See MULTISPORT_MERGE_PLAN.md §2.2 and GAME_CREATOR_PLAN.md §2.
 */

const { resolveDefinition, marginMultiplier } = require('./gameDefs');

// --- Margin multipliers (pure functions, shared by registry entries) ---------

/**
 * Cornhole/points margin multiplier.
 * Scales K between 1.0× (1-point win) and 1.5× (shutout).
 * Identical to the legacy elo.js `marginMultiplier` — cornhole stays
 * byte-identical. Tolerates undefined scores (margin → 0 → 1.0×).
 */
function pointMarginMultiplier(winnerScore, loserScore) {
  const margin = Math.max(0, (winnerScore || 0) - (loserScore || 0));
  return Math.min(1.5, 1 + (margin / 22) * 1.1);
}

/**
 * Pool balls-remaining margin proxy (loser's balls still on the table).
 * poolMarginMultiplier(balls) = min(1.5, 1 + max(0, balls)/10).
 * Used by 8-ball/9-ball/straight; cutthroat is flat 1× (no margin).
 */
function ballsRemainingMultiplier(ballsRemaining) {
  const balls = Math.max(0, ballsRemaining || 0);
  return Math.min(1.5, 1 + balls / 10);
}

// --- Registry ----------------------------------------------------------------

const SPORTS = {
  cornhole: {
    key: 'cornhole',
    displayName: 'Cornhole',
    emoji: '🌽',
    accent: { primary: '#3A6B35', secondary: '#D48B2D' },
    outdoor: true, // weather is relevant — fetched + shown for cornhole games
    scoreModel: 'points', // race to 21 (rules-dependent)
    // Team formats (drive every 1v1/2v2 toggle). `gameTypes` = every value the
    // games POST accepts for this sport (formats + sport-specific extras).
    formats: ['1v1', '2v2'],
    gameTypes: ['1v1', '2v2'],
    formatLabels: { '1v1': '1v1', '2v2': '2v2', players: 'Players' },
    // Capabilities — gate features on these, never on `sport !== 'pool'`.
    scoringRules: true,   // Hamilton / ACA / Custom point rules (cornhole only)
    raceToTarget: false,  // per-league "Race to Rack #" setting (pool only)
    variants: null,
    /**
     * marginFn(winnerRow, loserRow, game) -> multiplier.
     * Cornhole = point margin off the participant scores. Identical to the
     * legacy hardcoded path.
     */
    marginFn(winnerRow, loserRow /* , game */) {
      return pointMarginMultiplier(
        winnerRow ? winnerRow.score : 0,
        loserRow ? loserRow.score : 0
      );
    },
  },

  // Phase 2 (staged — not yet wired into routes/migrations). The marginFn here
  // is the intended behavior; cutthroat resolves to 1× once `game_variant`
  // lands. Pool reads the LOSER's balls_remaining as the margin proxy.
  pool: {
    key: 'pool',
    displayName: 'Pool',
    emoji: '🎱',
    accent: { primary: '#1f5c3d', secondary: '#caa45a' },
    outdoor: false, // indoor — no weather fetch, no weather card
    scoreModel: 'racks',
    formats: ['1v1', '2v2'],
    // Cutthroat is a variant with its own game_type (1 winner vs 2 losers).
    gameTypes: ['1v1', '2v2', 'cutthroat'],
    formatLabels: { '1v1': 'Singles', '2v2': 'Doubles', players: 'Players' },
    scoringRules: false,
    raceToTarget: true,
    variants: ['eight_ball', 'nine_ball', 'cutthroat', 'straight_pool'],
    variantLabels: { eight_ball: '8-Ball', nine_ball: '9-Ball', cutthroat: 'Cutthroat', straight_pool: 'Straight Pool' },
    marginFn(winnerRow, loserRow, game) {
      const variant = game && game.game_variant;
      // Cutthroat: pure win/loss, no margin.
      if (variant === 'cutthroat') return 1;
      // 8-ball: margin proxy is the loser's balls left on the table.
      if (variant === 'eight_ball') {
        return ballsRemainingMultiplier(loserRow ? loserRow.balls_remaining : 0);
      }
      // 9-ball / straight pool (and any future racks-based variant): margin is
      // the racks/points gap, reusing the cornhole points curve.
      return pointMarginMultiplier(
        winnerRow ? winnerRow.score : 0,
        loserRow ? loserRow.score : 0
      );
    },
  },

  // Sport #3 (EUCHRE_PLAN.md). Partners only, games to 10, winner finishes on
  // 10–13, loser 0–9 (rules in lib/euchre.js). Margin uses the cornhole points
  // curve, which gives exactly the agreed swings: 10–9 = 1.05×, 10–5 = 1.25×,
  // a 10–0 skunk = the 1.5× cap.
  euchre: {
    key: 'euchre',
    displayName: 'Euchre',
    emoji: '♠️',
    accent: { primary: '#8E1B2C', secondary: '#C9A227' },
    outdoor: false, // indoor — no weather fetch / card / location prompt
    scoreModel: 'points',
    formats: ['2v2'],
    gameTypes: ['2v2'],
    formatLabels: { '2v2': 'Partnerships', players: 'Players' },
    scoringRules: false,
    raceToTarget: false,
    skunk: true, // a 10–0 shutout is a "skunk" (replaces the Shutout achievement)
    lonersEuchres: true, // per-team 🐺 loners / 🛡️ euchres logged with each game
    variants: null,
    marginFn(winnerRow, loserRow /* , game */) {
      return pointMarginMultiplier(
        winnerRow ? winnerRow.score : 0,
        loserRow ? loserRow.score : 0
      );
    },
  },
};

const DEFAULT_SPORT = 'cornhole';

// A key nothing knows about: a stored game that failed to load, or bad data.
// It used to fall back to Cornhole, which would have shown and scored somebody's
// league as the wrong game. This plays nothing and says nothing misleading.
const UNKNOWN_SPORT = {
  key: 'unknown',
  displayName: 'Game',
  emoji: '🎲',
  accent: { primary: '#4A3728', secondary: '#D48B2D' },
  outdoor: false,
  scoreModel: 'points',
  formats: [],
  gameTypes: [],
  formatLabels: { players: 'Players' },
  scoringRules: false,
  raceToTarget: false,
  variants: null,
  unknown: true,
  marginFn: () => 1,
};

// --- Stored games ------------------------------------------------------------

const STORED = new Map(); // key -> { def, version, status }
const resolvedCache = new Map(); // "key|version|settings" -> config

/** Replace every stored game (called by lib/storedGames.js). */
function setStoredSports(rows) {
  STORED.clear();
  resolvedCache.clear();
  for (const r of rows) STORED.set(r.key, { def: r.def, version: r.version, status: r.status });
}

const isBuiltIn = (key) => Object.prototype.hasOwnProperty.call(SPORTS, key);
const isStoredSport = (key) => !isBuiltIn(key) && STORED.has(key);
const storedDefinition = (key) => (isStoredSport(key) ? STORED.get(key).def : null);

/** JSONB arrives as an object from Postgres and as text from SQLite. */
function parseSettings(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw) || null; } catch (_) { return null; }
}

function storedConfig(key, rawSettings) {
  const { def, version, status } = STORED.get(key);
  const settings = parseSettings(rawSettings);
  const cacheKey = `${key}|${version}|${JSON.stringify(settings)}`;
  let cfg = resolvedCache.get(cacheKey);
  if (!cfg) {
    cfg = {
      ...resolveDefinition(def, settings, version),
      status,
      // Scaled per game, and by the settings THIS game was played under: a
      // 61-point game has a smaller "blowout" than a 121-point one.
      marginFn(winnerRow, loserRow, game) {
        const played = game?.sport_settings_json ? storedConfig(key, game.sport_settings_json) : cfg;
        return marginMultiplier(played.scoring, winnerRow?.score, loserRow?.score);
      },
    };
    resolvedCache.set(cacheKey, cfg);
  }
  return cfg;
}

/**
 * Resolve a sport by key. Missing key → cornhole (rows from before leagues had
 * a sport); a key nothing knows → UNKNOWN_SPORT. Passing a config returns it,
 * so the format helpers below take either.
 */
function getSport(key) {
  if (key && typeof key === 'object') return key;
  if (!key) return SPORTS[DEFAULT_SPORT];
  if (isBuiltIn(key)) return SPORTS[key];
  if (STORED.has(key)) return storedConfig(key, null);
  return UNKNOWN_SPORT;
}

/** The sport as THIS league plays it (its formats, game length, …). */
function leagueSport(league) {
  const key = league?.sport || DEFAULT_SPORT;
  return isStoredSport(key) ? storedConfig(key, league.sport_settings_json) : getSport(key);
}

/** A stored game's rules as they were when this game was logged. */
function sportForGame(key, game) {
  return isStoredSport(key) ? storedConfig(key, game?.sport_settings_json) : getSport(key);
}

/** Can anyone start a league of this sport? */
function isLiveSport(key) {
  return isBuiltIn(key) || STORED.get(key)?.status === 'public';
}

/** Stored games anyone can pick, as plain configs, by name. */
function publicStoredSports() {
  return [...STORED.keys()]
    .filter((k) => !isBuiltIn(k) && STORED.get(k).status === 'public')
    .map((k) => storedConfig(k, null))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** Team formats a sport plays (e.g. ['1v1','2v2'], or ['2v2'] for partners-only). */
function sportFormats(sport) {
  return getSport(sport).formats || ['1v1', '2v2'];
}

/** Does this sport play `format` ('1v1' | '2v2')? */
function hasFormat(sport, format) {
  return sportFormats(sport).includes(format);
}

/** Display label for a format/view ('1v1' | '2v2' | 'ffa' | 'players') in this sport. */
function formatLabel(sport, format) {
  const labels = getSport(sport).formatLabels || {};
  return labels[format] || format;
}

/** Every game_type the games POST accepts for this sport. */
function allowedGameTypes(sport) {
  const s = getSport(sport);
  return s.gameTypes || s.formats || ['1v1', '2v2'];
}

/**
 * Which games make up a league's headline table (Home, previews, share cards):
 * singles where the sport has them, otherwise every game. Stored games always
 * use every game, since a three-player night shouldn't vanish from the table.
 */
function headlineView(sport) {
  const s = getSport(sport);
  if (s.custom) return s.gameTypes.length === 1 && s.gameTypes[0] === '1v1' ? '1v1' : 'players';
  return hasFormat(s, '1v1') ? '1v1' : 'players';
}

module.exports = {
  SPORTS,
  DEFAULT_SPORT,
  UNKNOWN_SPORT,
  setStoredSports,
  isStoredSport,
  storedDefinition,
  publicStoredSports,
  getSport,
  leagueSport,
  sportForGame,
  isLiveSport,
  sportFormats,
  hasFormat,
  formatLabel,
  allowedGameTypes,
  headlineView,
  pointMarginMultiplier,
  ballsRemainingMultiplier,
};
