/**
 * Named teams (the Tuesday Night Sluggers): the database side. Rosters are
 * optional and only say who belongs to a team; each game lists its own players,
 * so a changed roster never rewrites an old result.
 */
const { record, points, currentStreak, outcome } = require('./record');

/** Map<game id, { 1: [user_id], 2: [user_id] }> from the games' named teams. */
async function rostersFor(db, games) {
  const ids = [...new Set(games.flatMap((g) => [g.team1_id, g.team2_id]).filter(Boolean))];
  const rows = ids.length
    ? await db.selectFrom('league_team_members').selectAll().where('team_id', 'in', ids).execute()
    : [];
  const on = (teamId) => rows.filter((r) => r.team_id === teamId).map((r) => r.user_id);
  return new Map(games.map((g) => [g.id, { 1: on(g.team1_id), 2: on(g.team2_id) }]));
}

/** This league's teams with their rosters, by name. */
async function leagueTeams(db, leagueId, { archived = false } = {}) {
  let query = db.selectFrom('league_teams').select(['id', 'name', 'archived_at']).where('league_id', '=', leagueId);
  if (!archived) query = query.where('archived_at', 'is', null);
  const teams = await query.execute();
  const members = teams.length
    ? await db.selectFrom('league_team_members as m').innerJoin('users as u', 'u.id', 'm.user_id')
      .select(['m.team_id', 'u.id as user_id', 'u.display_name', 'u.nickname', 'u.avatar_url'])
      .where('m.team_id', 'in', teams.map((t) => t.id)).orderBy('u.display_name').execute()
    : [];
  return teams
    .map(({ archived_at, ...t }) => ({
      ...t, archived: !!archived_at,
      members: members.filter((m) => m.team_id === t.id).map(({ team_id, ...m }) => m), // eslint-disable-line no-unused-vars
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** One game as each named team saw it, newest first: { team_id, scored, against, is_winner, is_draw, … } */
async function teamResults(db, leagueId, { season = null, teamId = null } = {}) {
  let query = db.selectFrom('games')
    .select(['id', 'season', 'played_at', 'team1_id', 'team2_id', 'team1_score', 'team2_score', 'winner_team'])
    .where('league_id', '=', leagueId).where('team1_id', 'is not', null);
  if (season) query = query.where('season', '=', season);
  if (teamId) query = query.where((eb) => eb.or([eb('team1_id', '=', teamId), eb('team2_id', '=', teamId)]));
  const games = await query.orderBy('played_at', 'desc').orderBy('id', 'desc').execute();
  return games.flatMap((g) => [1, 2].map((t) => ({
    game_id: g.id, season: g.season, played_at: g.played_at,
    team_id: g[`team${t}_id`], opponent_id: g[`team${3 - t}_id`],
    scored: g[`team${t}_score`], against: g[`team${3 - t}_score`],
    is_winner: g.winner_team === t ? 1 : 0, is_draw: g.winner_team === 0 ? 1 : 0,
  }))).filter((r) => r.team_id && (!teamId || r.team_id === teamId));
}

/** W–L–D and the rest from a team's results (newest first). */
function summarise(results, cfg) {
  const count = (o) => results.filter((r) => outcome(r) === o).length;
  const rec = record({ gp: results.length, wins: count('W'), draws: count('D') });
  const sum = (k) => results.reduce((n, r) => n + (Number(r[k]) || 0), 0);
  return {
    ...rec,
    pts: points(rec),
    // Good is positive, so it flips where the lowest score wins.
    plus_minus: (cfg?.result === 'low' ? -1 : 1) * (sum('scored') - sum('against')),
    streak: currentStreak(results),
    last5: results.slice(0, 5).map(outcome),
  };
}

/** The named-team table: every team that has played, best first. */
async function teamStandings(db, leagueId, { season = null, cfg } = {}) {
  const [teams, results] = await Promise.all([
    leagueTeams(db, leagueId, { archived: true }), teamResults(db, leagueId, { season }),
  ]);
  return teams
    .map((t) => ({ team_id: t.id, name: t.name, members: t.members, ...summarise(results.filter((r) => r.team_id === t.id), cfg) }))
    .filter((t) => t.gp > 0)
    .sort((a, b) => b.pts - a.pts || b.win_pct - a.win_pct || b.plus_minus - a.plus_minus || a.name.localeCompare(b.name))
    .map((t, i) => ({ rank: i + 1, ...t }));
}

module.exports = { rostersFor, leagueTeams, teamResults, summarise, teamStandings };
