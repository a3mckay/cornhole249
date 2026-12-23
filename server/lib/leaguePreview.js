const { sql } = require('../db');

const { FREE_MEMBER_CAP, leagueHasProAccess } = require('./plan');
const { headlineView, leagueSport, formatLabel } = require('./sports');
const { attachGameStats } = require('./storedGames');
const { gameSides } = require('./gameSides');
const { record, sqlDraws, sqlPoints, sqlRate } = require('./record');
const { teamStandings } = require('./leagueTeams');

async function leaguePreview(db, leagueId) {
  const year = new Date().getFullYear();

  const league = await db
    .selectFrom('leagues')
    .selectAll()
    .where('id', '=', leagueId)
    .executeTakeFirst();
  if (!league) return null;
  const sportCfg = leagueSport(league);

  const memberAvatars = await db
    .selectFrom('users')
    .innerJoin('league_memberships', (j) =>
      j.onRef('league_memberships.user_id', '=', 'users.id')
       .on('league_memberships.league_id', '=', leagueId)
    )
    .select(['users.display_name', 'users.avatar_url'])
    .orderBy('users.created_at')
    .limit(12)
    .execute();

  const { rows: countRows } = await sql`
    SELECT COUNT(*) as n FROM league_memberships WHERE league_id = ${leagueId}
  `.execute(db);
  const memberCount = parseInt(countRows[0].n);
  const hasPro = await leagueHasProAccess(db, leagueId);

  const { rows: top3Rows } = await sql`
    SELECT
      gp.user_id,
      u.display_name,
      u.avatar_url,
      COUNT(*) as gp,
      SUM(gp.is_winner) as wins,
      ${sqlDraws} as draws
    FROM game_participants gp
    JOIN games g ON gp.game_id = g.id
      ${headlineView(sportCfg) === '1v1' ? sql`AND g.game_type = '1v1'` : sql``}
      AND g.season = ${year}
      AND g.league_id = ${leagueId}
    JOIN users u ON gp.user_id = u.id
    GROUP BY gp.user_id, u.display_name, u.avatar_url
    ORDER BY ${sqlPoints} DESC,
             ${sqlRate} DESC
    LIMIT 3
  `.execute(db);

  // Teams that log by name alone have no player records, so lead with the teams.
  const topTeams = !top3Rows.length && sportCfg.team?.named
    ? (await teamStandings(db, leagueId, { season: year, cfg: sportCfg })).slice(0, 3)
      .map(({ rank, name, wins, losses, draws, win_pct }) => ({ rank, display_name: name, avatar_url: null, wins, losses, draws, win_pct }))
    : null;

  const top3 = topTeams || top3Rows.map((r, i) => ({
    rank: i + 1,
    display_name: r.display_name,
    avatar_url: r.avatar_url,
    wins: record(r).wins,
    losses: record(r).losses,
    draws: record(r).draws,
    win_pct: record(r).win_pct,
  }));

  const { rows: recentGames } = await sql`
    SELECT g.*, v.name as venue_name
    FROM games g
    LEFT JOIN venues v ON g.venue_id = v.id
    WHERE g.league_id = ${leagueId}
    ORDER BY g.played_at DESC
    LIMIT 3
  `.execute(db);

  const hydratedGames = await Promise.all(
    recentGames.map(async (g) => {
      const { rows: participants } = await sql`
        SELECT gp.id, gp.team, gp.score, gp.is_winner, gp.is_draw, gp.placement, u.display_name, u.avatar_url
        FROM game_participants gp
        JOIN users u ON gp.user_id = u.id
        WHERE gp.game_id = ${g.id}
        ORDER BY gp.team, gp.id
      `.execute(db);
      if (sportCfg.custom) {
        g.participants = participants;
        await attachGameStats(db, [g]);
      }
      const { sides: [one, two], winner } = gameSides(g, participants, sportCfg);
      const team1 = one.players;
      const team2 = two.players;
      return {
        id: g.id,
        game_type: g.game_type,
        played_at: g.played_at,
        venue_name: g.venue_name,
        team1: team1.map((p) => ({ display_name: p.display_name, avatar_url: p.avatar_url })),
        team2: team2.map((p) => ({ display_name: p.display_name, avatar_url: p.avatar_url })),
        score1: sportCfg.custom ? one.score : team1[0]?.score ?? null,
        score2: sportCfg.custom ? two.score : team2[0]?.score ?? null,
        winner_team: winner, // 0 = draw
        ...(one.team_name ? { team1_name: one.team_name, team2_name: two.team_name } : {}),
        ...(sportCfg.custom ? { format_label: formatLabel(sportCfg, g.game_type) } : {}),
        // Free-for-all: one line per player, best finish first.
        ...(g.game_type === 'ffa' ? {
          places: participants.map((p) => ({ display_name: p.display_name, avatar_url: p.avatar_url, score: p.score, placement: p.placement })),
        } : {}),
      };
    })
  );

  return {
    league_id: league.id,
    league_name: league.name,
    league_slug: league.slug,
    ...(sportCfg.custom ? { sport_config: sportCfg } : {}),
    tagline: league.tagline,
    is_public: !!league.is_public,
    member_count: memberCount,
    member_limit: hasPro ? null : FREE_MEMBER_CAP,
    is_full: !hasPro && memberCount >= FREE_MEMBER_CAP,
    member_avatars: memberAvatars,
    top3,
    recent_games: hydratedGames,
  };
}

module.exports = { leaguePreview };
