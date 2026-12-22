/**
 * Form state for logging or editing a stored game: one "side" per row on the
 * form. A side is a player (singles, free-for-all) or a pair (partners).
 *
 *   side = { players: [user_id], score: '' | number, stats: [{ hand29: 1 }] }
 *
 * `players` and `stats` line up by index. See components/StoredScoreEntry.jsx.
 */
import { scoreError } from './gameScoring';

const newSide = (size) => ({ players: Array(size).fill(''), score: '', stats: Array.from({ length: size }, () => ({})) });

/** Blank rows for a format, keeping any players already picked, in order. */
export function sidesFor(cfg, gameType, picked = []) {
  const count = gameType === 'ffa' ? Math.max(cfg.ffa.min, Math.min(cfg.ffa.max, picked.length)) : 2;
  const size = gameType === '2v2' ? 2 : 1;
  const sides = Array.from({ length: count }, () => newSide(size));
  // Fill the first player of every side before anyone's partner.
  const seats = Array.from({ length: size }, (_, m) => sides.map((_s, i) => [i, m])).flat();
  picked.slice(0, seats.length).forEach((id, n) => { sides[seats[n][0]].players[seats[n][1]] = id; });
  return sides;
}

export const pickedPlayers = (sides) => sides.flatMap((s) => s.players).filter(Boolean);

/** Rows for a saved game (or a series' fixed sides, which have no scores yet). */
export function sidesFromParticipants(cfg, gameType, participants) {
  const groups = gameType === 'ffa'
    ? [...participants].sort((a, b) => a.placement - b.placement).map((p) => [p])
    : [1, 2].map((team) => participants.filter((p) => p.team === team));
  return groups.map((members) => ({
    players: members.map((p) => p.user_id),
    score: members[0]?.score ?? '',
    stats: members.map((p, i) => Object.fromEntries(
      cfg.stats
        .filter((stat) => p.stats?.[stat.key] && (i === 0 || stat.owner === 'player'))
        .map((stat) => [stat.key, p.stats[stat.key]]),
    )),
  }));
}

/** What still needs fixing before this can be saved, or null. */
export function sidesError(cfg, gameType, sides) {
  const ids = sides.flatMap((s) => s.players);
  if (ids.some((id) => !id)) return 'Select all players';
  if (new Set(ids).size !== ids.length) return 'Each player can only be picked once';
  return scoreError(cfg, sides.map((s) => s.score), gameType);
}

/** The players part of a POST /games body. */
export function sidesPayload(gameType, sides) {
  const rows = (side) => side.players.map((user_id, i) => ({ user_id, score: side.score, stats: side.stats[i] }));
  return gameType === 'ffa'
    ? { players: sides.flatMap(rows) }
    : { team1: rows(sides[0]), team2: rows(sides[1]) };
}

/** The players part of a PATCH /games/:id body: everyone in the game. */
export function editPayload(sides) {
  return { players: sidesPayload('ffa', sides).players };
}
