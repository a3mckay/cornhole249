// OG image HTTP routes. Each route loads the underlying entity, shapes it into
// the template's prop format, renders to PNG via satori+resvg, and serves the
// result with a disk cache keyed by a content hash so unchanged data is served
// straight from disk.

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { getDb, sql } = require('../db');
const { render } = require('./render');
const {
  gameCard,
  placesCard,
  playerCard,
  standingsCard,
  tournamentOverviewCard,
  tournamentMatchCard,
  fallbackCard,
} = require('./templates');

const { getSport, DEFAULT_SPORT, sportFormats, formatLabel, headlineView, leagueSport, sportForGame } = require('../lib/sports');
const { specialsInGame } = require('../lib/gameDefs');
const { attachGameStats } = require('../lib/storedGames');
const { gameSides } = require('../lib/gameSides');
const { teamStandings } = require('../lib/leagueTeams');
const { outcome, record, winPct, points, currentStreak, sqlDraws, sqlPoints, sqlRate } = require('../lib/record');
const { isSkunk, isNailBiter } = require('../lib/euchre');

const router = express.Router();

// League context for a card: name + sport accent (+ the sport key). Looked up
// by slug (?league=…) or id (the entity's league_id). Unknown/missing → the
// flagship cornhole249 league, which is what every card showed before.
async function resolveLeague(db, { slug, id } = {}) {
  let row = null;
  if (slug) {
    row = await db.selectFrom('leagues').select(['id', 'name', 'slug', 'sport', 'sport_settings_json']).where('slug', '=', String(slug)).executeTakeFirst();
  } else if (id) {
    row = await db.selectFrom('leagues').select(['id', 'name', 'slug', 'sport', 'sport_settings_json']).where('id', '=', parseInt(id)).executeTakeFirst();
  }
  if (!row) {
    row = await db.selectFrom('leagues').select(['id', 'name', 'slug', 'sport', 'sport_settings_json']).where('id', '=', 1).executeTakeFirst();
  }
  const sport = row?.sport || DEFAULT_SPORT;
  return {
    id: row?.id ?? 1,
    name: row?.name || 'Cornhole249',
    slug: row?.slug || 'cornhole249',
    sport,
    cfg: leagueSport(row),
    accent: getSport(sport).accent,
  };
}

// DiceBear serves SVG by default; satori renders SVGs poorly as <img> sources.
// Swap the format segment so satori gets a PNG it can decode.
function normalizeAvatarUrl(url) {
  if (!url) return null;
  // data URLs (uploaded photos) — pass through as-is
  if (url.startsWith('data:')) return url;
  // DiceBear SVG → PNG
  return url.replace('/svg?', '/png?');
}

// Disk cache. In production this lives on the Railway Volume so PNGs survive
// restarts. Files are written as `{type}-{id}-{contentHash}.png`; a data
// change produces a new hash and the old file becomes orphaned (a sweeper
// can clean those up later — they're ~50KB each).
const cacheDir = path.join(__dirname, 'cache');
fs.mkdirSync(cacheDir, { recursive: true });

function hashData(data) {
  return crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 12);
}

// Serve a PNG: hash the data, check the disk cache, render+write on miss.
// Always sets Cache-Control + Content-Type headers.
async function serveCard(res, type, id, data, buildNode) {
  try {
    const hash = hashData(data);
    const file = path.join(cacheDir, `${type}-${id}-${hash}.png`);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400');
    if (fs.existsSync(file)) {
      return fs.createReadStream(file).pipe(res);
    }
    const png = await render(buildNode(data));
    fs.writeFileSync(file, png);
    return res.end(png);
  } catch (err) {
    console.error(`[OG] render failed for ${type}/${id}:`, err);
    return serveFallback(res);
  }
}

async function serveFallback(res) {
  try {
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    const png = await render(fallbackCard());
    return res.end(png);
  } catch (err) {
    console.error('[OG] fallback render failed:', err);
    return res.status(500).end();
  }
}

