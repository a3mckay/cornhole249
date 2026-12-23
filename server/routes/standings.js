const express = require('express');
const router = express.Router();
const { getDb, sql } = require('../db');
const { DEFAULT_SPORT, getSport, leagueSport: resolveLeagueSport } = require('../lib/sports');
const { playerStatTotals, attachGameStats } = require('../lib/storedGames');
// Per-sport ELO (WS-E): non-cornhole leagues read user_sport_ratings; cornhole
// keeps reading users.elo_rating (the byte-identical mirror) — the helpers emit
// the original snippets for cornhole, so those queries are unchanged.
const { eloExpr, eloJoin, eloGroup, applySportElo } = require('../lib/sportRatings');
const { teamStandings } = require('../lib/leagueTeams');
const { outcome, record, winPct, points, currentStreak, bestAndWorst, sqlDraws, sqlPoints, sqlRate } = require('../lib/record');

// ── Simple in-memory TTL cache ────────────────────────────────────────────────
// Standings are expensive to compute (streak + last-5 queries per player).
// Cache results for 30 seconds — negligible staleness vs. large query savings.
const _cache = new Map();
const CACHE_TTL = 30_000;

function getCache(key) {
  const hit = _cache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.exp) { _cache.delete(key); return null; }
  return hit.data;
}

function setCache(key, data) {
  _cache.set(key, { data, exp: Date.now() + CACHE_TTL });
}

// Stored games add each player's special results and stats to their row, as
// `stats: { skunk: 4, 'skunk:against': 1, hand29: 1 }`. Built-in sports don't.
async function withStatTotals(req, rows, filter) {
  if (!resolveLeagueSport(req.league).custom) return rows;
  const totals = await playerStatTotals(getDb(), req.leagueId, filter);
  return rows.map((r) => ({ ...r, stats: totals.get(r.user_id) || {} }));
}

// +/- is always "good is positive", so it flips where the lowest score wins.
const marginSign = (req) => (resolveLeagueSport(req.league).result === 'low' ? -1 : 1);

const TALLY = { W: 'wins', D: 'draws', L: 'losses' };

// ── Streak / last-5 helpers ───────────────────────────────────────────────────

async function computePairStreak(ids, db, season, leagueId) {
  const { rows } = await sql`
    SELECT gp1.is_winner, gp1.is_draw, g.played_at
    FROM games g
    JOIN game_participants gp1 ON gp1.game_id = g.id AND gp1.user_id = ${ids[0]}
    JOIN game_participants gp2 ON gp2.game_id = g.id AND gp2.user_id = ${ids[1]} AND gp2.team = gp1.team
    WHERE g.game_type = '2v2' AND g.league_id = ${leagueId}
    ${season ? sql`AND g.season = ${season}` : sql``}
    ORDER BY g.played_at DESC LIMIT 20
  `.execute(db);

  return currentStreak(rows);
}

async function computePairLast5(ids, db, season, leagueId) {
  const { rows } = await sql`
    SELECT gp1.is_winner, gp1.is_draw
    FROM games g
    JOIN game_participants gp1 ON gp1.game_id = g.id AND gp1.user_id = ${ids[0]}
    JOIN game_participants gp2 ON gp2.game_id = g.id AND gp2.user_id = ${ids[1]} AND gp2.team = gp1.team
    WHERE g.game_type = '2v2' AND g.league_id = ${leagueId}
    ${season ? sql`AND g.season = ${season}` : sql``}
    ORDER BY g.played_at DESC LIMIT 5
  `.execute(db);

  return rows.map(outcome);
}

async function computeStreak(userId, db, season, leagueId, gameType = null) {
  const { rows } = await sql`
    SELECT gp.is_winner, gp.is_draw
    FROM game_participants gp
    JOIN games g ON gp.game_id = g.id
    WHERE gp.user_id = ${userId} AND g.league_id = ${leagueId}
    ${season ? sql`AND g.season = ${season}` : sql``}
    ${gameType ? sql`AND g.game_type = ${gameType}` : sql``}
    ORDER BY g.played_at DESC LIMIT 20
  `.execute(db);

  return currentStreak(rows);
}

