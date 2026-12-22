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

/** Replace a game's stat rows with these. */
async function writeGameStats(db, gameId, stats) {
  await db.deleteFrom('game_stats').where('game_id', '=', gameId).execute();
  if (stats.length) {
    await db.insertInto('game_stats').values(stats.map((s) => ({ game_id: gameId, ...s }))).execute();
  }
}

/**
 * Add `stats: { key: value }` to each participant of these games. Team-owned
 * stats show on every teammate. Built-in sports have no rows, so they get {}.
 */
async function attachGameStats(db, games) {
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

module.exports = { loadStoredGames, writeGameStats, attachGameStats, playerStatTotals };