// ── /og/game/:id.png ────────────────────────────────────────────────────────
router.get('/game/:id.png', async (req, res) => {
  try {
    const db = getDb();
    const id = parseInt(req.params.id);
    if (!id) return serveFallback(res);

    const { rows: gameRows } = await sql`
      SELECT g.*, v.name as venue_name
      FROM games g
      LEFT JOIN venues v ON g.venue_id = v.id
      WHERE g.id = ${id}
    `.execute(db);
    const game = gameRows[0];
    if (!game) return serveFallback(res);

    const { rows: participants } = await sql`
      SELECT gp.*, u.display_name, u.avatar_url
      FROM game_participants gp
      JOIN users u ON gp.user_id = u.id
      WHERE gp.game_id = ${id}
      ORDER BY gp.team, gp.id
    `.execute(db);

    const team1 = participants.filter((p) => p.team === 1);
    const team2 = participants.filter((p) => p.team === 2);
    // A game between named teams doesn't have to say who played.
    if ((!team1.length || !team2.length) && !game.team1_id) return serveFallback(res);

    let weather = null;
    // Indoor sports never show weather (older pool games may still have some saved).
    const gameSport = (await db.selectFrom('leagues').select(['sport']).where('id', '=', game.league_id).executeTakeFirst())?.sport;
    if (game.weather_json && getSport(gameSport || DEFAULT_SPORT).outdoor !== false) {
      try { weather = JSON.parse(game.weather_json); } catch (e) { /* ignore */ }
    }

    const league = await resolveLeague(db, { id: game.league_id });
    // Euchre flourish: 🦨 Skunked! (losers on 0) or 😬 Nail-biter (10–9).
    let flourish = null;
    if (league.sport === 'euchre') {
      const win = Math.max(team1[0].score, team2[0].score);
      const lose = Math.min(team1[0].score, team2[0].score);
      if (isSkunk(win, lose)) flourish = '🦨 Skunked!';
      else if (isNailBiter(win, lose)) flourish = '😬 Nail-biter';
    }
    const venue = game.venue_name || null;
    if (league.cfg.custom) {
      game.participants = participants;
      await attachGameStats(db, [game]);
      const played = sportForGame(league.sport, game);
      const specials = specialsInGame(played, participants);
      if (game.game_type === 'ffa') {
        return serveCard(res, 'game', id, {
          league_name: league.name,
          accent: league.accent,
          format_badge: formatLabel(played, 'ffa'),
          played_at: game.played_at,
          venue,
          players: participants.map((p) => ({
            name: p.display_name, avatarUrl: normalizeAvatarUrl(p.avatar_url), score: played.scoreModel === 'result' ? null : p.score, place: p.placement,
            tag: specials.filter((s) => s.players.includes(p)).map((s) => `${s.special.emoji} ${s.special.name}`)[0] || null,
          })),
        }, placesCard);
      }
      if (specials.length) flourish = `${specials[0].special.emoji} ${specials[0].special.name}!`;
    }
    // Built-in sports keep showing the raw score; stored games may have a draw,
    // a named team or no score at all.
    const { sides: [one, two], winner } = gameSides(game, participants, league.cfg.custom ? sportForGame(league.sport, game) : null);
    const face = (side) => (side.team_name
      ? [{ name: side.team_name, avatarUrl: null }]
      : side.players.map((p) => ({ name: p.display_name, avatarUrl: normalizeAvatarUrl(p.avatar_url) })));
    const data = {
      ...(league.cfg.custom ? { winner } : {}),
      game_type: game.game_type,
      custom: league.cfg.custom, // stored game: chip in its own colour
      flourish,
      // Format chip only when the sport plays more than one format.
      format_badge: league.cfg.custom
        ? formatLabel(league.cfg, game.game_type)
        : (sportFormats(league.sport).length > 1 ? game.game_type : null),
      league_name: league.name,
      accent: league.accent,
      played_at: game.played_at,
      team1: face(one),
      team2: face(two),
      t1Score: league.cfg.custom ? one.score : team1[0].score,
      t2Score: league.cfg.custom ? two.score : team2[0].score,
      venue,
      // Note: weather_json stores condition but no emoji field — the template
      // derives the emoji from condition via its WEATHER_EMOJI lookup.
      weather: weather
        ? { condition: weather.condition, temp_c: weather.temp_c }
        : null,
    };

    return serveCard(res, 'game', id, data, gameCard);
  } catch (e) {
    console.error('[OG] /game error:', e);
    return serveFallback(res);
  }
});

