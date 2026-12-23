/**
 * Named teams in a league, for games whose definition uses them. Anyone who can
 * see the league can see its teams; its owner and admins manage them.
 */
const express = require('express');
const router = express.Router();
const { getDb, sql } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { requireLeagueRole } = require('../middleware/leagueAccess');
const { leagueSport } = require('../lib/sports');
const { participantsByGame, latestCommentByGame } = require('../lib/gameHydration');
const { attachGameStats } = require('../lib/storedGames');
const { leagueTeams, teamResults, summarise } = require('../lib/leagueTeams');

const MAX_NAME = 40;
const MAX_TEAMS = 100;
const MAX_ROSTER = 50;
const manage = [requireAuth, requireLeagueRole('owner', 'admin')];

const usesTeams = (req) => !!leagueSport(req.league).team?.named;

/** The team's name, or what's wrong with it. */
async function checkName(db, req, raw, ownId = null) {
  const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (!name) return { error: 'Give the team a name' };
  if (name.length > MAX_NAME) return { error: `Team names can be ${MAX_NAME} characters at most` };
  const { rows } = await sql`
    SELECT id, archived_at FROM league_teams WHERE league_id = ${req.leagueId} AND LOWER(name) = LOWER(${name})
  `.execute(db);
  const clash = rows.find((r) => r.id !== ownId);
  if (clash) return { error: clash.archived_at ? `"${name}" was removed earlier. Bring it back instead.` : `There's already a team called "${name}"`, status: 409 };
  return { name };
}

/** Player ids for a roster: league members only. */
async function checkRoster(db, req, raw) {
  if (!Array.isArray(raw)) return { error: 'Choose the players for this team' };
  const ids = [...new Set(raw.map(Number))];
  if (ids.length > MAX_ROSTER) return { error: `A roster can have ${MAX_ROSTER} players at most` };
  if (ids.length) {
    const found = await db.selectFrom('league_memberships').select('user_id')
      .where('league_id', '=', req.leagueId).where('user_id', 'in', ids).execute();
    if (found.length !== ids.length) return { error: 'Everyone on the roster must be in this league' };
  }
  return { ids };
}

async function setRoster(trx, teamId, ids) {
  await trx.deleteFrom('league_team_members').where('team_id', '=', teamId).execute();
  if (ids.length) await trx.insertInto('league_team_members').values(ids.map((user_id) => ({ team_id: teamId, user_id }))).execute();
}

const findTeam = (db, req) => db.selectFrom('league_teams').selectAll()
  .where('id', '=', parseInt(req.params.id) || 0).where('league_id', '=', req.leagueId).executeTakeFirst();

