/**
 * Stored games: the database side. Loads definitions into the registry and
 * reads/writes the per-game stat rows. The rules themselves are in gameDefs.js.
 */
const { sql } = require('../db');
const { validateDefinition } = require('./gameDefs');
const { setStoredSports, SPORTS } = require('./sports');

const parse = (raw) => (typeof raw === 'string' ? JSON.parse(raw) : raw);

/**
 * Load every stored game into memory, so getSport() can stay synchronous. Runs
 * after migrations at startup and after any change to a game. A bad row is
 * skipped and logged; it must not stop the site starting.
 */
async function loadStoredGames(db) {
  const { rows } = await sql`SELECT key, status, version, definition_json FROM sports`.execute(db);
  const good = [];
  for (const row of rows) {
    try {
      const def = parse(row.definition_json);
      const errors = validateDefinition(def);
      if (def?.key !== row.key) errors.push('key does not match its row');
      if (SPORTS[row.key]) errors.push('key belongs to a built-in sport');
      if (errors.length) throw new Error(errors.join('; '));
      good.push({ key: row.key, def, version: Number(row.version) || 1, status: row.status });
    } catch (e) {
      console.error(`[Games] Skipping stored game "${row.key}": ${e.message}`);
    }
  }
  setStoredSports(good);
  return good.length;
}

/** Replace a game's stat rows (and round-by-round scores, if given) with these. */
async function writeGameStats(db, gameId, stats, rounds) {
  await db.deleteFrom('game_stats').where('game_id', '=', gameId).execute();
  if (stats.length) {
    await db.insertInto('game_stats').values(stats.map((s) => ({ game_id: gameId, ...s }))).execute();
  }
  if (!rounds) return;
  await db.deleteFrom('game_rounds').where('game_id', '=', gameId).execute();
  if (rounds.length) {
    await db.insertInto('game_rounds').values(rounds.map((r) => ({ game_id: gameId, ...r }))).execute();
  }
}

/** Put `team1_name` / `team2_name` on games played by named teams. */
async function attachTeamNames(db, games) {
  const ids = [...new Set(games.flatMap((g) => [g.team1_id, g.team2_id]).filter(Boolean))];
  if (!ids.length) return;
  const rows = await db.selectFrom('league_teams').select(['id', 'name']).where('id', 'in', ids).execute();
  const names = new Map(rows.map((r) => [r.id, r.name]));
  for (const g of games) {
    if (g.team1_id) g.team1_name = names.get(g.team1_id) || null;
    if (g.team2_id) g.team2_name = names.get(g.team2_id) || null;
  }
}

/** Round-by-round scores: [{ round_no, team, user_id, score }] in order. */
async function gameRounds(db, gameId) {
  return db.selectFrom('game_rounds').select(['round_no', 'team', 'user_id', 'score'])
    .where('game_id', '=', gameId).orderBy('round_no').orderBy('team').orderBy('id').execute();
}

/**
 * Add what the database keeps beside these games: each participant's
 * `stats: { key: value }` (team-owned stats show on every teammate) and any
 * named teams. A game logged by team name alone has nobody to hang its stats
 * on, so it gets `team_stats: { 1: {…}, 2: {…} }` instead. Built-in sports have
 * no rows and come back untouched.
 */
async function attachGameStats(db, games) {
  await attachTeamNames(db, games);
  await attachTeamStats(db, games.filter((g) => g.team1_id && !g.participants?.length));
  const withParts = games.filter((g) => g.participants?.length);
  if (!withParts.length) return games;
  // A free-for-all reads 1st, 2nd, 3rd, whatever order its rows were saved in.
  for (const g of withParts) {
    if (g.game_type === 'ffa') g.participants.sort((a, b) => a.placement - b.placement || a.id - b.id);
  }
  const rows = await db.selectFrom('game_stats').selectAll()
    .where('game_id', 'in', withParts.map((g) => g.id)).execute();
  if (!rows.length) return games;
  for (const g of withParts) {
    const mine = rows.filter((r) => r.game_id === g.id);
    if (!mine.length) continue;
    for (const p of g.participants) {
      p.stats = Object.fromEntries(mine
        .filter((r) => r.team === p.team && (r.user_id == null || r.user_id === p.user_id))
        .map((r) => [r.stat_key, Number(r.value)]));
    }
  }
  return games;
}

async function attachTeamStats(db, games) {
  if (!games.length) return;
  const rows = await db.selectFrom('game_stats').selectAll().where('game_id', 'in', games.map((g) => g.id)).execute();
  for (const g of games) {
    const of = (team) => Object.fromEntries(rows
      .filter((r) => r.game_id === g.id && r.team === team).map((r) => [r.stat_key, Number(r.value)]));
    g.team_stats = { 1: of(1), 2: of(2) };
  }
}

/**
 * Totals per player across a league: Map<user_id, { key: total }>.
 * `where` narrows the games (season, format).
 */
async function playerStatTotals(db, leagueId, { season = null, gameType = null, userId = null } = {}) {
  const { rows } = await sql`
    SELECT gp.user_id, gs.stat_key, SUM(gs.value) AS total
    FROM game_stats gs
    JOIN games g ON g.id = gs.game_id
    JOIN game_participants gp ON gp.game_id = gs.game_id AND gp.team = gs.team
      AND (gs.user_id IS NULL OR gs.user_id = gp.user_id)
    WHERE g.league_id = ${leagueId}
      ${season ? sql`AND g.season = ${season}` : sql``}
      ${gameType ? sql`AND g.game_type = ${gameType}` : sql``}
      ${userId ? sql`AND gp.user_id = ${userId}` : sql``}
    GROUP BY gp.user_id, gs.stat_key
  `.execute(db);
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.user_id)) map.set(r.user_id, {});
    map.get(r.user_id)[r.stat_key] = parseInt(r.total) || 0;
  }
  return map;
}

module.exports = { loadStoredGames, writeGameStats, attachGameStats, attachTeamNames, gameRounds, playerStatTotals };