// ── /og/player/:id.png ──────────────────────────────────────────────────────
router.get('/player/:id.png', async (req, res) => {
  try {
    const db = getDb();
    const id = parseInt(req.params.id);
    if (!id) return serveFallback(res);

    const user = await db
      .selectFrom('users')
      .select(['id', 'display_name', 'nickname', 'avatar_url'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!user) return serveFallback(res);

    // ?league=<slug> scopes the card to that league (what the league-scoped
    // profile shows). Without it the card keeps its original all-leagues stats
    // so previously shared links render the same.
    const scoped = req.query.league ? await resolveLeague(db, { slug: req.query.league }) : null;
    const leagueId = scoped ? scoped.id : null;
    const leagueCond = leagueId ? sql`AND g.league_id = ${leagueId}` : sql``;

    const low = scoped?.cfg.result === 'low'; // fewest points wins

    // Career stats (uses MAX(score) on opponent team — handles the 2v2 doubled-
    // score issue, same as /api/users/:id).
    const { rows: statsRows } = await sql`
      SELECT COUNT(*) as gp, SUM(gp.is_winner) as wins, ${sqlDraws} as draws
      FROM game_participants gp
      JOIN games g ON g.id = gp.game_id
      WHERE gp.user_id = ${id} ${leagueCond}
    `.execute(db);
    const stats = statsRows[0] || {};

    const { rows: diffRows } = await sql`
      SELECT ${low ? sql`SUM(opp.total_score - gp.score)` : sql`SUM(gp.score - opp.total_score)`} as plus_minus
      FROM game_participants gp
      JOIN (
        SELECT game_id, team, ${low ? sql`MIN(score)` : sql`MAX(score)`} as total_score
        FROM game_participants GROUP BY game_id, team
      ) opp ON opp.game_id = gp.game_id AND opp.team != gp.team
      JOIN games g ON g.id = gp.game_id
      WHERE gp.user_id = ${id} ${leagueCond}
    `.execute(db);
    const diff = diffRows[0] || {};

    // Current streak — walk recent games, count consecutive same-result.
    const { rows: recent } = await sql`
      SELECT gp.is_winner, gp.is_draw
      FROM game_participants gp
      JOIN games g ON gp.game_id = g.id
      WHERE gp.user_id = ${id} ${leagueCond}
      ORDER BY g.played_at DESC
      LIMIT 30
    `.execute(db);

    const streak = currentStreak(recent);

    // Individual rank: 1v1 standings, or the all-games 'players' view for a
    // partners-only sport (it has no 1v1 games).
    const sportKey = scoped ? scoped.sport : DEFAULT_SPORT;
    const individualView = headlineView(scoped ? scoped.cfg : DEFAULT_SPORT);
    const rank_1v1 = await computeRank1v1(db, id, leagueId, individualView);
    const rank_2v2 = await computeBestRank2v2(db, id, leagueId);

    const { gp, wins, losses, draws, win_pct } = record(stats);

    const data = {
      display_name: user.display_name,
      nickname: user.nickname || null,
      avatar_url: normalizeAvatarUrl(user.avatar_url),
      gp,
      wins,
      losses,
      draws,
      win_pct,
      plus_minus: scoped?.cfg.scoreModel === 'result' ? null : diff.plus_minus || 0,
      streak,
      rank_1v1,
      rank_2v2,
      rank_labels: {
        individual: formatLabel(sportKey, individualView),
        pair: formatLabel(sportKey, '2v2'),
      },
      accent: scoped ? scoped.accent : undefined,
    };

    return serveCard(res, 'player', leagueId ? `${id}-l${leagueId}` : id, data, playerCard);
  } catch (e) {
    console.error('[OG] /player error:', e);
    return serveFallback(res);
  }
});

// ── /og/standings.png ───────────────────────────────────────────────────────
// Query string: ?league=<slug> (default cornhole249), ?type=1v1|2v2|players
// (default: the sport's first view), ?season=YYYY. Scoped to that one league —
// it used to mix every league's games into a "Cornhole249" image.
router.get('/standings.png', async (req, res) => {
  try {
    const db = getDb();
    const league = await resolveLeague(db, { slug: req.query.league || 'cornhole249' });
    const named = league.cfg.team?.named;
    const views = league.cfg.custom
      ? [...new Set([...(named ? ['team'] : []), headlineView(league.cfg), 'players', ...league.cfg.gameTypes])]
      : sportFormats(league.sport).includes('1v1') ? ['1v1', '2v2'] : ['players', '2v2'];
    const type = views.includes(req.query.type) ? req.query.type : views[0];
    const season = req.query.season ? parseInt(req.query.season) : null;

    const low = league.cfg.result === 'low';
    const rows = type === 'team' && named
      ? (await teamStandings(db, league.id, { season, cfg: league.cfg })).map((t) => ({ ...t, display_name: t.name, avatar_url: null }))
      : type === '2v2'
        ? await buildStandings2v2(db, season, league.id, low)
        : await buildStandings1v1(db, season, league.id, type === 'players' ? null : type, low);

    const label = formatLabel(league.sport, type);
    const period_label = season
      ? `Standings · ${label} · ${season}`
      : `Standings · ${label} · All Time`;

    const data = {
      league_name: league.name,
      period_label,
      rows: rows.slice(0, 5),
      accent: league.accent,
      draws: !!league.cfg.scoring?.ties,
      scores: league.cfg.scoreModel !== 'result',
    };

    const id = `l${league.id}-${type}-${season || 'all'}`;
    return serveCard(res, 'standings', id, data, standingsCard);
  } catch (e) {
    console.error('[OG] /standings error:', e);
    return serveFallback(res);
  }
});

// ── /og/tournament/:id.png ──────────────────────────────────────────────────
router.get('/tournament/:id.png', async (req, res) => {
  try {
    const db = getDb();
    const id = parseInt(req.params.id);
    if (!id) return serveFallback(res);

    const t = await db.selectFrom('tournaments').selectAll().where('id', '=', id).executeTakeFirst();
    if (!t) return serveFallback(res);

    const { rows: matches } = await sql`
      SELECT * FROM tournament_matches
      WHERE tournament_id = ${id}
      ORDER BY round, match_number
    `.execute(db);

    // Group matches by round and hydrate team display
    const byRound = {};
    for (const m of matches) {
      if (!byRound[m.round]) byRound[m.round] = [];
      byRound[m.round].push(m);
    }
    const roundNumbers = Object.keys(byRound)
      .map(Number)
      .sort((a, b) => a - b);

    const rounds = await Promise.all(
      roundNumbers.map((r) =>
        Promise.all(byRound[r].map((m) => hydrateMatchForOverview(db, m)))
      )
    );

    const league = await resolveLeague(db, { id: t.league_id });
    const data = {
      name: t.name,
      game_type: t.game_type,
      accent: league.accent,
      format: t.format,
      status: t.status,
      teams_count: rounds[0] ? rounds[0].length * 2 : null,
      rounds,
    };

    return serveCard(res, 'tournament', id, data, tournamentOverviewCard);
  } catch (e) {
    console.error('[OG] /tournament error:', e);
    return serveFallback(res);
  }
});

// ── /og/tournament/:id/match/:matchId.png ───────────────────────────────────
router.get('/tournament/:id/match/:matchId.png', async (req, res) => {
  try {
    const db = getDb();
    const matchId = parseInt(req.params.matchId);
    if (!matchId) return serveFallback(res);

    const match = await db
      .selectFrom('tournament_matches')
      .selectAll()
      .where('id', '=', matchId)
      .executeTakeFirst();
    if (!match) return serveFallback(res);

    const t = await db
      .selectFrom('tournaments')
      .selectAll()
      .where('id', '=', match.tournament_id)
      .executeTakeFirst();
    if (!t) return serveFallback(res);

    const t1Ids = JSON.parse(match.team1_player_ids || '[]');
    const t2Ids = JSON.parse(match.team2_player_ids || '[]');
    const t1Players = (await Promise.all(t1Ids.map((uid) => playerObj(db, uid)))).filter(Boolean);
    const t2Players = (await Promise.all(t2Ids.map((uid) => playerObj(db, uid)))).filter(Boolean);
    if (!t1Players.length || !t2Players.length) return serveFallback(res);

    const { rows: totalRoundsRows } = await sql`
      SELECT MAX(round) as r FROM tournament_matches WHERE tournament_id = ${match.tournament_id}
    `.execute(db);
    const totalRounds = totalRoundsRows[0]?.r;

    const league = await resolveLeague(db, { id: t.league_id });
    const data = {
      tournament_name: t.name,
      round_label: roundLabel(totalRounds, match.round),
      game_type: t.game_type,
      accent: league.accent,
      team1: t1Players,
      team2: t2Players,
      t1Score: match.score_team1 ?? 0,
      t2Score: match.score_team2 ?? 0,
    };

    return serveCard(res, 'tournament-match', matchId, data, tournamentMatchCard);
  } catch (e) {
    console.error('[OG] /tournament/match error:', e);
    return serveFallback(res);
  }
});

// ── /og/fallback.png ────────────────────────────────────────────────────────
router.get('/fallback.png', async (req, res) => {
  return serveFallback(res);
});

// ── helpers ─────────────────────────────────────────────────────────────────

async function playerName(db, userId) {
  const u = await db
    .selectFrom('users')
    .select(['display_name'])
    .where('id', '=', userId)
    .executeTakeFirst();
  return u ? u.display_name : null;
}

async function playerObj(db, userId) {
  const u = await db
    .selectFrom('users')
    .select(['display_name', 'avatar_url'])
    .where('id', '=', userId)
    .executeTakeFirst();
  if (!u) return null;
  return { name: u.display_name, avatarUrl: normalizeAvatarUrl(u.avatar_url) };
}

function roundLabel(totalRounds, round) {
  const fromEnd = totalRounds - round;
  if (fromEnd === 0) return 'Final';
  if (fromEnd === 1) return 'Semifinal';
  if (fromEnd === 2) return 'Quarterfinal';
  return `Round ${round}`;
}

async function hydrateMatchForOverview(db, m) {
  const t1Ids = JSON.parse(m.team1_player_ids || '[]');
  const t2Ids = JSON.parse(m.team2_player_ids || '[]');
  // Empty placeholder — render as TBD slot
  if (!t1Ids.length && !t2Ids.length) return null;
  const name = async (ids) => {
    const names = await Promise.all(ids.map((uid) => playerName(db, uid)));
    return names.filter(Boolean).join(' & ') || 'TBD';
  };
  return {
    team1: {
      name: await name(t1Ids),
      score: m.score_team1 ?? null,
      won: m.winner_team === 1,
    },
    team2: {
      name: await name(t2Ids),
      score: m.score_team2 ?? null,
      won: m.winner_team === 2,
    },
  };
}

// Individual rank: standings sorted by pts (wins*2) desc, win% desc — find this
// user. view '1v1' = singles games only; 'players' = every game (partners-only
// sports). leagueId null = all leagues (legacy unscoped player card).
async function computeRank1v1(db, userId, leagueId = null, view = '1v1') {
  const { rows } = await sql`
    SELECT gp.user_id, COUNT(*) as gp_count, SUM(gp.is_winner) as wins
    FROM game_participants gp
    JOIN games g ON gp.game_id = g.id
      ${view === '1v1' ? sql`AND g.game_type = '1v1'` : sql``}
      ${leagueId ? sql`AND g.league_id = ${leagueId}` : sql``}
    GROUP BY gp.user_id
    ORDER BY ${sqlPoints} DESC, ${sqlRate} DESC
  `.execute(db);
  const idx = rows.findIndex((r) => Number(r.user_id) === Number(userId));
  return idx >= 0 ? idx + 1 : null;
}

// 2v2 rank: best rank across all pairs this user is part of.
async function computeBestRank2v2(db, userId, leagueId = null) {
  const rows = await buildStandings2v2(db, null, leagueId);
  let best = null;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].user_ids && rows[i].user_ids.map(Number).includes(Number(userId))) {
      const rank = i + 1;
      if (best === null || rank < best) best = rank;
    }
  }
  return best;
}

