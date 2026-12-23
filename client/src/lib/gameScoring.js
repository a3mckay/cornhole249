/**
 * Live feedback while a score is typed, for stored games. Mirrors judge,
 * scoreError, specialsFor and specialsInGame in server/lib/gameDefs.js; the
 * server has the final say. Both run server/__tests__/shared/scoringCases.json,
 * so change them together.
 *
 * `cfg` is a stored game's config (customGame(sport) in sports.js).
 */

const MAX_SCORE = 99999;

const isInt = Number.isInteger;

/** Scores that mean something, as opposed to just who won or in what order. */
export const hasScores = (cfg) => cfg.result !== 'places' && cfg.result !== 'win';

const sideWord = (gameType) => (gameType === '2v2' || gameType === 'team' ? 'team' : 'player');

/** What's wrong with these scores, or null. One entry per team/player. */
export function scoreError(cfg, scores, gameType) {
  const s = cfg.scoring;
  const who = sideWord(gameType);
  if (scores.some((n) => !isInt(n))) return `Enter a score for every ${who}`;
  if (scores.some((n) => Math.abs(n) > MAX_SCORE)) return 'Score seems too high';
  if (!s.negatives && scores.some((n) => n < 0)) return "Scores can't be negative";
  const low = cfg.result === 'low';
  const best = low ? Math.min(...scores) : Math.max(...scores);
  const losers = scores.filter((n) => n !== best);
  const tied = scores.length - losers.length > 1;
  if (tied && !s.ties) {
    return s.winMin != null && (low ? best <= s.winMin : best >= s.winMin) ? `Only one ${who} can reach ${best}` : 'Games cannot end in a tie';
  }
  // A draw has no winner, so the winning score doesn't apply to it.
  if (!tied) {
    if (s.winMin != null && s.winMin === s.winMax && best !== s.winMin) return `The winner must finish on ${s.winMin}`;
    if (s.winMin != null && best < s.winMin) return `The winner needs at least ${s.winMin}`;
    if (s.winMax != null && best > s.winMax) return `The winner can't have more than ${s.winMax}`;
    if (s.winBy > 1 && losers.some((n) => Math.abs(best - n) < s.winBy)) return `The winner must win by at least ${s.winBy}`;
  }
  if (s.loseMin != null && losers.some((n) => n < s.loseMin)) return `Losing scores must be at least ${s.loseMin}`;
  if (s.loseMax != null && losers.some((n) => n > s.loseMax)) return `Losing scores can't be more than ${s.loseMax}`;
  return null;
}

function roundsError(cfg, rounds) {
  const r = cfg.rounds;
  if (!r) return "This game isn't scored round by round";
  const played = rounds[0]?.length || 0;
  if (!played || rounds.some((list) => !Array.isArray(list) || list.length !== played || list.some((n) => !isInt(n)))) {
    return `Fill in every ${r.name.toLowerCase()}`;
  }
  if (played > r.max) return `No more than ${r.max} ${r.plural.toLowerCase()}`;
  if (rounds.flat().some((n) => Math.abs(n) > MAX_SCORE)) return 'Score seems too high';
  if (!cfg.scoring.negatives && rounds.flat().some((n) => n < 0)) return "Scores can't be negative";
  return null;
}

/** Each side's total from its rounds: added up, or how many it won outright. */
export function roundTotals(cfg, rounds) {
  if (cfg.rounds.total !== 'won') return rounds.map((list) => list.reduce((sum, n) => sum + n, 0));
  const pick = cfg.rounds.best === 'low' ? Math.min : Math.max;
  return rounds.map((list) => list.filter((n, i) => {
    const all = rounds.map((other) => other[i]);
    return n === pick(...all) && all.filter((x) => x === n).length === 1;
  }).length);
}

/** Finishing places, best score first. Level scores share a place: 1, 2, 2. */
export function placesFor(scores, result = 'high') {
  return scores.map((s) => 1 + scores.filter((o) => (result === 'low' ? o < s : o > s)).length);
}

/**
 * Who came where. One entry per side: { score }, { rounds } or { place }.
 * Returns { error } or { scores, places, draw }.
 */
