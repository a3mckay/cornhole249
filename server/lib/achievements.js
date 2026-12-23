const { getDb, sql } = require('../db');
const { getSport, leagueSport, DEFAULT_SPORT } = require('./sports');
const { playerStatTotals } = require('./storedGames');
const { record } = require('./record');

// Each definition may declare `appliesTo(sportConfig)`. Achievements that can't
// happen in a sport are neither awarded nor listed there (no rain at an indoor
// pool table). Omitted → applies to every sport.
const ACHIEVEMENT_DEFS = [
  { key: 'first_blood',    label: 'First Blood',    description: 'First game ever recorded in the league', icon: '🩸' },
  { key: 'win_streak_3',  label: 'On Fire',         description: 'Won 3 games in a row',                  icon: '🔥' },
  { key: 'win_streak_5',  label: 'Hot Hand',         description: 'Won 5 games in a row',                  icon: '🔥🔥' },
  { key: 'win_streak_10', label: 'Unstoppable',      description: 'Won 10 games in a row',                 icon: '👑' },
  { key: 'century',       label: 'Century',          description: 'Played 100 games',                      icon: '💯' },
  { key: 'giant_slayer',  label: 'Giant Slayer',     description: 'Beat a player with 70%+ win rate when you had under 40%', icon: '🗡️' },
  // Score-based sports only (pool earns it in race games, e.g. a 7–0 race).
  // Skunk sports (euchre) get 🦨 Skunk instead.
  { key: 'shutout',       label: 'Shutout',          description: 'Won a game where the opponent scored 0', icon: '🦾',
    appliesTo: (sport) => ['points', 'racks'].includes(sport.scoreModel) && sport.result !== 'low' && !sport.skunk && !sport.specials?.length },
  // Impossible in euchre (games are to 10), so not listed there.
  { key: 'comeback_kid',  label: 'Comeback Kid',     description: 'Won a game after trailing by 10+ points', icon: '💪',
    appliesTo: (sport) => sport.key !== 'euchre' && !sport.custom },
  { key: 'rain_warrior',  label: 'Rain Warrior',     description: '3+ wins in rainy conditions',            icon: '🌧️',
    appliesTo: (sport) => sport.outdoor !== false },
  { key: 'home_turf',     label: 'Home Turf',        description: '10+ wins at the same venue',             icon: '🏠' },
  { key: 'trash_talker',  label: 'Trash Talker',     description: 'Posted 25+ comments',                    icon: '💬' },
  { key: 'hype_machine',  label: 'Hype Machine',     description: 'Received 50+ comments on your games',   icon: '📣' },
  // Euchre milestones (EUCHRE_PLAN.md §2.5). Team-based ones go to both partners.
  { key: 'skunk',         label: 'Skunk',            description: 'Won a game where the other team never scored', icon: '🦨',
    appliesTo: (sport) => !!sport.skunk },
  { key: 'lone_wolf',     label: 'Lone Wolf',        description: 'Made 5 loners',                          icon: '🐺',
    appliesTo: (sport) => sport.key === 'euchre' },
  { key: 'brick_wall',    label: 'Brick Wall',       description: 'Euchred the callers 25 times',           icon: '🛡️',
    appliesTo: (sport) => sport.key === 'euchre' },
  { key: 'ice_water',     label: 'Ice Water',        description: 'Won 3 games by a single point (10–9)',   icon: '😬',
    appliesTo: (sport) => sport.key === 'euchre' },
];

// Euchre milestone thresholds.
const LONE_WOLF_LONERS = 5;
const BRICK_WALL_EUCHRES = 25;
const ICE_WATER_ONE_POINT_WINS = 3;

/**
 * The achievement definitions that apply in a sport, as plain JSON-safe objects
 * (the `appliesTo` predicate is stripped). Takes a sport key or a config. A
 * stored game's own badges come last, under `game:` keys so they can never
 * clash with the shared ones.
 */