// Individual standings rows for the standings card. typeFilter '1v1' mirrors
// /api/standings/1v1; null = every game in the league (mirrors /players). The
// opponent score is MAX per team so 2v2 team scores aren't double-counted.
async function buildStandings1v1(db, season, leagueId = null, typeFilter = '1v1', low = false) {
  const { rows } = await sql`
    SELECT
      gp.user_id,
      u.display_name,
      u.avatar_url,
      COUNT(*) as gp,
      SUM(gp.is_winner) as wins,
      ${sqlDraws} as draws,
      SUM(gp.score) as total_scored,
      SUM(COALESCE(opp.opp_score, 0)) as total_against
    FROM game_participants gp
    JOIN games g ON gp.game_id = g.id
      ${typeFilter ? sql`AND g.game_type = ${typeFilter}` : sql``}
      ${season ? sql`AND g.season = ${season}` : sql``}
      ${leagueId ? sql`AND g.league_id = ${leagueId}` : sql``}
    JOIN users u ON gp.user_id = u.id
    LEFT JOIN (
      SELECT game_id, team, ${low ? sql`MIN(score)` : sql`MAX(score)`} as opp_score FROM game_participants GROUP BY game_id, team
    ) opp ON opp.game_id = gp.game_id AND opp.team != gp.team
    GROUP BY gp.user_id, u.display_name, u.avatar_url
    ORDER BY ${sqlPoints} DESC, ${sqlRate} DESC
  `.execute(db);

  return await Promise.all(rows.map(async (r) => ({
    display_name: r.display_name,
    avatar_url: normalizeAvatarUrl(r.avatar_url),
    ...record(r),
    pts: points(record(r)),
    plus_minus: (low ? -1 : 1) * ((parseInt(r.total_scored) || 0) - (parseInt(r.total_against) || 0)),
    streak: await streakFor(db, r.user_id, typeFilter, season, leagueId),
  })));
}

