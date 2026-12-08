/**
 * Euchre scoring rules (EUCHRE_PLAN.md §2.1) — pure, DB-free.
 * Mirrored on the client in client/src/lib/euchre.js; keep the two in sync.
 *
 *   - Partners only (2v2). Games are to 10.
 *   - The winning team finishes on 10–13 (a team on 9 can march for 2 → 11,
 *     or make a lone march for 4 → 13). The losing team finishes on 0–9.
 *   - Loners (lone hands made) and euchres (times a team euchred the callers)
 *     are optional per-team counts. Every made loner is worth at least 1 point
 *     and every euchre at least 2, so loners + 2 × euchres can't exceed that
 *     team's points — this catches typos.
 *   - Skunk = the losing team scored 0. Nail-biter = a one-point game (10–9).
 */

const TARGET = 10;
// House rules an admin can tick for their league (shown on the rules page).
const HOUSE_RULE_KEYS = ['stick_the_dealer', 'farmers_hand', 'defending_alone', 'canadian_loner'];
const MAX_WIN = 13;
const MAX_LOSE = TARGET - 1;

/** Parse an optional count: blank/null → 0; otherwise a whole number ≥ 0, or NaN. */
function toCount(v) {
  if (v === undefined || v === null || v === '') return 0;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : NaN;
}

/**
 * Validate a finished euchre game. Returns an error message, or null if valid.
 * Scores are team totals; counts default to 0.
 */
function validateEuchreResult({ t1Score, t2Score, t1Loners = 0, t1Euchres = 0, t2Loners = 0, t2Euchres = 0 }) {
  const s1 = Number(t1Score);
  const s2 = Number(t2Score);
  if (!Number.isInteger(s1) || !Number.isInteger(s2) || s1 < 0 || s2 < 0) {
    return 'Scores must be whole numbers (0 or more)';
  }
  if (s1 === s2) return 'Games cannot end in a tie';
  const win = Math.max(s1, s2);
  const lose = Math.min(s1, s2);
  if (win < TARGET) return `The winning team must reach ${TARGET}`;
  if (win > MAX_WIN) return `A euchre game can't finish above ${MAX_WIN} (9 plus a lone-hand march)`;
  if (lose > MAX_LOSE) return `The losing team must finish on ${MAX_LOSE} or fewer`;

  const counts = [toCount(t1Loners), toCount(t1Euchres), toCount(t2Loners), toCount(t2Euchres)];
  if (counts.some((n) => Number.isNaN(n))) return 'Loners and euchres must be whole numbers (0 or more)';
  const [l1, e1, l2, e2] = counts;
  const teamCheck = (label, loners, euchres, score) => {
    const min = loners + 2 * euchres;
    if (min > score) {
      return `${label}: ${loners} loner${loners === 1 ? '' : 's'} and ${euchres} euchre${euchres === 1 ? '' : 's'} are worth at least ${min} points, but they finished on ${score}`;
    }
    return null;
  };
  return teamCheck('Team 1', l1, e1, s1) || teamCheck('Team 2', l2, e2, s2);
}

/** The losing team scored 0. */
function isSkunk(winScore, loseScore) {
  return Number(loseScore) === 0 && Number(winScore) >= TARGET;
}

/** Decided by a single point (only 10–9 is possible). */
function isNailBiter(winScore, loseScore) {
  return Number(winScore) - Number(loseScore) === 1;
}

module.exports = { TARGET, MAX_WIN, MAX_LOSE, HOUSE_RULE_KEYS, toCount, validateEuchreResult, isSkunk, isNailBiter };
