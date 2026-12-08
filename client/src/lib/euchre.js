/**
 * Euchre scoring rules + display helpers. Mirrors server/lib/euchre.js (the
 * server is the source of truth; this gives instant, friendly errors).
 *
 *   - Partners only. Games are to 10; the winning team finishes on 10–13, the
 *     losing team on 0–9.
 *   - Loners / euchres are optional per-team counts; loners + 2 × euchres can't
 *     exceed that team's points (each loner ≥ 1 pt, each euchre ≥ 2 pts).
 *   - Skunk 🦨 = the losers scored 0. Nail-biter 😬 = a one-point game (10–9).
 */

export const TARGET = 10;
export const MAX_WIN = 13;
export const MAX_LOSE = TARGET - 1;

export function toCount(v) {
  if (v === undefined || v === null || v === '') return 0;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : NaN;
}

/** Returns an error message, or null if the result is a valid euchre game. */
export function validateEuchreResult({ t1Score, t2Score, t1Loners = 0, t1Euchres = 0, t2Loners = 0, t2Euchres = 0 }, names = {}) {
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
  return teamCheck(names.team1 || 'Team 1', l1, e1, s1) || teamCheck(names.team2 || 'Team 2', l2, e2, s2);
}

export const isSkunk = (winScore, loseScore) => Number(loseScore) === 0 && Number(winScore) >= TARGET;
export const isNailBiter = (winScore, loseScore) => Number(winScore) - Number(loseScore) === 1;

/** Chip text for a team's loners / euchres, or null when there are none. */
export const lonerChip = (n) => (n > 0 ? `🐺 Loner${n > 1 ? ` ×${n}` : ''}` : null);
export const euchreChip = (n) => (n > 0 ? `🛡️ Euchred them${n > 1 ? ` ×${n}` : ''}` : null);

/**
 * Whole-game flourish line for a finished euchre game, or null.
 * (Wording signed off by Andrew 2026-12-08: "🦨 Skunked!", "😬 Nail-biter".)
 * `loserName` is kept for callers but no longer shown.
 */
export function gameFlourish(winScore, loseScore, loserName) { // eslint-disable-line no-unused-vars
  if (isSkunk(winScore, loseScore)) return '🦨 Skunked!';
  if (isNailBiter(winScore, loseScore)) return '😬 Nail-biter';
  return null;
}

// House rules an admin can tick in League Settings (keys match the server's
// HOUSE_RULE_KEYS in server/lib/euchre.js). Shown on the league's rules page.
export const HOUSE_RULES = [
  {
    key: 'stick_the_dealer',
    label: 'Stick the dealer',
    emoji: '📌',
    text: 'If all four players pass in both rounds, the dealer must name trump — no redeal.',
  },
  {
    key: 'farmers_hand',
    label: "Farmer's hand",
    emoji: '🌾',
    text: "A player dealt three 9s and/or 10s can call \"farmer's hand\", show those three cards, and swap them for the three face-down cards in the kitty.",
  },
  {
    key: 'defending_alone',
    label: 'Defending alone',
    emoji: '🛡️',
    text: 'A defender may also go alone against the makers. If a lone defender euchres them, it scores 4 points instead of 2.',
  },
  {
    key: 'canadian_loner',
    label: 'Canadian loner',
    emoji: '🍁',
    text: "If the dealer's partner orders the dealer up, that partner must play the hand alone.",
  },
];