// 2v2 standings — pair-based. Mirrors /api/standings/2v2 logic in standings.js
// but inlined to avoid coupling. Returns rows with display_name set to the
// pair label "A & B" so the standings card can render them.
async function buildStandings2v2(db, season, leagueId = null, low = false) {
  const { rows: games } = await sql`
    SELECT id as game_id FROM games WHERE game_type = '2v2'
    ${season ? sql`AND season = ${season}` : sql``}
    ${leagueId ? sql`AND league_id = ${leagueId}` : sql``}
    ORDER BY played_at ASC
  `.execute(db);

  const pairStats = {};
  for (const game of games) {
    const { rows: participants } = await sql`
      SELECT gp.*, u.display_name, u.avatar_url
      FROM game_participants gp
      JOIN users u ON gp.user_id = u.id
      WHERE gp.game_id = ${game.game_id}
      ORDER BY gp.team
    `.execute(db);

    const team1 = participants.filter((p) => p.team === 1);
    const team2 = participants.filter((p) => p.team === 2);
    if (team1.length < 2 || team2.length < 2) continue;

    const processTeam = (team, opponent) => {
      const ids = team.map((p) => p.user_id).sort((a, b) => a - b);
      const key = ids.join('-');
      if (!pairStats[key]) {
        pairStats[key] = {
          key,
          user_ids: ids,
          display_name: team.map((p) => p.display_name).join(' & '),
          // Use the first player's avatar for the pair row in the standings card
          avatar_url: normalizeAvatarUrl(team[0].avatar_url),
          gp: 0,
          wins: 0,
          losses: 0,
          draws: 0,
          total_scored: 0,
          total_against: 0,
        };
      }
      pairStats[key].gp++;
      pairStats[key][{ W: 'wins', D: 'draws', L: 'losses' }[outcome(team[0])]]++;
      pairStats[key].total_scored += team[0].score || 0;
      pairStats[key].total_against += opponent[0].score || 0;
    };

    processTeam(team1, team2);
    processTeam(team2, team1);
  }

  const sorted = Object.values(pairStats).sort(
    (a, b) =>
      points(b) - points(a) ||
      points(b) / b.gp - points(a) / a.gp
  );

  return await Promise.all(sorted.map(async (pair) => ({
    display_name: pair.display_name,
    avatar_url: pair.avatar_url,
    user_ids: pair.user_ids,
    gp: pair.gp,
    wins: pair.wins,
    losses: pair.losses,
    draws: pair.draws,
    pts: points(pair),
    win_pct: winPct(pair),
    plus_minus: (low ? -1 : 1) * (pair.total_scored - pair.total_against),
    streak: await pairStreak(db, pair.user_ids, season, leagueId),
  })));
}