function achievementsForSport(sportKey) {
  const sport = getSport(sportKey || DEFAULT_SPORT);
  return [
    ...ACHIEVEMENT_DEFS
      .filter((d) => !d.appliesTo || d.appliesTo(sport))
      .map(({ appliesTo, ...def }) => def), // eslint-disable-line no-unused-vars
    ...(sport.badges || []).map(badgeDef),
  ];
}

const badgeDef = (b) => ({ key: `game:${b.key}`, label: b.name, description: b.description, icon: b.emoji });

/**
 * Award an achievement. Returns true if newly inserted, false if already had it.
 * leagueId defaults to 1 (Cornhole249) for backward compat.
 */
async function awardAchievement(userId, key, leagueId = 1) {
  const db = getDb();
  try {
    const result = await db
      .insertInto('achievements')
      .values({ user_id: userId, achievement_key: key, league_id: leagueId })
      .onConflict((oc) => oc.columns(['user_id', 'achievement_key', 'league_id']).doNothing())
      .returning(['id'])
      .executeTakeFirst();
    return result !== undefined;
  } catch (e) {
    return false;
  }
}

async function hasAchievement(userId, key) {
  const db = getDb();
  const row = await db
    .selectFrom('achievements')
    .select(['id'])
    .where('user_id', '=', userId)
    .where('achievement_key', '=', key)
    .executeTakeFirst();
  return !!row;
}

/**
 * Evaluate and award achievements after a game is submitted.
 * Returns array of newly awarded achievement keys.
 */