export function judge(cfg, gameType, sides) {
  let scores;
  let places;
  if (hasScores(cfg)) {
    scores = sides.map((s) => s.score);
    if (sides.some((s) => s.rounds?.length)) {
      const rounds = sides.map((s) => s.rounds || []);
      const error = roundsError(cfg, rounds);
      if (error) return { error };
      scores = roundTotals(cfg, rounds);
    }
    const error = scoreError(cfg, scores, gameType);
    if (error) return { error };
    places = placesFor(scores, cfg.result);
  } else {
    const given = sides.map((s) => s.place);
    const ordered = cfg.result === 'places' && gameType === 'ffa';
    if (given.some((p) => !isInt(p) || p < 1) || !given.includes(1)) {
      return { error: ordered ? 'Give every player a finishing place' : 'Pick who won' };
    }
    places = placesFor(given, 'low');
    if (given.filter((p) => p === 1).length > 1 && !cfg.scoring.ties) {
      return { error: gameType === 'ffa' ? 'Only one player can finish first' : 'Games cannot end in a tie' };
    }
    if (ordered && given.some((p, i) => p !== places[i])) return { error: "Finishing places can't skip a number" };
    scores = null;
  }
  const draw = places.filter((p) => p === 1).length > 1;
  return { scores: scores || places.map((p) => (p === 1 && !draw ? 1 : 0)), places, draw };
}

const severity = (s) => s.loserUnder ?? -s.loserOver;
const bySeverity = (a, b) => severity(a) - severity(b);

/** Every special result a losing score triggers, most severe first. */
export function specialsFor(cfg, loserScore) {
  if (!hasScores(cfg)) return [];
  return cfg.specials
    .filter((s) => (s.loserUnder != null ? loserScore < s.loserUnder : loserScore > s.loserOver))
    .sort(bySeverity);
}

/**
 * Special results saved on a game: for each beaten player, the most severe one.
 * Read from the saved stats, never re-worked from the score, so a league that
 * changes its game length doesn't rewrite old results.
 * Returns [{ special, players: [participant] }].
 */
export function specialsInGame(cfg, participants) {
  const severe = [...cfg.allSpecials].sort(bySeverity);
  return severe
    .map((special) => ({
      special,
      players: participants.filter((p) => severe.find((s) => p.stats?.[`${s.key}:against`])?.key === special.key),
    }))
    .filter((r) => r.players.length);
}

/** "🦨 Sam & Jo skunked" lines for a saved game. */
export function specialLines(cfg, participants) {
  return specialsInGame(cfg, participants).map(({ special, players }) => (
    `${special.emoji} ${players.map((p) => p.display_name).join(' & ')} ${special.verb || special.name.toLowerCase()}`
  ));
}

const statChip = (stat, n) => (n ? [`${stat.emoji} ${stat.name}${n > 1 ? ` ×${n}` : ''}`] : []);

/**
 * Chips for extra stats recorded for these players: "🌟 29 hand", "🎯 180s ×3".
 * `teamStats` are the ones on a named team whose players weren't listed.
 */
export function statChips(cfg, players, teamStats = null) {
  const of = (source, stat) => Number(source?.[stat.key]) || 0;
  return cfg.stats.flatMap((stat) => statChip(
    stat,
    // Everyone on a side carries its team stats, so read those only once.
    stat.owner === 'team'
      ? of(players[0]?.stats ?? teamStats, stat)
      : players.reduce((sum, p) => sum + of(p.stats, stat), of(teamStats, stat)),
  ));
}

/** "29 hand" → "29 hands", but "Blank ends" stays as it is. */
export const pluralName = (name) => (/s$/i.test(name) ? name : `${name}s`);

/** "Al", "Al & Bo", "Al, Bo & Cy" */
export const joinNames = (names) => (names.length < 3 ? names.join(' & ') : `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`);

/**
 * The two sides of a saved game: { sides: [one, two], winner: 1 | 2 | 0 (draw) },
 * each side { players, team, name, score }. `score` is null for sports without
 * one. Works for games logged by team name alone.
 */
export function gameSides(game, cfg) {
  const all = game.participants || [];
  const [one, two] = [1, 2].map((t) => {
    const players = all.filter((p) => p.team === t);
    const team = game[`team${t}_id`] ? { id: game[`team${t}_id`], name: game[`team${t}_name`] || 'Team' } : null;
    return {
      players, team,
      name: team?.name || joinNames(players.map((p) => p.display_name)),
      score: cfg && !hasScores(cfg) ? null : players[0]?.score ?? game[`team${t}_score`] ?? 0,
      stats: game.team_stats?.[t] || null,
    };
  });
  const [a, b] = [one.players[0], two.players[0]];
  const winner = a && b
    ? (a.is_winner === 1 ? 1 : a.is_draw === 1 ? 0 : 2)
    : (game.winner_team ?? null);
  return { sides: [one, two], winner };
}

const MEDALS = { 1: '🥇', 2: '🥈', 3: '🥉' };
/** "🥇 1st", "4th" */
export function placeLabel(place) {
  const tens = place % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[place % 10] || 'th');
  return `${MEDALS[place] ? `${MEDALS[place]} ` : ''}${place}${suffix}`;
}
