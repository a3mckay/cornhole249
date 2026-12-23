/**
 * Form state for logging or editing a stored game: one "side" per row on the
 * form. A side is a player (singles, free-for-all), a pair, or a whole team.
 *
 *   side = {
 *     teamId: '' | id,         named teams only
 *     players: [user_id | ''], empty for a named team with nobody listed
 *     score: '' | number,
 *     place: '' | number,      games without scores
 *     rounds: null | ['' | number],   null = typing the final score instead
 *     stats: [{ hand29: 1 }],  lines up with players
 *     teamStats: { … },        stats that belong to the whole side
 *   }
 *
 * See components/StoredScoreEntry.jsx.
 */
import { judge } from './gameScoring';

export const blankSide = (size = 1) => ({
  teamId: '', players: Array(size).fill(''), score: '', place: '', rounds: null,
  stats: Array.from({ length: size }, () => ({})), teamStats: {},
});

/** Blank rows for a format, keeping any players already picked, in order. */
export function sidesFor(cfg, gameType, picked = []) {
  // Teams start empty: people are tapped in, and named teams may not list any.
  if (gameType === 'team') {
    const sides = [blankSide(0), blankSide(0)];
    if (!cfg.team.named && picked.length) sides[0] = withPlayers(sides[0], picked.slice(0, 1));
    return sides;
  }
  const count = gameType === 'ffa' ? Math.max(cfg.ffa.min, Math.min(cfg.ffa.max, picked.length)) : 2;
  const size = gameType === '2v2' ? 2 : 1;
  const sides = Array.from({ length: count }, () => blankSide(size));
  // Fill the first player of every side before anyone's partner.
  const seats = Array.from({ length: size }, (_, m) => sides.map((_s, i) => [i, m])).flat();
  picked.slice(0, seats.length).forEach((id, n) => { sides[seats[n][0]].players[seats[n][1]] = id; });
  return sides;
}

/** The same side with these players, keeping the stats of anyone who stays. */
export function withPlayers(side, players) {
  return { ...side, players, stats: players.map((id) => side.stats[side.players.indexOf(id)] || {}) };
}

export const pickedPlayers = (sides) => sides.flatMap((s) => s.players).filter(Boolean);

const filled = (n) => n !== '' && n != null;

/** Has everything needed to work out a result been filled in? */
export function sidesComplete(sides) {
  return sides.every((s) => (s.rounds ? s.rounds.length > 0 && s.rounds.every(filled) : filled(s.score)))
    || sides.every((s) => filled(s.place));
}

/** Rows for a saved game (or a series' fixed sides, which have no scores yet). */
export function sidesFromGame(cfg, game) {
  const { game_type: gameType, participants } = game;
  const isFfa = gameType === 'ffa';
  const groups = isFfa
    ? [...participants].sort((a, b) => a.placement - b.placement).map((p) => [p])
    : [1, 2].map((team) => participants.filter((p) => p.team === team));
  const pick = (stats, owner) => Object.fromEntries(cfg.stats
    .filter((stat) => stats?.[stat.key] && (isFfa || stat.owner === owner))
    .map((stat) => [stat.key, stats[stat.key]]));
  const winner = game.winner_team ?? null;
  return groups.map((members, i) => {
    const first = members[0];
    const rounds = (game.rounds || []).filter((r) => (isFfa ? r.user_id === first.user_id : r.team === i + 1)).map((r) => r.score);
    const place = isFfa ? first.placement
      : first ? (first.is_winner == null ? '' : first.is_winner || first.is_draw ? 1 : 2)
        : winner === null ? '' : (winner === 0 || winner === i + 1 ? 1 : 2);
    return {
      teamId: (!isFfa && game[`team${i + 1}_id`]) || '',
      teamName: (!isFfa && game[`team${i + 1}_name`]) || '',
      players: members.map((p) => p.user_id),
      score: first?.score ?? (isFfa ? '' : game[`team${i + 1}_score`] ?? ''),
      place: place ?? '',
      rounds: rounds.length ? rounds : null,
      stats: members.map((p) => pick(p.stats, 'player')),
      teamStats: isFfa ? {} : pick(first ? first.stats : game.team_stats?.[i + 1], 'team'),
    };
  });
}

/** What still needs fixing before this can be saved, or null. */
export function sidesError(cfg, gameType, sides) {
  const ids = sides.flatMap((s) => s.players);
  if (gameType === 'team') {
    const { min, max, uneven, named } = cfg.team;
    const sizes = sides.map((s) => s.players.length);
    if (named && sides.some((s) => s.teamId) && !sides.every((s) => s.teamId)) return 'Pick both teams';
    if (named && sides[0].teamId && sides[0].teamId === sides[1].teamId) return "A team can't play itself";
    const nobody = sizes.every((n) => n === 0);
    if (nobody && !sides.every((s) => s.teamId)) return named ? 'Pick both teams' : 'Choose the players on each team';
    if (!nobody) {
      if (sizes.includes(0)) return named ? 'Add the players for both teams, or for neither' : 'Choose the players on each team';
      if (Math.min(...sizes) < min || Math.max(...sizes) > max) {
        return min === max ? `Each team needs exactly ${min} players` : `Each team needs ${min} to ${max} players`;
      }
      if (!uneven && sizes[0] !== sizes[1]) return 'Both teams need the same number of players';
    }
  } else if (ids.some((id) => !id)) return 'Select all players';
  if (new Set(ids).size !== ids.length) return 'Each player can only be picked once';
  return judge(cfg, gameType, sides).error || null;
}

const result = (side) => (side.rounds ? { rounds: side.rounds } : { ...(filled(side.score) ? { score: side.score } : {}), ...(filled(side.place) ? { place: side.place } : {}) });

/** The players part of a POST /games body. */
export function sidesPayload(gameType, sides) {
  if (gameType === 'ffa') {
    return { players: sides.map((s) => ({ user_id: s.players[0], ...result(s), stats: { ...s.stats[0], ...s.teamStats } })) };
  }
  const people = (side) => side.players.map((user_id, i) => ({ user_id, stats: side.stats[i] }));
  return {
    team1: people(sides[0]),
    team2: people(sides[1]),
    sides: sides.map((s) => ({ ...result(s), stats: s.teamStats, ...(s.teamId ? { team_id: s.teamId } : {}) })),
  };
}

/** The players part of a PATCH /games/:id body: everyone in the game. */
export function editPayload(gameType, sides) {
  const { players, team1, team2, sides: results } = sidesPayload(gameType, sides);
  return gameType === 'ffa'
    ? { players }
    : { ...(team1.length ? { players: [...team1, ...team2] } : {}), sides: results };
}