async function evaluateAchievements(gameId) {
  const db = getDb();
  const awarded = [];

  const game = await db.selectFrom('games').selectAll().where('id', '=', gameId).executeTakeFirst();
  if (!game) return awarded;

  const leagueId = game.league_id || 1;

  // Only award what can happen in this league's sport.
  const { rows: sportRows } = await sql`SELECT sport, sport_settings_json FROM leagues WHERE id = ${leagueId}`.execute(db);
  const sportCfg = leagueSport(sportRows[0]);
  const applicable = new Set(achievementsForSport(sportCfg).map((d) => d.key));
  const awardIfApplicable = (userId, key, lid) => (applicable.has(key) ? awardAchievement(userId, key, lid) : false);

  const { rows: participants } = await sql`
    SELECT gp.*, u.elo_rating FROM game_participants gp
    JOIN users u ON gp.user_id = u.id
    WHERE gp.game_id = ${gameId}
  `.execute(db);

  for (const p of participants) {
    const userId = p.user_id;

    // first_blood: first game ever recorded in the league
    const { rows: totalRows } = await sql`SELECT COUNT(*) as c FROM games WHERE league_id = ${leagueId}`.execute(db);
    const totalGames = parseInt(totalRows[0].c);
    if (totalGames === 1) {
      if (await awardIfApplicable(userId, 'first_blood', leagueId)) awarded.push({ userId, key: 'first_blood' });
    }

    // century: 100 games played in this league
    const { rows: gpRows } = await sql`
      SELECT COUNT(*) as c FROM game_participants gp
      JOIN games g ON gp.game_id = g.id
      WHERE gp.user_id = ${userId} AND g.league_id = ${leagueId}
    `.execute(db);
    const gp = parseInt(gpRows[0].c);
    if (gp >= 100) {
      if (await awardIfApplicable(userId, 'century', leagueId)) awarded.push({ userId, key: 'century' });
    }

    if (p.is_winner) {
      // Win streaks (within this league)
      const { rows: recentGames } = await sql`
        SELECT gp.is_winner FROM game_participants gp
        JOIN games g ON gp.game_id = g.id
        WHERE gp.user_id = ${userId} AND g.league_id = ${leagueId}
        ORDER BY g.played_at DESC
        LIMIT 10
      `.execute(db);

      let streak = 0;
      for (const rg of recentGames) {
        if (rg.is_winner) streak++;
        else break;
      }

      if (streak >= 10) { if (await awardIfApplicable(userId, 'win_streak_10', leagueId)) awarded.push({ userId, key: 'win_streak_10' }); }
      if (streak >= 5)  { if (await awardIfApplicable(userId, 'win_streak_5',  leagueId)) awarded.push({ userId, key: 'win_streak_5' }); }
      if (streak >= 3)  { if (await awardIfApplicable(userId, 'win_streak_3',  leagueId)) awarded.push({ userId, key: 'win_streak_3' }); }

      // shutout: opponent scored 0 in a game that was actually scored. Win/loss
      // games are stored 1–0 (pool 8-ball without a race) and cutthroat as 1
      // vs 0s — neither is a real shutout, so require a real winning score.
      const opponentTeam = p.team === 1 ? 2 : 1;
      const { rows: oppRows } = await sql`
        SELECT SUM(score) as total FROM game_participants WHERE game_id = ${gameId} AND team = ${opponentTeam}
      `.execute(db);
      const realScore = game.game_type !== 'cutthroat' && (p.score || 0) > 1;
      if (realScore && oppRows[0] && parseInt(oppRows[0].total) === 0) {
        if (await awardIfApplicable(userId, 'shutout', leagueId)) awarded.push({ userId, key: 'shutout' });
        // 🦨 Skunk — the same shutout, in a skunk sport (euchre).
        if (await awardIfApplicable(userId, 'skunk', leagueId)) awarded.push({ userId, key: 'skunk' });
      }

      // 😬 Ice Water — 3+ one-point wins (euchre's only one-point game is 10–9).
      if (applicable.has('ice_water')) {
        const { rows: closeRows } = await sql`
          SELECT COUNT(*) as c FROM game_participants gp
          JOIN games g ON gp.game_id = g.id
          JOIN (
            SELECT game_id, team, MAX(score) as s FROM game_participants GROUP BY game_id, team
          ) opp ON opp.game_id = gp.game_id AND opp.team != gp.team
          WHERE gp.user_id = ${userId} AND gp.is_winner = 1 AND g.league_id = ${leagueId}
            AND gp.score - opp.s = 1
        `.execute(db);
        if (parseInt(closeRows[0].c) >= ICE_WATER_ONE_POINT_WINS) {
          if (await awardIfApplicable(userId, 'ice_water', leagueId)) awarded.push({ userId, key: 'ice_water' });
        }
      }

      // giant_slayer: beat a 70%+ win-rate player when you're under 40%
      const myStats = await getUserWinRate(userId, leagueId, db);
      if (myStats.rate < 0.4 && myStats.gp >= 5) {
        const opponentParticipants = participants.filter((op) => op.team === opponentTeam);
        for (const opp of opponentParticipants) {
          const oppStats = await getUserWinRate(opp.user_id, leagueId, db);
          if (oppStats.rate > 0.7 && oppStats.gp >= 5) {
            if (await awardIfApplicable(userId, 'giant_slayer', leagueId)) awarded.push({ userId, key: 'giant_slayer' });
            break;
          }
        }
      }

      // rain_warrior: 3+ wins in rainy conditions (in this league)
      if (game.weather_json) {
        const weather = JSON.parse(game.weather_json);
        const condition = (weather.condition || '').toLowerCase();
        if (condition.includes('rain') || condition.includes('drizzle')) {
          const { rows: rainRows } = await sql`
            SELECT COUNT(*) as c FROM game_participants gp
            JOIN games g ON gp.game_id = g.id
            WHERE gp.user_id = ${userId} AND gp.is_winner = 1 AND g.league_id = ${leagueId}
            AND (g.weather_json LIKE '%"condition":"Rain%'
              OR g.weather_json LIKE '%"condition":"Drizzle%'
              OR g.weather_json LIKE '%"condition":"Heavy Rain%')
          `.execute(db);
          if (parseInt(rainRows[0].c) >= 3) {
            if (await awardIfApplicable(userId, 'rain_warrior', leagueId)) awarded.push({ userId, key: 'rain_warrior' });
          }
        }
      }

      // home_turf: 10+ wins at same venue (in this league)
      if (game.venue_id) {
        const { rows: venueRows } = await sql`
          SELECT COUNT(*) as c FROM game_participants gp
          JOIN games g ON gp.game_id = g.id
          WHERE gp.user_id = ${userId} AND gp.is_winner = 1
          AND g.venue_id = ${game.venue_id} AND g.league_id = ${leagueId}
        `.execute(db);
        if (parseInt(venueRows[0].c) >= 10) {
          if (await awardIfApplicable(userId, 'home_turf', leagueId)) awarded.push({ userId, key: 'home_turf' });
        }
      }
    }

    // 🐺 Lone Wolf / 🛡️ Brick Wall — the player's team loner / euchre totals
    // in this league (counts are stored on both partners' rows).
    if (applicable.has('lone_wolf') || applicable.has('brick_wall')) {
      const { rows: countRows } = await sql`
        SELECT SUM(COALESCE(gp.loners, 0)) as loners, SUM(COALESCE(gp.euchres, 0)) as euchres
        FROM game_participants gp JOIN games g ON gp.game_id = g.id
        WHERE gp.user_id = ${userId} AND g.league_id = ${leagueId}
      `.execute(db);
      if ((parseInt(countRows[0].loners) || 0) >= LONE_WOLF_LONERS) {
        if (await awardIfApplicable(userId, 'lone_wolf', leagueId)) awarded.push({ userId, key: 'lone_wolf' });
      }
      if ((parseInt(countRows[0].euchres) || 0) >= BRICK_WALL_EUCHRES) {
        if (await awardIfApplicable(userId, 'brick_wall', leagueId)) awarded.push({ userId, key: 'brick_wall' });
      }
    }

    // A stored game's own badges: totals of wins, special results or stats.
    if (sportCfg.badges?.length) {
      const totals = (await playerStatTotals(db, leagueId, { userId })).get(userId) || {};
      totals.wins = (await getUserWinRate(userId, leagueId, db)).wins;
      for (const badge of sportCfg.badges) {
        if ((totals[badge.on] || 0) < badge.target) continue;
        const key = `game:${badge.key}`;
        if (await awardIfApplicable(userId, key, leagueId)) awarded.push({ userId, key });
      }
    }

    // trash_talker: 25+ comments in this league
    const { rows: commentRows } = await sql`
      SELECT COUNT(*) as c FROM comments WHERE user_id = ${userId} AND league_id = ${leagueId}
    `.execute(db);
    if (parseInt(commentRows[0].c) >= 25) {
      if (await awardIfApplicable(userId, 'trash_talker', leagueId)) awarded.push({ userId, key: 'trash_talker' });
    }

    // hype_machine: received 50+ comments on own games in this league
    const { rows: hypeRows } = await sql`
      SELECT COUNT(*) as c FROM comments c
      JOIN game_participants gp ON c.game_id = gp.game_id
      WHERE gp.user_id = ${userId} AND c.league_id = ${leagueId}
    `.execute(db);
    if (parseInt(hypeRows[0].c) >= 50) {
      if (await awardIfApplicable(userId, 'hype_machine', leagueId)) awarded.push({ userId, key: 'hype_machine' });
    }
  }

  return awarded;
}

async function getUserWinRate(userId, leagueId, db) {
  const { rows } = await sql`
    SELECT COUNT(*) as gp, SUM(gp.is_winner) as wins, SUM(gp.is_draw) as draws
    FROM game_participants gp
    JOIN games g ON gp.game_id = g.id
    WHERE gp.user_id = ${userId} AND g.league_id = ${leagueId}
  `.execute(db);
  const { gp, wins, draws } = record(rows[0]);
  return { gp, wins, rate: gp > 0 ? (wins + draws / 2) / gp : 0 };
}

module.exports = { ACHIEVEMENT_DEFS, achievementsForSport, badgeDef, evaluateAchievements, awardAchievement, hasAchievement };
