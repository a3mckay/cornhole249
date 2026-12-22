/**
 * The score of one side of a game. Everyone on a side carries the side's score
 * (both partners in a doubles game have 21), so it is the best score, never the
 * sum. In a free-for-all "side 2" is everyone who lost, and the best of them is
 * the runner-up. "Best" is the lowest where the lowest score wins.
 */
function sideScore(players, cfg) {
  const scores = players.map((p) => Number(p.score) || 0);
  if (cfg?.result === 'low') return scores.length ? Math.min(...scores) : 0;
  return Math.max(0, ...scores);
}

/**
 * Both sides' scores, [side 1, side 2]. A game logged by team name alone has
 * them on the game itself. Null when the sport doesn't keep scores.
 */
function sideScores(game, participants, cfg) {
  if (cfg?.scoreModel === 'result') return null;
  if (!participants.length && game.team1_score != null) return [Number(game.team1_score), Number(game.team2_score)];
  return [1, 2].map((t) => sideScore(participants.filter((p) => p.team === t), cfg));
}

module.exports = { sideScore, sideScores };
