/**
 * The score of one side of a game. Everyone on a side carries the side's score
 * (both partners in a doubles game have 21), so it is the best score, never the
 * sum. In a free-for-all "side 2" is everyone who lost, and the best of them is
 * the runner-up.
 */
const sideScore = (players) => Math.max(0, ...players.map((p) => Number(p.score) || 0));

module.exports = { sideScore };
