/**
 * Per-sport ELO persistence + reads (ROADMAP WS-E).
 *
 * ELO lives per (user, sport) in `user_sport_ratings`. `users.elo_rating` is
 * kept as the cornhole-facing mirror (locked decision): the recalc writes each
 * player's cornhole rating to both the table and that column, so every existing
 * cornhole read stays byte-identical. Non-cornhole leagues read the table.
 */

const { sql } = require('../db');
const { DEFAULT_SPORT, isStoredSport } = require('./sports');
const { recalculateAllElos, recalculateAllElosBySport } = require('./elo');
const { idList } = require('./gameHydration');

/**
 * Upsert a single (user, sport) rating. Uses ON CONFLICT, which is supported by
 * both Postgres (prod) and SQLite (tests). `trx` may be a db or a transaction.
 */
async function upsertSportRating(trx, userId, sport, rating) {
  await sql`
    INSERT INTO user_sport_ratings (user_id, sport, rating)
    VALUES (${userId}, ${sport}, ${rating})
    ON CONFLICT (user_id, sport) DO UPDATE SET rating = EXCLUDED.rating
  `.execute(trx);
}

/**
 * Persist a full per-sport rating map `{ sport: { userId: rating } }` produced
 * by recalculateAllElosBySport, and mirror the cornhole ratings into
 * `users.elo_rating`. A player with no cornhole games has no cornhole rating, so
 * their mirror falls back to the 1000 default — keeping the column an honest
 * "cornhole rating" rather than a stale blended value.
 */
async function persistSportRatings(db, bySport) {
  await db.transaction().execute(async (trx) => {
    const allUserIds = new Set();
    for (const [sport, elos] of Object.entries(bySport)) {
      for (const [userId, rating] of Object.entries(elos)) {
        allUserIds.add(userId);
        await upsertSportRating(trx, parseInt(userId), sport, rating);
      }
    }
    const cornholeElos = bySport[DEFAULT_SPORT] || {};
    for (const userId of allUserIds) {
      const elo = cornholeElos[userId] != null ? cornholeElos[userId] : 1000;
      await trx.updateTable('users').set({ elo_rating: elo }).where('id', '=', parseInt(userId)).execute();
    }
  });
}

/**
 * Read a user's rating for a sport, or null if none recorded yet. Cornhole
 * callers should NOT use this — `users.elo_rating` is the authoritative,
 * byte-identical cornhole mirror, so cornhole reads stay on the existing column.
 */
async function getSportRating(db, userId, sport) {
  const { rows } = await sql`
    SELECT rating FROM user_sport_ratings WHERE user_id = ${userId} AND sport = ${sport}
  `.execute(db);
  return rows[0]?.rating ?? null;
}

/** Which pool game was played (alias `g`). Ones logged without saying are 8-ball. */
const sqlVariant = sql`CASE WHEN g.game_type = 'cutthroat' THEN 'cutthroat' ELSE COALESCE(g.game_variant, 'eight_ball') END`;

/**
 * Ratings from one pool game's official results alone, for its odds: how someone
 * does at cutthroat says nothing about them at 8-ball. Singles and doubles of the
 * same game share a rating. The saved rating (standings, profiles) counts them all.
 * Returns `{ elos: { userId: rating }, played: { userId: games } }`.
 */
async function variantRatings(db, sport, variant) {
  const which = sql`l.sport = ${sport} AND ${sqlVariant} = ${variant} AND (g.status = 'official' OR g.status IS NULL)`;
  const { rows: games } = await sql`
    SELECT g.* FROM games g JOIN leagues l ON l.id = g.league_id
    WHERE ${which} ORDER BY g.played_at ASC
  `.execute(db);
  const { rows: participants } = await sql`
    SELECT gp.* FROM game_participants gp
    JOIN games g ON g.id = gp.game_id JOIN leagues l ON l.id = g.league_id
    WHERE ${which}
  `.execute(db);
  const played = {};
  for (const p of participants) played[p.user_id] = (played[p.user_id] || 0) + 1;
  return { elos: recalculateAllElos(games, participants, () => sport), played };
}

// ── SQL builder helpers for sport-aware leaderboard reads ────────────────────
// For non-cornhole leagues, join user_sport_ratings and COALESCE the rating;
// for cornhole, emit the exact original `u.elo_rating` snippets so cornhole
// queries are byte-identical (no join, no COALESCE, same GROUP BY). Each query
// must alias the users table `u` and (when non-cornhole) the ratings table `usr`.
// Stored games fall back to the 1000 starting rating: a new Cribbage player
// shouldn't open on their Cornhole number.
const eloExpr = (leagueSport) => {
  if (leagueSport === DEFAULT_SPORT) return sql`u.elo_rating`;
  return isStoredSport(leagueSport) ? sql`COALESCE(usr.rating, 1000)` : sql`COALESCE(usr.rating, u.elo_rating)`;
};
const eloJoin = (leagueSport) =>
  leagueSport === DEFAULT_SPORT
    ? sql``
    : sql`LEFT JOIN user_sport_ratings usr ON usr.user_id = u.id AND usr.sport = ${leagueSport}`;
const eloGroup = (leagueSport) =>
  leagueSport === DEFAULT_SPORT ? sql`` : sql`, usr.rating`;

