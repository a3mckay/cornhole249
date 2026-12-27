const express = require('express');
const router = express.Router();
const { getDb, sql } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { DEFAULT_SPORT, isStoredSport, leagueSport } = require('../lib/sports');
const { record, bestAndWorst, sqlDraws } = require('../lib/record');
const { playerStatTotals } = require('../lib/storedGames');
// Per-sport Elo: users.elo_rating is the cornhole mirror, so other sports read
// user_sport_ratings. For cornhole these emit the original `u.elo_rating`.
const { eloExpr, eloJoin, applySportElo } = require('../lib/sportRatings');

// Matches the Register form's display-name cap; nicknames share it.
const MAX_NAME_LENGTH = 40;

// GET /api/users
router.get('/', async (req, res) => {
  try {
    const db = getDb();
    const leagueSport = req.league?.sport || DEFAULT_SPORT;
    const { rows } = await sql`
      SELECT u.id, u.display_name, u.nickname, u.avatar_url, u.is_admin, ${eloExpr(leagueSport)} AS elo_rating, u.handedness,
             CASE WHEN u.pin IS NOT NULL THEN 1 ELSE 0 END as has_pin, lm.frozen_at
      FROM users u
      JOIN league_memberships lm ON lm.user_id = u.id AND lm.league_id = ${req.leagueId}
      ${eloJoin(leagueSport)}
      ORDER BY u.display_name
    `.execute(db);
    res.json(rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/users/:id — full profile + career stats
router.get('/:id', async (req, res) => {
  try {
    const db = getDb();
    const userId = parseInt(req.params.id);

    const user = await db
      .selectFrom('users')
      .select(['id', 'display_name', 'nickname', 'avatar_url', 'is_admin', 'elo_rating', 'handedness', 'created_at'])
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!user) return res.status(404).json({ error: 'User not found' });
    // In a non-cornhole league the profile shows that sport's rating (it used to
    // show the cornhole mirror on every league's profile). No-op for cornhole.
    await applySportElo(db, req, [user]);

    // Scope to the active league so the profile matches that league's Stats page —
    // but only on the league-scoped /api/l/:slug/users/:id path. The legacy global
    // /api/users/:id stays all-leagues (req.leagueId is just the default 1 there).
    const leagueId = req.baseUrl.startsWith('/api/l/') ? req.leagueId : null;
    const { type } = req.query; // a game_type, or undefined (all)
    const leagueCond = leagueId ? sql`AND g.league_id = ${leagueId}` : sql``;
    const typeCond = type === '1v1' ? sql`AND g.game_type = '1v1'`
      : type === '2v2' ? sql`AND g.game_type = '2v2'`
      : type === 'cutthroat' ? sql`AND g.game_type = 'cutthroat'`
      : type === 'ffa' ? sql`AND g.game_type = 'ffa'`
      : type === 'team' ? sql`AND g.game_type = 'team'`
      : sql``;

    // Fewest points wins: keep "good is positive" in the differential.
    const low = !!leagueId && leagueSport(req.league).result === 'low';

    // Career stats (joined to games so league/type scoping applies)
    const { rows: statsRows } = await sql`
      SELECT
        COUNT(*) as gp,
        SUM(gp.is_winner) as wins,
        ${sqlDraws} as draws
      FROM game_participants gp
      JOIN games g ON gp.game_id = g.id
      WHERE gp.user_id = ${userId} ${leagueCond} ${typeCond}
    `.execute(db);
    const stats = statsRows[0];

    // Point differential (MAX avoids double-counting 2v2)
    const { rows: diffRows } = await sql`
      SELECT ${low ? sql`SUM(opp.total_score - gp.score)` : sql`SUM(gp.score - opp.total_score)`} as plus_minus
      FROM game_participants gp
      JOIN games g ON g.id = gp.game_id
      JOIN (
        SELECT game_id, team, ${low ? sql`MIN(score)` : sql`MAX(score)`} as total_score
        FROM game_participants GROUP BY game_id, team
      ) opp ON opp.game_id = gp.game_id AND opp.team != gp.team
      WHERE gp.user_id = ${userId} ${leagueCond} ${typeCond}
    `.execute(db);
    const diff = diffRows[0];

    // Best/worst streak
    const { rows: allGames } = await sql`
      SELECT gp.is_winner, gp.is_draw
      FROM game_participants gp
      JOIN games g ON gp.game_id = g.id
      WHERE gp.user_id = ${userId} ${leagueCond} ${typeCond}
      ORDER BY g.played_at ASC
    `.execute(db);

    const { best: bestStreak, worst: worstStreak } = bestAndWorst(allGames);

    // Season breakdown
    const { rows: seasons } = await sql`
      SELECT g.season,
        COUNT(*) as gp,
        SUM(gp.is_winner) as wins,
        ${sqlDraws} as draws
      FROM game_participants gp
      JOIN games g ON gp.game_id = g.id
      WHERE gp.user_id = ${userId} ${leagueCond} ${typeCond}
      GROUP BY g.season
      ORDER BY g.season DESC
    `.execute(db);

    const { gp, wins, losses, draws } = record(stats);

    // Euchre extras on a euchre league's profile: skunks given / times skunked
    // (losers on 0) and the player's team loner + euchre totals.
    let euchre;
    if (leagueId && (req.league?.sport || DEFAULT_SPORT) === 'euchre') {
      const { rows: eRows } = await sql`
        SELECT
          SUM(CASE WHEN gp.is_winner = 1 AND COALESCE(opp.total_score, 0) = 0 THEN 1 ELSE 0 END) as skunks,
          SUM(CASE WHEN gp.is_winner = 0 AND gp.score = 0 THEN 1 ELSE 0 END) as skunked,
          SUM(COALESCE(gp.loners, 0)) as loners,
          SUM(COALESCE(gp.euchres, 0)) as euchres
        FROM game_participants gp
        JOIN games g ON g.id = gp.game_id
        LEFT JOIN (
          SELECT game_id, team, MAX(score) as total_score
          FROM game_participants GROUP BY game_id, team
        ) opp ON opp.game_id = gp.game_id AND opp.team != gp.team
        WHERE gp.user_id = ${userId} ${leagueCond}
      `.execute(db);
      const e = eRows[0] || {};
      euchre = {
        skunks: parseInt(e.skunks) || 0,
        skunked: parseInt(e.skunked) || 0,
        loners: parseInt(e.loners) || 0,
        euchres: parseInt(e.euchres) || 0,
      };
    }

    // Stored games: special results and stats, plus free-for-all finishes.
    let gameStats;
    let places;
    if (leagueId && isStoredSport(req.league?.sport)) {
      const gameType = ['1v1', '2v2', 'team', 'ffa'].includes(type) ? type : null;
      gameStats = (await playerStatTotals(db, leagueId, { gameType, userId })).get(userId) || {};
      const { rows: pRows } = await sql`
        SELECT gp.placement, COUNT(*) as n
        FROM game_participants gp JOIN games g ON g.id = gp.game_id
        WHERE gp.user_id = ${userId} AND g.game_type = 'ffa' ${leagueCond}
        GROUP BY gp.placement ORDER BY gp.placement
      `.execute(db);
      places = pRows.map((r) => ({ place: Number(r.placement), games: parseInt(r.n) }));
    }

    res.json({
      ...user,
      career: {
        gp,
        wins,
        losses,
        draws,
        win_pct: gp > 0 ? Math.round(((wins + draws / 2) / gp) * 100) / 100 : 0,
        plus_minus: diff.plus_minus || 0,
        best_streak: bestStreak,
        worst_streak: worstStreak,
      },
      seasons: seasons.map((s) => ({
        ...s,
        gp: record(s).gp,
        wins: record(s).wins,
        losses: record(s).losses,
        draws: record(s).draws,
      })),
      ...(euchre ? { euchre } : {}),
      ...(gameStats ? { game_stats: gameStats, places } : {}),
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// PATCH /api/users/:id
router.patch('/:id', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const targetId = parseInt(req.params.id);
    const isOwn = req.session.userId === targetId;
    const isAdmin = req.session.isAdmin;

    if (!isOwn && !isAdmin) {
      return res.status(403).json({ error: "Cannot edit another user's profile" });
    }

    const { display_name, nickname, avatar_url, handedness } = req.body;
    const updates = {};

    if (display_name !== undefined) {
      if (typeof display_name !== 'string' || !display_name.trim()) {
        return res.status(400).json({ error: 'Name cannot be empty' });
      }
      const name = display_name.trim();
      if (name.length > MAX_NAME_LENGTH) {
        return res.status(400).json({ error: `Name must be ${MAX_NAME_LENGTH} characters or fewer` });
      }
      updates.display_name = name;
    }
    if (nickname !== undefined) {
      if (nickname !== null && typeof nickname !== 'string') {
        return res.status(400).json({ error: 'Nickname must be text' });
      }
      const nick = (nickname || '').trim();
      if (nick.length > MAX_NAME_LENGTH) {
        return res.status(400).json({ error: `Nickname must be ${MAX_NAME_LENGTH} characters or fewer` });
      }
      updates.nickname = nick || null;
    }
    if (avatar_url !== undefined) {
      if (avatar_url !== null && typeof avatar_url !== 'string') {
        return res.status(400).json({ error: 'avatar_url must be a string' });
      }
      updates.avatar_url = avatar_url || null;
    }
    if (handedness !== undefined) {
      if (!['right', 'left'].includes(handedness)) {
        return res.status(400).json({ error: 'handedness must be right or left' });
      }
      updates.handedness = handedness;
    }

    if (!Object.keys(updates).length) return res.status(400).json({ error: 'No fields to update' });

    const updated = await db
      .updateTable('users')
      .set(updates)
      .where('id', '=', targetId)
      .returning(['id', 'display_name', 'nickname', 'avatar_url', 'is_admin', 'elo_rating', 'handedness'])
      .executeTakeFirst();
    if (!updated) return res.status(404).json({ error: 'User not found' });

    res.json(updated);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// DELETE /api/users/:id (admin only, cannot delete yourself)
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const targetId = parseInt(req.params.id);

    if (!req.session.isAdmin) return res.status(403).json({ error: 'Admin required' });
    if (req.session.userId === targetId) return res.status(400).json({ error: 'Cannot delete your own account' });

    const user = await db.selectFrom('users').select(['id']).where('id', '=', targetId).executeTakeFirst();
    if (!user) return res.status(404).json({ error: 'User not found' });

    await db.deleteFrom('users').where('id', '=', targetId).execute();
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
