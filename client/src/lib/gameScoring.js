/**
 * Live feedback while a score is typed, for stored games. Mirrors scoreError,
 * specialsFor, specialsInGame and placesFor in server/lib/gameDefs.js; the
 * server has the final say. Both run server/__tests__/shared/scoringCases.json,
 * so change them together.
 *
 * `cfg` is a stored game's config (customGame(sport) in sports.js).
 */

const MAX_SCORE = 99999;

/** What's wrong with these scores, or null. One entry per team/player. */
export function scoreError(cfg, scores, gameType) {
  const s = cfg.scoring;
  const who = gameType === '2v2' ? 'team' : 'player';
  if (scores.some((n) => !Number.isInteger(n))) return `Enter a score for every ${who}`;
  if (scores.some((n) => Math.abs(n) > MAX_SCORE)) return 'Score seems too high';
  const best = Math.max(...scores);
  if (scores.filter((n) => n === best).length > 1) {
    return s.winMin != null && best >= s.winMin ? `Only one ${who} can reach ${best}` : 'Games cannot end in a tie';
  }
  if (s.winMin != null && s.winMin === s.winMax && best !== s.winMin) return `The winner must finish on ${s.winMin}`;
  if (s.winMin != null && best < s.winMin) return `The winner needs at least ${s.winMin}`;
  if (s.winMax != null && best > s.winMax) return `The winner can't have more than ${s.winMax}`;
  const losers = scores.filter((n) => n !== best);
  if (s.loseMin != null && losers.some((n) => n < s.loseMin)) {
    return s.loseMin === 0 ? "Scores can't be negative" : `Losing scores must be at least ${s.loseMin}`;
  }
  if (s.loseMax != null && losers.some((n) => n > s.loseMax)) return `Losing scores can't be more than ${s.loseMax}`;
  return null;
}

/** Every special result a losing score triggers, most severe first. */
export function specialsFor(cfg, loserScore) {
  return cfg.specials
    .filter((s) => loserScore < s.loserUnder)
    .sort((a, b) => a.loserUnder - b.loserUnder);
}

/** Finishing places, best score first. Level scores share a place: 1, 2, 2. */
export function placesFor(scores) {
  return scores.map((s) => 1 + scores.filter((o) => o > s).length);
}

/**
 * Special results saved on a game: for each beaten player, the most severe one.
 * Read from the saved stats, never re-worked from the score, so a league that
 * changes its game length doesn't rewrite old results.
 * Returns [{ special, players: [participant] }].
 */
export function specialsInGame(cfg, participants) {
  const severe = [...cfg.allSpecials].sort((a, b) => a.loserUnder - b.loserUnder);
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

/** Chips for extra stats recorded for these players: "🌟 29 hand", "🎯 180s ×3". */
export function statChips(cfg, players) {
  return cfg.stats.flatMap((stat) => {
    const n = players.reduce((sum, p) => sum + (Number(p.stats?.[stat.key]) || 0), 0);
    return n ? [`${stat.emoji} ${stat.name}${n > 1 ? ` ×${n}` : ''}`] : [];
  });
}

const MEDALS = { 1: '🥇', 2: '🥈', 3: '🥉' };
/** "🥇 1st", "4th" */
export function placeLabel(place) {
  const tens = place % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[place % 10] || 'th');
  return `${MEDALS[place] ? `${MEDALS[place]} ` : ''}${place}${suffix}`;
}
