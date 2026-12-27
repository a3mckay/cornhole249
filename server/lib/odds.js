const { winProbability, expectedScore } = require('./elo');
const { getDb, sql } = require('../db');
const { DEFAULT_SPORT, getSport, isStoredSport } = require('./sports');
const { getSportRating, sqlVariant, variantRatings } = require('./sportRatings');

/**
 * Calculate matchup odds between two teams.
 * team1Ids, team2Ids: arrays of user IDs
 * sport: optional league sport — non-cornhole uses per-sport ELO (WS-E); cornhole
 *        (default/omitted) keeps using users.elo_rating, so it's unchanged.
 * variant: for pool, which game it is (8-ball unless told otherwise). Ratings,
 *        confidence and head-to-head then come from that game's results alone.
 * Returns { team1_pct, team2_pct, confidence, method, explanation }
 */
async function calculateOdds(team1Ids, team2Ids, sport = DEFAULT_SPORT, variant = null) {
  const db = getDb();

  // Get current Elo for each player
  const team1Players = team1Ids.length > 0
    ? await db.selectFrom('users')
        .select(['id', 'display_name', 'nickname', 'elo_rating'])
        .where('id', 'in', team1Ids)
        .execute()
    : [];

  const team2Players = team2Ids.length > 0
    ? await db.selectFrom('users')
        .select(['id', 'display_name', 'nickname', 'elo_rating'])
        .where('id', 'in', team2Ids)
        .execute()
    : [];

  const labels = getSport(sport).variantLabels;
  const pool = labels ? { variant: variant || 'eight_ball' } : null;
  if (pool) Object.assign(pool, await variantRatings(db, sport, pool.variant));

  // Swap in per-sport ratings for non-cornhole leagues (cornhole's elo_rating
  // mirror is authoritative, so we skip the lookups and stay byte-identical).
  if (pool) {
    for (const p of [...team1Players, ...team2Players]) p.elo_rating = pool.elos[p.id] ?? 1000;
  } else if (sport && sport !== DEFAULT_SPORT) {
    for (const p of [...team1Players, ...team2Players]) {
      const r = await getSportRating(db, p.id, sport);
      if (r != null) p.elo_rating = r;
      else if (isStoredSport(sport)) p.elo_rating = 1000;
    }
  }

  if (!team1Players.length || !team2Players.length) {
    return {
      team1_pct: 50, team2_pct: 50,
      confidence: 'Estimated', method: 'default',
      explanation: 'Insufficient player data. Defaulting to 50/50.',
    };
  }

  const avgElo1 = team1Players.reduce((s, p) => s + p.elo_rating, 0) / team1Players.length;
  const avgElo2 = team2Players.reduce((s, p) => s + p.elo_rating, 0) / team2Players.length;

  const { total: h2hGames, team1Wins } = await getMeetings(team1Ids, team2Ids, sport || DEFAULT_SPORT, db, pool?.variant);

  // Game counts for confidence calculation
  const getCount = async (userId) => (pool ? pool.played[userId] || 0 : getGameCount(userId, db));

  const counts1 = await Promise.all(team1Players.map((p) => getCount(p.id)));
  const counts2 = await Promise.all(team2Players.map((p) => getCount(p.id)));
  const minGames1 = Math.min(...counts1);
  const minGames2 = Math.min(...counts2);

  let confidence;
  if (minGames1 >= 10 && minGames2 >= 10 && h2hGames >= 3) confidence = 'High';
  else if (minGames1 >= 5 && minGames2 >= 5) confidence = 'Medium';
  else if (minGames1 >= 2 && minGames2 >= 2) confidence = 'Low';
  else confidence = 'Estimated';

  const rawP1 = winProbability(avgElo1, avgElo2);
  const team1_pct = Math.round(rawP1 * 100);
  const team2_pct = 100 - team1_pct;

  const t1Name = team1Players.map((p) => p.display_name).join(' & ');
  const t2Name = team2Players.map((p) => p.display_name).join(' & ');

  // The percentages come from Elo alone, so the head-to-head record is its own
  // sentence, and it is the favourite who gets named.
  const elo1 = Math.round(avgElo1), elo2 = Math.round(avgElo2);
  const has = (ids) => (ids.length > 1 ? 'have' : 'has');
  const basis = pool ? `${labels[pool.variant]} Elo ratings` : 'current Elo ratings';
  let explanation;
  if (confidence === 'Estimated') {
    explanation = `Limited data available. Using Elo ratings as best estimate (${elo1} vs ${elo2}).`;
  } else if (team1_pct === 50) {
    explanation = `An even matchup based on ${basis} (${elo1} vs ${elo2}).`;
  } else if (team1_pct > 50) {
    explanation = `${t1Name} ${has(team1Ids)} a ${team1_pct}% chance to win based on ${basis} (${elo1} vs ${elo2}).`;
  } else {
    explanation = `${t2Name} ${has(team2Ids)} a ${team2_pct}% chance to win based on ${basis} (${elo2} vs ${elo1}).`;
  }
  if (h2hGames >= 3) {
    explanation += ` In ${h2hGames} head-to-head games, ${t1Name} ${has(team1Ids)} won ${team1Wins}.`;
  }

  return {
    team1_pct, team2_pct, confidence,
    method: 'elo', explanation,
    elo_team1: Math.round(avgElo1), elo_team2: Math.round(avgElo2),
    h2h_games: h2hGames,
  };
}