// GET /teams — active teams with rosters (?all=1 adds removed ones)
router.get('/', async (req, res) => {
  try {
    res.json(usesTeams(req) ? await leagueTeams(getDb(), req.leagueId, { archived: req.query.all === '1' }) : []);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /teams/:id — a team's page: roster, record, seasons, opponents, last games
router.get('/:id', async (req, res) => {
  try {
    const db = getDb();
    if (!await findTeam(db, req)) return res.status(404).json({ error: 'Team not found' });
    const id = parseInt(req.params.id);
    const cfg = leagueSport(req.league);
    const teams = await leagueTeams(db, req.leagueId, { archived: true });
    const results = await teamResults(db, req.leagueId, { teamId: id });
    const split = (key) => [...new Set(results.map((r) => r[key]))]
      .map((value) => ({ value, ...summarise(results.filter((r) => r[key] === value), cfg) }));

    const recentIds = results.slice(0, 10).map((r) => r.game_id);
    const games = recentIds.length ? (await sql`
      SELECT g.*, v.name as venue_name FROM games g LEFT JOIN venues v ON v.id = g.venue_id
      WHERE g.id IN (${sql.join(recentIds)}) ORDER BY g.played_at DESC, g.id DESC
    `.execute(db)).rows : [];
    const [parts, comments] = await Promise.all([participantsByGame(db, recentIds), latestCommentByGame(db, recentIds)]);
    for (const g of games) {
      g.participants = parts.get(g.id) || [];
      g.latest_comment = comments.get(g.id) || null;
    }
    await attachGameStats(db, games);

    res.json({
      ...teams.find((t) => t.id === id),
      overall: summarise(results, cfg),
      seasons: split('season').map(({ value, ...s }) => ({ season: value, ...s })).sort((a, b) => b.season - a.season),
      opponents: split('opponent_id')
        .map(({ value, ...s }) => ({ team_id: value, name: teams.find((t) => t.id === value)?.name, ...s }))
        .sort((a, b) => b.gp - a.gp),
      recent_games: games,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /teams { name, member_ids? }
router.post('/', ...manage, async (req, res) => {
  try {
    const db = getDb();
    if (!usesTeams(req)) return res.status(400).json({ error: "This league's game doesn't use named teams" });
    const { rows } = await sql`SELECT COUNT(*) AS n FROM league_teams WHERE league_id = ${req.leagueId}`.execute(db);
    if (parseInt(rows[0].n) >= MAX_TEAMS) return res.status(400).json({ error: `A league can have ${MAX_TEAMS} teams at most` });
    const name = await checkName(db, req, req.body.name);
    if (name.error) return res.status(name.status || 400).json({ error: name.error });
    const roster = await checkRoster(db, req, req.body.member_ids || []);
    if (roster.error) return res.status(400).json({ error: roster.error });
    const id = await db.transaction().execute(async (trx) => {
      const row = await trx.insertInto('league_teams')
        .values({ league_id: req.leagueId, name: name.name, created_by_user_id: req.session.userId })
        .returning('id').executeTakeFirstOrThrow();
      await setRoster(trx, row.id, roster.ids);
      return row.id;
    });
    res.status(201).json((await leagueTeams(db, req.leagueId)).find((t) => t.id === id));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// PATCH /teams/:id { name?, member_ids?, archived? }
router.patch('/:id', ...manage, async (req, res) => {
  try {
    const db = getDb();
    const team = await findTeam(db, req);
    if (!team) return res.status(404).json({ error: 'Team not found' });
    const updates = {};
    if (req.body.name !== undefined) {
      const name = await checkName(db, req, req.body.name, team.id);
      if (name.error) return res.status(name.status || 400).json({ error: name.error });
      updates.name = name.name;
    }
    if (req.body.archived !== undefined) updates.archived_at = req.body.archived ? new Date().toISOString() : null;
    let roster = null;
    if (req.body.member_ids !== undefined) {
      roster = await checkRoster(db, req, req.body.member_ids);
      if (roster.error) return res.status(400).json({ error: roster.error });
    }
    await db.transaction().execute(async (trx) => {
      if (Object.keys(updates).length) await trx.updateTable('league_teams').set(updates).where('id', '=', team.id).execute();
      if (roster) await setRoster(trx, team.id, roster.ids);
    });
    res.json((await leagueTeams(db, req.leagueId, { archived: true })).find((t) => t.id === team.id));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// DELETE /teams/:id — a team that has played is archived, so its results stay
router.delete('/:id', ...manage, async (req, res) => {
  try {
    const db = getDb();
    const team = await findTeam(db, req);
    if (!team) return res.status(404).json({ error: 'Team not found' });
    const { rows } = await sql`SELECT 1 FROM games WHERE team1_id = ${team.id} OR team2_id = ${team.id} LIMIT 1`.execute(db);
    if (rows.length) {
      await db.updateTable('league_teams').set({ archived_at: new Date().toISOString() }).where('id', '=', team.id).execute();
    } else {
      await db.transaction().execute(async (trx) => {
        await setRoster(trx, team.id, []);
        await trx.deleteFrom('league_teams').where('id', '=', team.id).execute();
      });
    }
    res.json({ ok: true, archived: rows.length > 0 });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
