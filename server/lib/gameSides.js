/**
 * The two sides of a saved game, for anything that describes a result in words
 * (exports, share cards, emails). Handles games logged by team name alone, draws
 * and sports that don't keep scores.
 */
const { outcome } = require('./record');
const { sideScores } = require('./sideScore');

/** "Al", "Al & Bo", "Al, Bo & Cy" */
const joinNames = (names) => (names.length < 3 ? names.join(' & ') : `${names.slice(0, -1).join(', ')} & ${names.at(-1)}`);

/**
 * `game` may carry team1_name / team2_name (attachTeamNames) and the result
 * columns. Returns { sides: [one, two], winner: 1 | 2 | 0 (draw) | null } with
 * each side { name, team_name, players, score }; score is null when the sport
 * has none.
 */
function gameSides(game, participants, cfg) {
  const scores = sideScores(game, participants, cfg);
  const sides = [1, 2].map((t, i) => {
    const players = participants.filter((p) => p.team === t);
    const teamName = game[`team${t}_name`] || null;
    return { name: teamName || joinNames(players.map((p) => p.display_name)), team_name: teamName, players, score: scores ? scores[i] : null };
  });
  let winner = game.winner_team ?? null;
  const first = sides[0].players[0];
  if (first && sides[1].players[0]) {
    winner = { W: 1, D: 0, L: 2 }[outcome(first)];
  }
  return { sides, winner };
}

module.exports = { gameSides, joinNames };