/**
 * Three-way cutthroat odds — one win probability per player rather than a
 * winner-vs-losers split. Each player's chance is proportional to their average
 * expected score against the other two (per-sport Elo for non-cornhole), so the
 * three percentages sum to 100.
 *
 * playerIds: [winnerId, loser1Id, loser2Id] — order doesn't matter here.
 * Returns { cutthroat: true, players: [{ user_id, display_name, pct, elo }],
 *           confidence, method, explanation }.
 */
async function calculateCutthroatOdds(playerIds, sport = DEFAULT_SPORT) {
  const db = getDb();
  const ids = [...new Set(playerIds)];

  const players = ids.length
    ? await db.selectFrom('users')
        .select(['id', 'display_name', 'nickname', 'elo_rating'])
        .where('id', 'in', ids)
        .execute()
    : [];

  // Pool's three-ways are rated on cutthroat results alone.
  const own = getSport(sport).variantLabels ? await variantRatings(db, sport, 'cutthroat') : null;
  if (own) {
    for (const p of players) p.elo_rating = own.elos[p.id] ?? 1000;
  } else if (sport && sport !== DEFAULT_SPORT) {
    for (const p of players) {
      const r = await getSportRating(db, p.id, sport);
      if (r != null) p.elo_rating = r;
      else if (isStoredSport(sport)) p.elo_rating = 1000;
    }
  }

  if (players.length < 2) {
    const even = players.length ? Math.round(100 / players.length) : 0;
    return {
      cutthroat: true,
      players: players.map((p) => ({ user_id: p.id, display_name: p.display_name, pct: even, elo: Math.round(p.elo_rating) })),
      confidence: 'Estimated', method: 'default',
      explanation: 'Insufficient player data. Defaulting to an even split.',
    };
  }

  // Raw strength = mean expected score vs the other players; then normalise.
  const strengths = players.map((p) => {
    const others = players.filter((o) => o.id !== p.id);
    const avgExp = others.reduce((s, o) => s + expectedScore(p.elo_rating, o.elo_rating), 0) / others.length;
    return { player: p, strength: avgExp };
  });
  const total = strengths.reduce((s, x) => s + x.strength, 0) || 1;

  // Largest-remainder rounding so the displayed percentages sum to exactly 100.
  const rawPcts = strengths.map((x) => ({ ...x, raw: (x.strength / total) * 100 }));
  const floored = rawPcts.map((x) => ({ ...x, pct: Math.floor(x.raw), frac: x.raw - Math.floor(x.raw) }));
  let remainder = 100 - floored.reduce((s, x) => s + x.pct, 0);
  floored.sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < floored.length && remainder > 0; i++, remainder--) floored[i].pct += 1;

  const counts = await Promise.all(players.map((p) => (own ? own.played[p.id] || 0 : getGameCount(p.id, db))));
  const minGames = Math.min(...counts);
  let confidence;
  if (minGames >= 10) confidence = 'High';
  else if (minGames >= 5) confidence = 'Medium';
  else if (minGames >= 2) confidence = 'Low';
  else confidence = 'Estimated';

  const ordered = floored
    .map((x) => ({
      user_id: x.player.id,
      display_name: x.player.display_name,
      pct: x.pct,
      elo: Math.round(x.player.elo_rating),
    }))
    .sort((a, b) => b.pct - a.pct);

  const fav = ordered[0];
  const explanation = confidence === 'Estimated'
    ? `Limited data — three-way odds estimated from current Elo ratings.`
    : `${fav.display_name} is the favourite at ${fav.pct}% in this three-way, based on ${own ? 'Cutthroat' : 'current'} Elo ratings.`;

  return { cutthroat: true, players: ordered, confidence, method: 'elo', explanation };
}

async function getGameCount(userId, db) {
  const { rows } = await sql`SELECT COUNT(*) as c FROM game_participants WHERE user_id = ${userId}`.execute(db);
  return parseInt(rows[0].c);
}

/**
 * Games of one sport where these exact two sides played each other. The same
 * players split into different partnerships is a different matchup.
 */
async function getMeetings(team1Ids, team2Ids, sport, db, variant = null) {
  const ids = [...new Set([...team1Ids, ...team2Ids])];
  const { rows } = await sql`
    SELECT gp.game_id, gp.user_id, gp.team, gp.is_winner
    FROM game_participants gp
    JOIN games g ON g.id = gp.game_id
    JOIN leagues l ON l.id = g.league_id
    WHERE l.sport = ${sport} AND g.game_type IN ('1v1', '2v2')
      ${variant ? sql`AND ${sqlVariant} = ${variant}` : sql``}
      AND gp.user_id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
  `.execute(db);

  const games = new Map();
  for (const r of rows) games.set(r.game_id, [...(games.get(r.game_id) || []), r]);

  let total = 0, team1Wins = 0;
  for (const seats of games.values()) {
    const sideOf = (team) => {
      const teams = new Set(team.map((id) => seats.find((s) => s.user_id === id)?.team));
      return teams.size === 1 ? [...teams][0] : undefined;
    };
    const a = sideOf(team1Ids), b = sideOf(team2Ids);
    if (a === undefined || b === undefined || a === b) continue;
    total++;
    if (seats.some((s) => s.team === a && s.is_winner)) team1Wins++;
  }
  return { total, team1Wins };
}

module.exports = { calculateOdds, calculateCutthroatOdds };