/**
 * Override each fetched user's `elo_rating` with their per-sport rating for
 * non-cornhole leagues. No-op for cornhole (the mirror is authoritative), so
 * cornhole responses are byte-identical and skip the extra lookups. `req` is the
 * Express request (uses `req.league?.sport`).
 */
async function applySportElo(db, req, users) {
  const leagueSport = req.league?.sport || DEFAULT_SPORT;
  if (leagueSport === DEFAULT_SPORT) return;
  for (const u of users) {
    if (!u) continue;
    const r = await getSportRating(db, u.id, leagueSport);
    if (r != null) u.elo_rating = r;
    else if (isStoredSport(leagueSport)) u.elo_rating = 1000;
  }
}

/**
 * Full rebuilds count every game in the hand-built sports, including ones still
 * waiting for approval (long-standing behaviour). Stored games count official
 * results only, the same as when a game is logged.
 */
function countsForRating(sport, game) {
  return !isStoredSport(sport) || game.status === 'official' || game.status == null;
}

/**
 * Recompute every per-sport rating from scratch off the CURRENT games, and
 * persist. Used on startup and after a league delete (its games are gone, so the
 * global per-sport ratings need to be replayed without them). Same engine as the
 * startup recalc: partitions games by each league's sport and replays in
 * isolation. No-op when there are no games. Players with no remaining games keep
 * their last rating (the recalc only writes players who appear in a game).
 */
async function recomputeAllSportRatings(db) {
  const { rows: allGames } = await sql`SELECT * FROM games ORDER BY played_at ASC`.execute(db);
  if (!allGames.length) return { players: 0, sports: 0 };
  const { rows: participants } = await sql`SELECT * FROM game_participants`.execute(db);
  const { rows: leagueRows } = await sql`SELECT id, sport FROM leagues`.execute(db);
  const sportByLeague = new Map(leagueRows.map((l) => [l.id, l.sport]));
  const resolveSport = (game) => sportByLeague.get(game.league_id) || DEFAULT_SPORT;
  const games = allGames.filter((g) => countsForRating(resolveSport(g), g));
  const bySport = recalculateAllElosBySport(games, participants, resolveSport);
  await persistSportRatings(db, bySport);
  return {
    players: new Set(Object.values(bySport).flatMap((m) => Object.keys(m))).size,
    sports: Object.keys(bySport).length,
  };
}

/**
 * Replay every official result and save the ratings. Run after a game is logged,
 * approved, edited or deleted. Returns `{ sport: { userId: rating } }`.
 */
async function replayOfficialGames(db) {
  const { rows: games } = await sql`SELECT * FROM games WHERE status = 'official' OR status IS NULL ORDER BY played_at ASC`.execute(db);
  const officialIds = new Set(games.map((g) => g.id));
  const { rows: allParticipants } = await sql`SELECT * FROM game_participants`.execute(db);
  const participants = allParticipants.filter((p) => officialIds.has(p.game_id));

  // Resolve each game's sport from its league so the per-sport ELO marginFn is
  // used (pool reads balls_remaining; cornhole reads point margin). Default to
  // cornhole for any game whose league sport can't be resolved — keeps existing
  // cornhole ratings byte-identical.
  const { rows: leagueRows } = await sql`SELECT id, sport FROM leagues`.execute(db);
  const sportByLeague = new Map(leagueRows.map((l) => [l.id, l.sport]));
  const resolveSport = (game) => sportByLeague.get(game.league_id) || DEFAULT_SPORT;

  // Per-sport ratings (WS-E): each sport's history replays in isolation so a
  // pool result never moves a cornhole rating. persistSportRatings writes the
  // table and mirrors cornhole into users.elo_rating.
  const bySport = recalculateAllElosBySport(games, participants, resolveSport);
  await persistSportRatings(db, bySport);
  return bySport;
}

/**
 * Delete games and take their results off the ratings. The replay only writes
 * players who still have a game, so anyone whose last game in a sport was
 * deleted is put back to unrated here. Returns how many games were deleted.
 */
async function deleteGames(db, gameIds) {
  if (!gameIds.length) return 0;
  const ids = idList(gameIds);
  const { rows: played } = await sql`
    SELECT DISTINCT gp.user_id, l.sport
    FROM game_participants gp
    JOIN games g ON g.id = gp.game_id
    LEFT JOIN leagues l ON l.id = g.league_id
    WHERE g.id IN (${ids})
  `.execute(db);
  const { rows: deleted } = await sql`DELETE FROM games WHERE id IN (${ids}) RETURNING id`.execute(db);

  const bySport = await replayOfficialGames(db);
  for (const { user_id, sport: leagueSport } of played) {
    const sport = leagueSport || DEFAULT_SPORT;
    if (bySport[sport]?.[user_id] != null) continue;
    await sql`DELETE FROM user_sport_ratings WHERE user_id = ${user_id} AND sport = ${sport}`.execute(db);
    if (sport === DEFAULT_SPORT) await sql`UPDATE users SET elo_rating = 1000 WHERE id = ${user_id}`.execute(db);
  }
  return deleted.length;
}

module.exports = {
  upsertSportRating, persistSportRatings, getSportRating, sqlVariant, variantRatings, recomputeAllSportRatings,
  replayOfficialGames, deleteGames,
  eloExpr, eloJoin, eloGroup, applySportElo,
};