async function streakFor(db, userId, type, season, leagueId = null) {
  const { rows } = await sql`
    SELECT gp.is_winner, gp.is_draw FROM game_participants gp
    JOIN games g ON gp.game_id = g.id
    WHERE gp.user_id = ${userId}
    ${type ? sql`AND g.game_type = ${type}` : sql``}
    ${season ? sql`AND g.season = ${season}` : sql``}
    ${leagueId ? sql`AND g.league_id = ${leagueId}` : sql``}
    ORDER BY g.played_at DESC LIMIT 20
  `.execute(db);
  return currentStreak(rows);
}

async function pairStreak(db, ids, season, leagueId = null) {
  const { rows } = await sql`
    SELECT gp1.is_winner, gp1.is_draw FROM games g
    JOIN game_participants gp1 ON gp1.game_id = g.id AND gp1.user_id = ${ids[0]}
    JOIN game_participants gp2 ON gp2.game_id = g.id AND gp2.user_id = ${ids[1]} AND gp2.team = gp1.team
    WHERE g.game_type = '2v2'
    ${season ? sql`AND g.season = ${season}` : sql``}
    ${leagueId ? sql`AND g.league_id = ${leagueId}` : sql``}
    ORDER BY g.played_at DESC LIMIT 20
  `.execute(db);
  return currentStreak(rows);
}

module.exports = router;
