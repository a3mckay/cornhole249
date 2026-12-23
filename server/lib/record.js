/**
 * Win–loss–draw arithmetic, in one place. A draw is worth half a win, as in
 * ratings, so 5–0–5 beats 5–5–0. Only stored games can end level; for the
 * built-in sports draws are always 0 and every number is what it always was.
 */
const { sql } = require('kysely');

const flag = (v) => (Number(v) === 1 || v === true ? 1 : 0);

/** 'W', 'D' or 'L' for one participant row. */
const outcome = (r) => (flag(r.is_winner) ? 'W' : flag(r.is_draw) ? 'D' : 'L');

/** Who did better, a (1), b (-1) or neither (0), when they were on opposite sides. */
const versus = (a, b) => Math.sign((flag(a.is_winner) * 2 + flag(a.is_draw)) - (flag(b.is_winner) * 2 + flag(b.is_draw)));

/** The numbers every table shows, from counts as the database returns them. */
function record(row) {
  const gp = parseInt(row.gp) || 0;
  const wins = parseInt(row.wins) || 0;
  const draws = parseInt(row.draws) || 0;
  return { gp, wins, losses: gp - wins - draws, draws, win_pct: winPct({ gp, wins, draws }) };
}

/** 0–100 with one decimal. */
const winPct = ({ gp, wins, draws = 0 }) => (gp > 0 ? Math.round(((wins + draws / 2) / gp) * 1000) / 10 : 0);

/** Two points a win, one a draw. */
const points = ({ wins, draws = 0 }) => wins * 2 + draws;

/** "W3" from rows newest first. */
function currentStreak(rows) {
  if (!rows.length) return '';
  const first = outcome(rows[0]);
  const end = rows.findIndex((r) => outcome(r) !== first);
  return first + (end === -1 ? rows.length : end);
}

/** Longest winning and losing runs, from rows oldest first. A draw ends both. */
function bestAndWorst(rows) {
  let best = 0, worst = 0, w = 0, l = 0;
  for (const r of rows) {
    const o = outcome(r);
    w = o === 'W' ? w + 1 : 0;
    l = o === 'L' ? l + 1 : 0;
    best = Math.max(best, w);
    worst = Math.max(worst, l);
  }
  return { best, worst };
}

/** "12–5", or "12–5–2" once there's a draw to mention. */
const recordText = ({ wins, losses, draws = 0 }) => [wins, losses, ...(draws ? [draws] : [])].join('–');

// SQL for tables that rank by record; `gp` is game_participants.
const sqlDraws = sql`SUM(gp.is_draw)`;
const sqlPoints = sql`SUM(gp.is_winner * 2 + gp.is_draw)`;
const sqlRate = sql`SUM(gp.is_winner * 2 + gp.is_draw) * 1.0 / COUNT(*)`;

module.exports = { outcome, versus, record, winPct, points, currentStreak, bestAndWorst, recordText, sqlDraws, sqlPoints, sqlRate };
