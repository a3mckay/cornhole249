/**
 * Sport-config registry — the multi-sport keystone.
 *
 * Single source of truth for per-sport identity, theming, score model, allowed
 * formats/variants, and ELO margin math. Mirrored on the client as
 * `client/src/sports.js` (light theming reads `accent`); keep the two in sync.
 *
 * Design rules:
 *  - This module has NO internal deps (elo.js imports sports.js, never the
 *    reverse) — avoids a require cycle.
 *  - Adding a sport = one entry here + (when that sport is built) a
 *    game-extension migration. Cornhole is the only behaviorally-live sport in
 *    Phase 1; pool's entry is staged for Phase 2 wiring.
 *
 * See MULTISPORT_MERGE_PLAN.md §2.2.
 */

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

/** Resolve a sport entry by key, falling back to cornhole for unknown/missing. */
function getSport(key) {
  return SPORTS[key] || SPORTS[DEFAULT_SPORT];
}

/**
 * Is `key` a sport that is actually built and wired into the registry?
 *
 * Note: the leagues.sport CHECK constraint (migration 019) lists *planned*
 * sports too (pingpong, crokinole, …), but those have no game support yet.
 * League creation must validate against what's LIVE — i.e. the registry keys —
 * so a user can't self-serve a league for a sport that can't record a game.
 * Object.keys(SPORTS) is always a subset of the CHECK list, so a valid value
 * here always passes the DB constraint.
 */
function isLiveSport(key) {
  return Object.prototype.hasOwnProperty.call(SPORTS, key);
}

/** Team formats a sport plays (e.g. ['1v1','2v2'], or ['2v2'] for partners-only). */
function sportFormats(key) {
  return getSport(key).formats || ['1v1', '2v2'];
}

/** Does `key` play `format` ('1v1' | '2v2')? */
function hasFormat(key, format) {
  return sportFormats(key).includes(format);
}

/** Display label for a format/view ('1v1' | '2v2' | 'players') in this sport. */
function formatLabel(key, format) {
  const labels = getSport(key).formatLabels || {};
  return labels[format] || format;
}

/** Every game_type the games POST accepts for this sport. */
function allowedGameTypes(key) {
  const s = getSport(key);
  return s.gameTypes || s.formats || ['1v1', '2v2'];
}

module.exports = {
  SPORTS,
  DEFAULT_SPORT,
  getSport,
  isLiveSport,
  sportFormats,
  hasFormat,
  formatLabel,
  allowedGameTypes,
  pointMarginMultiplier,
  ballsRemainingMultiplier,
};