async function computeLast5(userId, db, season, leagueId, gameType = null) {
  const { rows } = await sql`
    SELECT gp.is_winner, gp.is_draw
    FROM game_participants gp
    JOIN games g ON gp.game_id = g.id
    WHERE gp.user_id = ${userId} AND g.league_id = ${leagueId}
    ${season ? sql`AND g.season = ${season}` : sql``}
    ${gameType ? sql`AND g.game_type = ${gameType}` : sql``}
    ORDER BY g.played_at DESC LIMIT 5
  `.execute(db);

  return rows.map(outcome);
}

// ── GET /api/standings/1v1 ────────────────────────────────────────────────────
router.get('/1v1', async (req, res) => {
  try {
    const db = getDb();
    const { season, variant } = req.query;
    const seasonInt = season ? parseInt(season) : null;
    const leagueId = req.leagueId;
    // Optional pool variant filter (e.g. ?variant=eight_ball). Cornhole ignores.
    const variantFilter = variant && variant !== 'all' ? variant : null;

    const leagueSport = req.league?.sport || DEFAULT_SPORT;
    // Pool's +/- is BALL differential (the loser's balls-left margin), not the
    // 1–0 win/loss "score" diff. Cornhole keeps point differential.
    const isPool = leagueSport === 'pool';
    // Stored games keep the singles streak to singles games.
    const streakType = resolveLeagueSport(req.league).custom ? '1v1' : null;
    const sign = marginSign(req);

    const cacheKey = `${leagueId}:1v1:${seasonInt ?? ''}:${variantFilter ?? ''}`;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    const { rows } = await sql`
      SELECT
        gp.user_id,
        u.display_name, u.nickname, u.avatar_url, ${eloExpr(leagueSport)} AS elo_rating,
        COUNT(*) as gp,
        SUM(gp.is_winner) as wins,
        ${sqlDraws} as draws,
        SUM(gp.score) as total_scored,
        SUM(CASE WHEN gp.team = 1 THEN opp.opp_score ELSE opp2.opp_score END) as total_against,
        SUM(CASE WHEN gp.is_winner = 1 THEN COALESCE(bm.margin, 0) ELSE -COALESCE(bm.margin, 0) END) as ball_diff
      FROM game_participants gp
      JOIN games g ON gp.game_id = g.id AND g.game_type = '1v1' AND g.league_id = ${leagueId}
        ${seasonInt ? sql`AND g.season = ${seasonInt}` : sql``}
        ${variantFilter ? sql`AND g.game_variant = ${variantFilter}` : sql``}
      JOIN users u ON gp.user_id = u.id
      ${eloJoin(leagueSport)}
      LEFT JOIN (
        SELECT game_id, SUM(score) as opp_score FROM game_participants WHERE team = 2 GROUP BY game_id
      ) opp ON opp.game_id = gp.game_id AND gp.team = 1
      LEFT JOIN (
        SELECT game_id, SUM(score) as opp_score FROM game_participants WHERE team = 1 GROUP BY game_id
      ) opp2 ON opp2.game_id = gp.game_id AND gp.team = 2
      LEFT JOIN (
        SELECT game_id, SUM(balls_remaining) as margin FROM game_participants GROUP BY game_id
      ) bm ON bm.game_id = gp.game_id
      GROUP BY gp.user_id, u.display_name, u.nickname, u.avatar_url, u.elo_rating${eloGroup(leagueSport)}
      ORDER BY ${sqlPoints} DESC, ${sqlRate} DESC
    `.execute(db);

    const base = await Promise.all(
      rows.map(async (r, i) => ({
        rank: i + 1,
        user_id: r.user_id,
        display_name: r.display_name,
        nickname: r.nickname,
        avatar_url: r.avatar_url,
        elo_rating: r.elo_rating,
        ...record(r),
        pts: points(record(r)),
        plus_minus: isPool
          ? (parseInt(r.ball_diff) || 0)
          : sign * ((parseInt(r.total_scored) || 0) - (parseInt(r.total_against) || 0)),
        streak: await computeStreak(r.user_id, db, seasonInt, leagueId, streakType),
        last5: await computeLast5(r.user_id, db, seasonInt, leagueId, streakType),
      }))
    );

    const result = await withStatTotals(req, base, { season: seasonInt, gameType: '1v1' });
    setCache(cacheKey, result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET /api/standings/players ───────────────────────────────────────────────
// Each player's individual record across EVERY game they played in this league
// — any format, any partner (optional ?type=1v1|2v2|team|cutthroat|ffa narrows it).
// This is the individual view for partners-only sports (no 1v1 games exist) and
// the source for the Players page. Row shape matches /1v1 so StandingsTable and
// PlayerCard render it unchanged.
//
// Team games store the TEAM score on every teammate's row, so the opponent
// score is taken per team with MAX (SUM would double it in 2v2), and pool's
// loser balls likewise use MAX per game.
router.get('/players', async (req, res) => {
  try {
    const db = getDb();
    const { season, type } = req.query;
    const seasonInt = season ? parseInt(season) : null;
    const typeFilter = ['1v1', '2v2', 'team', 'cutthroat', 'ffa'].includes(type) ? type : null;
    const leagueId = req.leagueId;
    const leagueSport = req.league?.sport || DEFAULT_SPORT;
    const isPool = leagueSport === 'pool';
    // Skunk sports (euchre) add skunks given / times skunked to each row.
    const hasSkunk = !!getSport(leagueSport).skunk;
    const sign = marginSign(req);

    const cacheKey = `${leagueId}:players:${seasonInt ?? ''}:${typeFilter ?? ''}`;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    const { rows } = await sql`
      SELECT
        gp.user_id,
        u.display_name, u.nickname, u.avatar_url, ${eloExpr(leagueSport)} AS elo_rating,
        COUNT(*) as gp,
        SUM(gp.is_winner) as wins,
        ${sqlDraws} as draws,
        SUM(gp.score) as total_scored,
        SUM(COALESCE(opp.opp_score, 0)) as total_against,
        SUM(CASE WHEN gp.is_winner = 1 THEN COALESCE(bm.margin, 0) ELSE -COALESCE(bm.margin, 0) END) as ball_diff,
        SUM(CASE WHEN gp.is_winner = 1 AND COALESCE(opp.opp_score, 0) = 0 THEN 1 ELSE 0 END) as skunks,
        SUM(CASE WHEN gp.is_winner = 0 AND gp.score = 0 THEN 1 ELSE 0 END) as skunked
      FROM game_participants gp
      JOIN games g ON gp.game_id = g.id AND g.league_id = ${leagueId}
        ${seasonInt ? sql`AND g.season = ${seasonInt}` : sql``}
        ${typeFilter ? sql`AND g.game_type = ${typeFilter}` : sql``}
      JOIN users u ON gp.user_id = u.id
      ${eloJoin(leagueSport)}
      LEFT JOIN (
        SELECT game_id, team, ${sign < 0 ? sql`MIN(score)` : sql`MAX(score)`} as opp_score FROM game_participants GROUP BY game_id, team
      ) opp ON opp.game_id = gp.game_id AND opp.team != gp.team
      LEFT JOIN (
        SELECT game_id, MAX(balls_remaining) as margin FROM game_participants GROUP BY game_id
      ) bm ON bm.game_id = gp.game_id
      GROUP BY gp.user_id, u.display_name, u.nickname, u.avatar_url, u.elo_rating${eloGroup(leagueSport)}
      ORDER BY ${sqlPoints} DESC, ${sqlRate} DESC
    `.execute(db);

    const base = await Promise.all(
      rows.map(async (r, i) => ({
        rank: i + 1,
        user_id: r.user_id,
        display_name: r.display_name,
        nickname: r.nickname,
        avatar_url: r.avatar_url,
        elo_rating: r.elo_rating,
        ...record(r),
        pts: points(record(r)),
        plus_minus: isPool
          ? (parseInt(r.ball_diff) || 0)
          : sign * ((parseInt(r.total_scored) || 0) - (parseInt(r.total_against) || 0)),
        streak: await computeStreak(r.user_id, db, seasonInt, leagueId, typeFilter),
        last5: await computeLast5(r.user_id, db, seasonInt, leagueId, typeFilter),
        ...(hasSkunk ? { skunks: parseInt(r.skunks) || 0, skunked: parseInt(r.skunked) || 0 } : {}),
      }))
    );

    const result = await withStatTotals(req, base, { season: seasonInt, gameType: typeFilter });
    setCache(cacheKey, result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET /api/standings/2v2 ────────────────────────────────────────────────────
router.get('/2v2', async (req, res) => {
  try {
    const db = getDb();
    const { season, variant } = req.query;
    const seasonInt = season ? parseInt(season) : null;
    const leagueId = req.leagueId;
    const variantFilter = variant && variant !== 'all' ? variant : null;
    const isPool = (req.league?.sport || DEFAULT_SPORT) === 'pool';
    const hasSkunk = !!getSport(req.league?.sport || DEFAULT_SPORT).skunk;

    const custom = resolveLeagueSport(req.league).custom ? resolveLeagueSport(req.league) : null;

    const cacheKey = `${leagueId}:2v2:${seasonInt ?? ''}:${variantFilter ?? ''}`;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    // Fetch all 2v2 participants in one query instead of N+1 per-game queries.
    // Map preserves insertion order (games sorted by played_at ASC).
    const { rows: allRows } = await sql`
      SELECT gp.game_id, gp.team, gp.user_id, gp.score, gp.is_winner, gp.is_draw, gp.balls_remaining,
             u.display_name, u.nickname, u.avatar_url
      FROM game_participants gp
      JOIN games g ON gp.game_id = g.id
      JOIN users u ON gp.user_id = u.id
      WHERE g.game_type = '2v2' AND g.league_id = ${leagueId}
      ${seasonInt ? sql`AND g.season = ${seasonInt}` : sql``}
      ${variantFilter ? sql`AND g.game_variant = ${variantFilter}` : sql``}
      ORDER BY g.played_at ASC, gp.team
    `.execute(db);

    // Group participants by game
    const gameMap = new Map();
    for (const row of allRows) {
      if (!gameMap.has(row.game_id)) gameMap.set(row.game_id, []);
      gameMap.get(row.game_id).push(row);
    }

    if (custom) {
      await attachGameStats(db, [...gameMap].map(([id, participants]) => ({ id, participants })));
    }

    const pairStats = {};

    const processTeam = (team, opponent) => {
      const ids = team.map((p) => p.user_id).sort((a, b) => a - b);
      const key = ids.join('-');
      if (!pairStats[key]) {
        pairStats[key] = {
          key, user_ids: ids,
          players: team.map((p) => ({ user_id: p.user_id, display_name: p.display_name, nickname: p.nickname, avatar_url: p.avatar_url })),
          gp: 0, wins: 0, losses: 0, draws: 0, total_scored: 0, total_against: 0, ball_diff: 0,
          ...(hasSkunk ? { skunks: 0, skunked: 0 } : {}),
          ...(custom ? { stats: {} } : {}),
        };
      }
      const won = team[0].is_winner === 1;
      pairStats[key].gp++;
      pairStats[key][TALLY[outcome(team[0])]]++;
      pairStats[key].total_scored += team[0].score || 0;
      pairStats[key].total_against += opponent[0].score || 0;
      // Ball differential (8-ball): when you win, +the loser's balls; when you
      // lose, -your own balls. The loser team carries the balls on its rows.
      pairStats[key].ball_diff += won ? (opponent[0].balls_remaining || 0) : -(team[0].balls_remaining || 0);
      if (hasSkunk) {
        if (won && (opponent[0].score || 0) === 0) pairStats[key].skunks++;
        if (!won && (team[0].score || 0) === 0) pairStats[key].skunked++;
      }
      if (custom) {
        // A player's own stat adds up across the pair. Special results and team
        // stats are on both partners' rows, so they count once.
        const own = new Set(custom.stats.filter((s) => s.owner === 'player').map((s) => s.key));
        for (const stat of new Set(team.flatMap((p) => Object.keys(p.stats || {})))) {
          const values = team.map((p) => p.stats?.[stat] || 0);
          const total = own.has(stat) ? values.reduce((x, y) => x + y, 0) : Math.max(...values);
          pairStats[key].stats[stat] = (pairStats[key].stats[stat] || 0) + total;
        }
      }
    };

    for (const participants of gameMap.values()) {
      const team1 = participants.filter((p) => p.team === 1);
      const team2 = participants.filter((p) => p.team === 2);
      if (team1.length < 2 || team2.length < 2) continue;
      processTeam(team1, team2);
      processTeam(team2, team1);
    }

    const sorted = Object.values(pairStats).sort(
      (a, b) => points(b) - points(a) || (points(b) / b.gp) - (points(a) / a.gp)
    );

    const result = await Promise.all(
      sorted.map(async (pair, i) => ({
        rank: i + 1,
        ...pair,
        pts: points(pair),
        win_pct: winPct(pair),
        plus_minus: isPool ? pair.ball_diff : marginSign(req) * (pair.total_scored - pair.total_against),
        streak: await computePairStreak(pair.user_ids, db, seasonInt, leagueId),
        last5: await computePairLast5(pair.user_ids, db, seasonInt, leagueId),
      }))
    );

    setCache(cacheKey, result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET /api/standings/cutthroat ─────────────────────────────────────────────
// Per-player W/L for pool cutthroat games (winner = team1, losers = team2).
// No scores; ranked by wins then win %.
router.get('/cutthroat', async (req, res) => {
  try {
    const db = getDb();
    const { season } = req.query;
    const seasonInt = season ? parseInt(season) : null;
    const leagueId = req.leagueId;
    const leagueSport = req.league?.sport || DEFAULT_SPORT;

    const cacheKey = `${leagueId}:cutthroat:${seasonInt ?? ''}`;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    const { rows } = await sql`
      SELECT
        gp.user_id,
        u.display_name, u.nickname, u.avatar_url, ${eloExpr(leagueSport)} AS elo_rating,
        COUNT(*) as gp,
        SUM(gp.is_winner) as wins,
        ${sqlDraws} as draws,
        SUM(CASE WHEN gp.placement = 2 THEN 1 ELSE 0 END) as runner_up,
        SUM(CASE WHEN gp.placement = 3 THEN 1 ELSE 0 END) as last_place
      FROM game_participants gp
      JOIN games g ON gp.game_id = g.id
        AND g.game_type = 'cutthroat' AND g.league_id = ${leagueId}
        ${seasonInt ? sql`AND g.season = ${seasonInt}` : sql``}
      JOIN users u ON gp.user_id = u.id
      ${eloJoin(leagueSport)}
      GROUP BY gp.user_id, u.display_name, u.nickname, u.avatar_url, u.elo_rating${eloGroup(leagueSport)}
      ORDER BY SUM(gp.is_winner) DESC, SUM(gp.is_winner) * 1.0 / COUNT(*) DESC
    `.execute(db);

    const result = rows.map((r, i) => ({
      rank: i + 1,
      user_id: r.user_id,
      display_name: r.display_name,
      nickname: r.nickname,
      avatar_url: r.avatar_url,
      elo_rating: r.elo_rating,
      ...record(r),
      runner_up: parseInt(r.runner_up),
      last_place: parseInt(r.last_place),
      pts: points(record(r)),
    }));

    setCache(cacheKey, result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET /api/standings/ffa ───────────────────────────────────────────────────
// Free-for-all games in a stored game: how often each player came 1st, 2nd, 3rd.
router.get('/ffa', async (req, res) => {
  try {
    const db = getDb();
    const seasonInt = req.query.season ? parseInt(req.query.season) : null;
    const leagueId = req.leagueId;
    const leagueSport = req.league?.sport || DEFAULT_SPORT;

    const cacheKey = `${leagueId}:ffa:${seasonInt ?? ''}`;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    const { rows } = await sql`
      SELECT
        gp.user_id,
        u.display_name, u.nickname, u.avatar_url, ${eloExpr(leagueSport)} AS elo_rating,
        COUNT(*) as gp,
        SUM(gp.is_winner) as wins,
        ${sqlDraws} as draws,
        SUM(CASE WHEN gp.placement = 2 THEN 1 ELSE 0 END) as seconds,
        SUM(CASE WHEN gp.placement = 3 THEN 1 ELSE 0 END) as thirds,
        SUM(gp.score) as total_scored,
        SUM(gp.placement) as places
      FROM game_participants gp
      JOIN games g ON gp.game_id = g.id
        AND g.game_type = 'ffa' AND g.league_id = ${leagueId}
        ${seasonInt ? sql`AND g.season = ${seasonInt}` : sql``}
      JOIN users u ON gp.user_id = u.id
      ${eloJoin(leagueSport)}
      GROUP BY gp.user_id, u.display_name, u.nickname, u.avatar_url, u.elo_rating${eloGroup(leagueSport)}
      ORDER BY SUM(gp.is_winner) DESC, ${sqlRate} DESC, SUM(gp.placement) * 1.0 / COUNT(*) ASC
    `.execute(db);

    const base = await Promise.all(rows.map(async (r, i) => {
      const { gp, ...rest } = record(r);
      return {
        rank: i + 1,
        user_id: r.user_id,
        display_name: r.display_name,
        nickname: r.nickname,
        avatar_url: r.avatar_url,
        elo_rating: r.elo_rating,
        gp,
        ...rest,
        seconds: parseInt(r.seconds) || 0,
        thirds: parseInt(r.thirds) || 0,
        avg_place: Math.round((parseInt(r.places) / gp) * 10) / 10,
        avg_score: Math.round((parseInt(r.total_scored) / gp) * 10) / 10,
        pts: points(rest),
        streak: await computeStreak(r.user_id, db, seasonInt, leagueId, 'ffa'),
        last5: await computeLast5(r.user_id, db, seasonInt, leagueId, 'ffa'),
      };
    }));

    const result = await withStatTotals(req, base, { season: seasonInt, gameType: 'ffa' });
    setCache(cacheKey, result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET /api/standings/teams ─────────────────────────────────────────────────
// Named teams (games whose definition uses them), including results logged by
// team name alone.
router.get('/teams', async (req, res) => {
  try {
    const cfg = resolveLeagueSport(req.league);
    if (!cfg.team?.named) return res.json([]);
    const season = req.query.season ? parseInt(req.query.season) : null;
    const cacheKey = `${req.leagueId}:teams:${season ?? ''}`;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);
    const result = await teamStandings(getDb(), req.leagueId, { season, cfg });
    setCache(cacheKey, result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET /api/standings/team/:p1/:p2 ──────────────────────────────────────────
router.get('/team/:p1/:p2', async (req, res) => {
  try {
    const db = getDb();
    const p1 = parseInt(req.params.p1);
    const p2 = parseInt(req.params.p2);
    if (isNaN(p1) || isNaN(p2) || p1 === p2) {
      return res.status(400).json({ error: 'Two distinct player IDs required' });
    }

    const [u1, u2] = await Promise.all([
      db.selectFrom('users').select(['id', 'display_name', 'nickname', 'avatar_url', 'elo_rating']).where('id', '=', p1).executeTakeFirst(),
      db.selectFrom('users').select(['id', 'display_name', 'nickname', 'avatar_url', 'elo_rating']).where('id', '=', p2).executeTakeFirst(),
    ]);
    if (!u1 || !u2) return res.status(404).json({ error: 'Player not found' });
    await applySportElo(db, req, [u1, u2]);

    const { season } = req.query;
    const seasonInt = season ? parseInt(season) : null;

    const leagueId = req.leagueId;
    const sportCfg = getSport(req.league?.sport || DEFAULT_SPORT);
    const isPool = sportCfg.key === 'pool';
    const seasonCond = seasonInt ? sql`AND g.season = ${seasonInt}` : sql``;
    const { rows: teamGames } = await sql`
      SELECT g.id as game_id, g.played_at, g.season, g.venue_id, g.weather_json,
             gp1.team, gp1.score, gp1.is_winner, gp1.is_draw, gp1.balls_remaining, gp1.loners, gp1.euchres
      FROM games g
      JOIN game_participants gp1 ON gp1.game_id = g.id AND gp1.user_id = ${p1}
      JOIN game_participants gp2 ON gp2.game_id = g.id AND gp2.user_id = ${p2} AND gp2.team = gp1.team
      WHERE g.game_type = '2v2' AND g.league_id = ${leagueId}
      ${seasonCond}
      ORDER BY g.played_at ASC
    `.execute(db);

    const gp = teamGames.length;
    const wins = teamGames.filter((g) => g.is_winner === 1).length;
    const draws = teamGames.filter((g) => outcome(g) === 'D').length;
    const losses = gp - wins - draws;

    // Every opponent row for the team's games in one query (was two per game).
    const { rows: oppRows } = await sql`
      SELECT gp.game_id, gp.user_id, gp.score, gp.balls_remaining, u.display_name, u.avatar_url
      FROM game_participants gp
      JOIN users u ON u.id = gp.user_id
      JOIN games g ON g.id = gp.game_id
      JOIN game_participants gp1 ON gp1.game_id = gp.game_id AND gp1.user_id = ${p1}
      JOIN game_participants gp2 ON gp2.game_id = gp.game_id AND gp2.user_id = ${p2} AND gp2.team = gp1.team
      WHERE gp.team != gp1.team AND g.game_type = '2v2' AND g.league_id = ${leagueId}
      ${seasonCond}
      ORDER BY gp.game_id, gp.user_id
    `.execute(db);
    const oppByGame = new Map();
    for (const r of oppRows) {
      if (!oppByGame.has(r.game_id)) oppByGame.set(r.game_id, []);
      oppByGame.get(r.game_id).push(r);
    }

    // +/- matches the team's row on the standings: points for minus points
    // against, or in pool the ball differential (a win: + the losers' balls
    // left; a loss: - our own). Euchre also counts skunks either way, and the
    // team's loners / euchres (team-owned, so read once per game off p1's row).
    let totalFor = 0, totalAgainst = 0, ballDiff = 0;
    let skunks = 0, skunked = 0, loners = 0, euchres = 0;
    for (const g of teamGames) {
      const opps = oppByGame.get(g.game_id) || [];
      const oppScore = Math.max(0, ...opps.map((o) => o.score || 0));
      const oppBalls = Math.max(0, ...opps.map((o) => o.balls_remaining || 0));
      const won = g.is_winner === 1;
      totalFor += g.score || 0;
      totalAgainst += oppScore;
      ballDiff += won ? oppBalls : -(g.balls_remaining || 0);
      if (won && oppScore === 0) skunks++;
      if (!won && (g.score || 0) === 0) skunked++;
      loners += g.loners || 0;
      euchres += g.euchres || 0;
    }

    const seasonMap = {};
    for (const g of teamGames) {
      if (!seasonMap[g.season]) seasonMap[g.season] = { season: g.season, gp: 0, wins: 0, losses: 0, draws: 0 };
      seasonMap[g.season].gp++;
      seasonMap[g.season][TALLY[outcome(g)]]++;
    }
    const seasons = Object.values(seasonMap).sort((a, b) => b.season - a.season);

    let cumWins = 0;
    const history = teamGames.map((g, i) => {
      cumWins += { W: 1, D: 0.5, L: 0 }[outcome(g)];
      return {
        game_number: i + 1,
        played_at: g.played_at,
        is_winner: g.is_winner,
        ...(g.is_draw ? { is_draw: 1 } : {}),
        cumulative_win_pct: Math.round((cumWins / (i + 1)) * 1000) / 10,
      };
    });

    const { best: bestStreak, worst: worstStreak } = bestAndWorst(teamGames);

    const recentGameIds = teamGames.slice(-10).reverse().map((g) => g.game_id);
    const recentGames = await Promise.all(
      recentGameIds.map(async (gameId) => {
        const { rows: gameRows } = await sql`
          SELECT g.*, v.name as venue_name FROM games g LEFT JOIN venues v ON v.id = g.venue_id WHERE g.id = ${gameId}
        `.execute(db);
        const game = gameRows[0];
        const { rows: parts } = await sql`
          SELECT gp.*, u.display_name, u.nickname, u.avatar_url
          FROM game_participants gp JOIN users u ON u.id = gp.user_id
          WHERE gp.game_id = ${gameId} ORDER BY gp.team, gp.id
        `.execute(db);
        game.participants = parts;
        if (game.weather_json) { try { game.weather = JSON.parse(game.weather_json); } catch (e) {} }
        return game;
      })
    );
    await attachGameStats(db, recentGames);

    const h2hMap = {};
    for (const g of teamGames) {
      const opponents = (oppByGame.get(g.game_id) || [])
        .map(({ user_id, display_name, avatar_url }) => ({ user_id, display_name, avatar_url }));
      if (opponents.length < 2) continue;
      const key = opponents.map((o) => o.user_id).sort((a, b) => a - b).join('-');
      if (!h2hMap[key]) h2hMap[key] = { opponents, gp: 0, wins: 0, losses: 0, draws: 0 };
      h2hMap[key].gp++;
      h2hMap[key][TALLY[outcome(g)]]++;
    }
    const h2h = Object.values(h2hMap).sort((a, b) => b.gp - a.gp);

    res.json({
      players: [u1, u2],
      overall: {
        gp, wins, losses, draws,
        win_pct: winPct({ gp, wins, draws }),
        plus_minus: isPool ? ballDiff : marginSign(req) * (totalFor - totalAgainst),
        best_streak: bestStreak, worst_streak: worstStreak,
        ...(sportCfg.skunk ? { skunks, skunked } : {}),
      },
      ...(sportCfg.lonersEuchres ? { euchre: { skunks, skunked, loners, euchres } } : {}),
      seasons, history, recent_games: recentGames, h2h,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET /api/standings/history/:user_id ───────────────────────────────────────
router.get('/history/:user_id', async (req, res) => {
  try {
    const db = getDb();
    const { season, type } = req.query;
    const userId = req.params.user_id;

    const { rows } = await sql`
      SELECT g.id as game_id, g.played_at, g.season, gp.is_winner, gp.is_draw
      FROM game_participants gp
      JOIN games g ON gp.game_id = g.id
      WHERE gp.user_id = ${userId} AND g.league_id = ${req.leagueId}
      ${type ? sql`AND g.game_type = ${type}` : sql``}
      ${season ? sql`AND g.season = ${parseInt(season)}` : sql``}
      ORDER BY g.played_at ASC
    `.execute(db);

    let wins = 0, total = 0;
    const history = rows.map((r) => {
      total++;
      wins += { W: 1, D: 0.5, L: 0 }[outcome(r)];
      return {
        game_id: r.game_id,
        played_at: r.played_at,
        season: r.season,
        is_winner: r.is_winner,
        cumulative_win_pct: total > 0 ? Math.round((wins / total) * 1000) / 10 : 0,
        game_number: total,
      };
    });

    res.json(history);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Test hook: standings are cached for 30s; tests that re-read after writing
// clear it so they see fresh numbers.
router.clearCache = () => _cache.clear();

module.exports = router;
