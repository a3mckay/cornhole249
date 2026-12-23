const express = require('express');
const router = express.Router();
const { getDb, sql } = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { evaluateAchievements } = require('../lib/achievements');
const { replayOfficialGames, deleteGames } = require('../lib/sportRatings');
const { DEFAULT_SPORT, getSport, allowedGameTypes, leagueSport: resolveLeagueSport, sportForGame, storedDefinition } = require('../lib/sports');
const { scoreGame, scoringSettings } = require('../lib/gameDefs');
const { writeGameStats, attachGameStats, attachTeamNames, gameRounds } = require('../lib/storedGames');
const { canConfirm } = require('../lib/gameApproval');
const { rostersFor } = require('../lib/leagueTeams');
const { gameFitsMatch, parseIds } = require('../lib/matches');
const { validateEuchreResult, toCount } = require('../lib/euchre');
const { recomputeMatch } = require('../lib/matchSync');
const { fetchWeatherForGame } = require('./weather');
const { participantsByGame, latestCommentByGame } = require('../lib/gameHydration');

// played_at is stored as UTC ISO / TIMESTAMPTZ. The league plays in Hamilton, ON,
// so we convert to America/Toronto local time to determine the calendar date.
const LEAGUE_TZ = 'America/Toronto';
function utcToLocalDate(isoStr) {
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-CA', { timeZone: LEAGUE_TZ });
}

// ── Stored games (Cribbage and anything made with the game creator) ──────────

// Number('') and Number(null) are 0, so an empty box must not count as a score.
const num = (v) => (v === '' || v == null ? undefined : Number(v));

/** What a side (or a player) did: a score, a place, or a score per round. */
const cleanResult = (r) => ({
  score: num(r?.score),
  place: num(r?.place),
  rounds: Array.isArray(r?.rounds) ? r.rounds.map(num) : undefined,
});

/** The request's players as scoreGame() wants them. Free-for-all sends `players`. */
function storedPlayers({ game_type, players, team1, team2 }) {
  const clean = (p, team) => ({ user_id: Number(p?.user_id), team, ...cleanResult(p), stats: p?.stats || {} });
  if (game_type === 'ffa') return Array.isArray(players) ? players.map((p) => clean(p)) : [];
  if (!Array.isArray(team1) || !Array.isArray(team2)) return [];
  return [...team1.map((p) => clean(p, 1)), ...team2.map((p) => clean(p, 2))];
}

/**
 * The request's `sides`, for two-sided games: each side's result, its named team
 * if it has one, and team-owned stats. `teams` (when editing) are the teams the
 * game was logged with, which can't change.
 */
function storedSides({ game_type, sides }, teams) {
  if (game_type === 'ffa') return undefined;
  if (!Array.isArray(sides)) return teams && [{ team_id: teams[0] }, { team_id: teams[1] }];
  return [0, 1].map((i) => ({
    ...cleanResult(sides[i]),
    team_id: teams ? teams[i] : (num(sides[i]?.team_id) ?? null),
    stats: sides[i]?.stats && typeof sides[i].stats === 'object' ? sides[i].stats : undefined,
  }));
}

/** The result columns on `games`: only two-sided stored games have them. */
const resultColumns = (stored) => stored?.result || {};

/**
 * What each player and named team got out of a result, whichever side they were
 * entered on. Two entries agree when these match.
 */
function outcomeOf({ rows, result }) {
  const out = new Map(rows.map((r) => [`u${r.user_id}`, [r.score, r.placement ?? '', r.is_winner, r.is_draw || 0].join('|')]));
  for (const t of [1, 2]) {
    const id = result?.[`team${t}_id`];
    if (id) out.set(`t${id}`, [result[`team${t}_score`], result.winner_team === t ? 1 : 0, result.winner_team === 0 ? 1 : 0].join('|'));
  }
  return out;
}

/** Turn an entry round so its side 1 is my side 1. */
const flipEntry = (e) => ({
  rows: e.rows.map((r) => ({ ...r, team: 3 - r.team })),
  stats: e.stats.map((r) => ({ ...r, team: 3 - r.team })),
  rounds: (e.rounds || []).map((r) => ({ ...r, team: 3 - r.team })),
  result: e.result,
});

/** Keep both submitters' ticks: one of them remembering the 29 is enough. */
function mergeStats(mine, theirs, cfg) {
  const own = new Set(cfg.stats.map((s) => s.key));
  const out = mine.map((s) => ({ ...s }));
  for (const t of theirs) {
    if (!own.has(t.stat_key)) continue;
    const same = out.find((s) => s.stat_key === t.stat_key && s.user_id === t.user_id && s.team === t.team);
    if (same) same.value = Math.max(same.value, t.value);
    else out.push({ ...t });
  }
  return out;
}

/** The person asking, as canConfirm() wants them. */
const viewerOf = (req) => ({
  id: req.session.userId, isMember: !!req.leagueRole, isAdmin: ['owner', 'admin'].includes(req.leagueRole),
});

/** Why this person can't approve or dispute a waiting game, or null if they can. */
async function confirmRefusal(db, req, game, verb) {
  const { rows: participants } = await sql`SELECT * FROM game_participants WHERE game_id = ${game.id}`.execute(db);
  const rosters = participants.length ? null : (await rostersFor(db, [game])).get(game.id);
  if (canConfirm({ gameType: game.game_type, participants, rosters, submitterId: game.submitted_by_user_id, viewer: viewerOf(req) })) return null;
  if (participants.length && !participants.some((p) => p.user_id === req.session.userId)) return 'You are not a participant in this game';
  if (game.game_type === 'ffa') return `Another player needs to ${verb} this game`;
  return participants.length
    ? `Only a player from the opposing team can ${verb} this game`
    : `Someone from the other team needs to ${verb} this game`;
}

// GET /api/games
router.get('/', async (req, res) => {
  try {
    const db = getDb();
    const { type, season, venue_id, user_id, date, page = 1, limit = 20 } = req.query;

    // Build an array of WHERE fragments using sql template tags
    const conditions = [sql`g.league_id = ${req.leagueId}`];
    if (type)     conditions.push(sql`g.game_type = ${type}`);
    if (season)   conditions.push(sql`g.season = ${parseInt(season)}`);
    if (venue_id) conditions.push(sql`g.venue_id = ${parseInt(venue_id)}`);
    if (user_id)  conditions.push(sql`g.id IN (SELECT game_id FROM game_participants WHERE user_id = ${parseInt(user_id)})`);

    let dateFilter = null;
    if (date) {
      dateFilter = date;
      const [y, m, d] = date.split('-').map(Number);
      const startUtc = new Date(Date.UTC(y, m - 1, d - 1, 12)).toISOString();
      const endUtc   = new Date(Date.UTC(y, m - 1, d + 1, 12)).toISOString();
      conditions.push(sql`g.played_at >= ${startUtc} AND g.played_at < ${endUtc}`);
    }

    const where = sql.join(conditions, sql` AND `);

    let games, total;
    if (dateFilter) {
      const { rows } = await sql`
        SELECT g.*, v.name as venue_name
        FROM games g LEFT JOIN venues v ON g.venue_id = v.id
        WHERE ${where}
        ORDER BY g.played_at DESC
      `.execute(db);
      const filtered = rows.filter((r) => utcToLocalDate(r.played_at) === dateFilter);
      total = filtered.length;
      const offset = (parseInt(page) - 1) * parseInt(limit);
      games = filtered.slice(offset, offset + parseInt(limit));
    } else {
      const { rows: countRows } = await sql`SELECT COUNT(*) as c FROM games g WHERE ${where}`.execute(db);
      total = parseInt(countRows[0].c);
      const offset = (parseInt(page) - 1) * parseInt(limit);
      const { rows } = await sql`
        SELECT g.*, v.name as venue_name
        FROM games g LEFT JOIN venues v ON g.venue_id = v.id
        WHERE ${where}
        ORDER BY g.played_at DESC
        LIMIT ${parseInt(limit)} OFFSET ${offset}
      `.execute(db);
      games = rows;
    }

    // Attach participants and latest comment — one batched query each (not
    // per game), so a busy pool night doesn't fan out into dozens of queries.
    const gameIds = games.map((g) => g.id);
    const [partsByGame, commentByGame] = await Promise.all([
      participantsByGame(db, gameIds),
      latestCommentByGame(db, gameIds),
    ]);
    for (const game of games) {
      game.participants = partsByGame.get(game.id) || [];

      if (game.weather_json) {
        try { game.weather = JSON.parse(game.weather_json); } catch (e) { game.weather = null; }
      }

      game.latest_comment = commentByGame.get(game.id) || null;
    }
    await attachGameStats(db, games);

    res.json({ games, total, page: parseInt(page), limit: parseInt(limit) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/games/dates — distinct YYYY-MM-DD dates in league local time
router.get('/dates', async (req, res) => {
  try {
    const db = getDb();
    const { rows } = await sql`SELECT played_at FROM games WHERE league_id = ${req.leagueId}`.execute(db);
    const dates = new Set();
    for (const row of rows) {
      const local = utcToLocalDate(row.played_at);
      if (local) dates.add(local);
    }
    res.json([...dates].sort());
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/games/pending — pending games awaiting approval by the current user's opposing team
router.get('/pending', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const userId = req.session.userId;

    const { rows: games } = await sql`
      SELECT g.*, v.name as venue_name
      FROM games g LEFT JOIN venues v ON g.venue_id = v.id
      WHERE g.league_id = ${req.leagueId}
        AND g.status IN ('pending_approval', 'disputed')
      ORDER BY g.played_at DESC
    `.execute(db);

    const partsByGame = await participantsByGame(db, games.map((g) => g.id));
    for (const game of games) game.participants = partsByGame.get(game.id) || [];
    await attachGameStats(db, games);
    const rosters = await rostersFor(db, games.filter((g) => !g.participants.length));

    for (const game of games) {
      game.can_approve = game.status === 'pending_approval' && canConfirm({
        gameType: game.game_type, participants: game.participants, rosters: rosters.get(game.id),
        submitterId: game.submitted_by_user_id, viewer: viewerOf(req),
      });
      game.submitted_by_me = game.submitted_by_user_id === userId;
    }

    res.json(games);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/games/submissions — pending both_submit submissions for current user's league
router.get('/submissions', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const { rows: subs } = await sql`
      SELECT pgs.*, u.display_name as submitter_name
      FROM pending_game_submissions pgs
      JOIN users u ON u.id = pgs.submitter_user_id
      WHERE pgs.league_id = ${req.leagueId}
      ORDER BY pgs.created_at DESC
    `.execute(db);

    for (const sub of subs) {
      const t1Ids = JSON.parse(sub.team1_player_ids || '[]');
      const t2Ids = JSON.parse(sub.team2_player_ids || '[]');
      const allIds = [...t1Ids, ...t2Ids];
      if (allIds.length) {
        const players = await db.selectFrom('users').select(['id', 'display_name', 'nickname', 'avatar_url']).where('id', 'in', allIds).execute();
        const byId = Object.fromEntries(players.map((p) => [p.id, p]));
        sub.team1_players = t1Ids.map((id) => byId[id]).filter(Boolean);
        sub.team2_players = t2Ids.map((id) => byId[id]).filter(Boolean);
      } else {
        sub.team1_players = [];
        sub.team2_players = [];
      }
      sub.submitted_by_me = sub.submitter_user_id === req.session.userId;
      // A free-for-all has a score per player, which team1/team2 can't show.
      if (sub.game_type === 'ffa') {
        try {
          sub.results = JSON.parse(sub.extras_json).rows.map((r) => ({
            ...[...sub.team1_players, ...sub.team2_players].find((p) => p.id === r.user_id),
            score: r.score, placement: r.placement,
          }));
        } catch (_) { sub.results = []; }
      }
      if (sub.game_type === 'team') {
        try { Object.assign(sub, { ...JSON.parse(sub.extras_json).result }); } catch (_) { /* no named teams */ }
      }
    }
    await attachTeamNames(db, subs);

    res.json(subs);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/games/:id
router.get('/:id', async (req, res) => {
  try {
    const db = getDb();
    const { rows: gameRows } = await sql`
      SELECT g.*, v.name as venue_name, v.lat as venue_lat, v.lng as venue_lng
      FROM games g LEFT JOIN venues v ON g.venue_id = v.id
      WHERE g.id = ${parseInt(req.params.id)}
    `.execute(db);

    const game = gameRows[0];
    if (!game) return res.status(404).json({ error: 'Game not found' });

    const { rows: parts } = await sql`
      SELECT gp.*, u.display_name, u.nickname, u.avatar_url
      FROM game_participants gp JOIN users u ON gp.user_id = u.id
      WHERE gp.game_id = ${game.id}
      ORDER BY gp.team, gp.id
    `.execute(db);
    game.participants = parts;
    await attachGameStats(db, [game]);
    game.rounds = await gameRounds(db, game.id);
    // Stored games: the settings this one was played under (game length can
    // change later), so the edit form checks scores the way the server will.
    const { rows: leagueRows } = await sql`SELECT sport FROM leagues WHERE id = ${game.league_id}`.execute(db);
    if (storedDefinition(leagueRows[0]?.sport)) game.sport_config = sportForGame(leagueRows[0].sport, game);

    const { rows: comments } = await sql`
      SELECT c.*, u.display_name, u.nickname, u.avatar_url
      FROM comments c JOIN users u ON c.user_id = u.id
      WHERE c.game_id = ${game.id}
      ORDER BY c.created_at ASC
    `.execute(db);
    game.comments = comments;

    if (game.weather_json) {
      try { game.weather = JSON.parse(game.weather_json); } catch (e) { game.weather = null; }
    }

    // Per-league display number: this game's chronological position within its
    // own league (played_at, id as tiebreak). Cornhole and pool leagues each
    // number from 1, so the shown "Game #N" is per-sport. game.id stays the
    // global PK used for routing, sharing and OG images.
    const { rows: numRows } = await sql`
      SELECT COUNT(*) AS n FROM games
      WHERE league_id = ${game.league_id}
        AND (played_at < ${game.played_at}
             OR (played_at = ${game.played_at} AND id <= ${game.id}))
    `.execute(db);
    game.league_game_number = parseInt(numRows[0].n);

    res.json(game);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/games
router.post('/', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const { game_type, played_at, season, venue_id } = req.body;
    let { team1, team2 } = req.body;
    const {
      // Pool variant fields (ignored for cornhole leagues).
      game_variant = null,
      eight_ball_end_condition = null,
      balls_remaining = null,
      // Optional match/series this game belongs to (ROADMAP WS-G).
      match_id = null,
    } = req.body;

    // Resolve the league's sport up-front. Pool leagues unlock the 'cutthroat'
    // game_type and variant fields; cornhole leagues keep the original
    // 1v1/2v2-only behavior with no variant data.
    const { rows: sportRows } = await sql`SELECT sport, sport_settings_json FROM leagues WHERE id = ${req.leagueId}`.execute(db);
    const leagueSport = sportRows[0]?.sport || DEFAULT_SPORT;
    const sportCfg = resolveLeagueSport(sportRows[0]);
    if (sportCfg.unknown || sportCfg.status === 'blocked' || sportCfg.status === 'held') {
      return res.status(403).json({ error: "New games can't be logged for this game type right now" });
    }
    const isPool = leagueSport === 'pool';
    const isEuchre = leagueSport === 'euchre';
    // Indoor sports (pool, …) skip weather entirely. Treat an undefined flag as
    // outdoor so existing/unknown sports keep fetching weather (cornhole = true).
    const isOutdoor = getSport(leagueSport).outdoor !== false;

    // Allowed game types come from the sport registry (pool adds 'cutthroat';
    // a partners-only sport lists just '2v2').
    const allowedTypes = allowedGameTypes(sportCfg);
    if (!game_type || !allowedTypes.includes(game_type)) {
      return res.status(400).json({ error: 'Invalid game_type' });
    }

    // Stored games: the definition decides what a valid result is, who won, the
    // places and any special results. From here on team1/team2 are its rows.
    let stored = null;
    if (sportCfg.custom) {
      stored = scoreGame(sportCfg, { game_type, players: storedPlayers(req.body), sides: storedSides(req.body) });
      if (stored.error) return res.status(400).json({ error: stored.error });
      const teamIds = [stored.result?.team1_id, stored.result?.team2_id].filter(Boolean);
      if (teamIds.length) {
        const known = await db.selectFrom('league_teams').select('id')
          .where('league_id', '=', req.leagueId).where('id', 'in', teamIds).where('archived_at', 'is', null).execute();
        if (known.length !== teamIds.length) return res.status(400).json({ error: "That team isn't in this league" });
      }
      team1 = stored.rows.filter((r) => r.team === 1);
      team2 = stored.rows.filter((r) => r.team === 2);
    }
    const sportVariants = getSport(leagueSport).variants; // null = single-variant sport
    if (sportVariants && game_variant && !sportVariants.includes(game_variant)) {
      return res.status(400).json({ error: 'Invalid game_variant' });
    }
    if (!team1 || !team2 || !Array.isArray(team1) || !Array.isArray(team2)) {
      return res.status(400).json({ error: 'team1 and team2 required as arrays' });
    }

    // Team sizes must match the format (cutthroat's 1-vs-2 shape is checked below).
    const TEAM_SIZE = { '1v1': 1, '2v2': 2 };
    if (TEAM_SIZE[game_type] && (team1.length !== TEAM_SIZE[game_type] || team2.length !== TEAM_SIZE[game_type])) {
      return res.status(400).json({ error: `${game_type} needs exactly ${TEAM_SIZE[game_type]} player${TEAM_SIZE[game_type] === 1 ? '' : 's'} per team` });
    }

    const t1Ids = team1.map((p) => p.user_id);
    const t2Ids = team2.map((p) => p.user_id);
    if (t1Ids.filter((id) => t2Ids.includes(id)).length > 0) {
      return res.status(400).json({ error: 'A player cannot be on both teams' });
    }
    if (new Set([...t1Ids, ...t2Ids]).size !== t1Ids.length + t2Ids.length) {
      return res.status(400).json({ error: 'A player cannot appear twice in one game' });
    }

    // Match attachment (WS-G): the game must belong to an open match in this
    // league whose two sides are exactly these two teams (in either orientation).
    let matchId = null;
    if (match_id != null) {
      const match = await db.selectFrom('matches').selectAll()
        .where('id', '=', parseInt(match_id)).where('league_id', '=', req.leagueId).executeTakeFirst();
      if (!match) return res.status(400).json({ error: 'Match not found' });
      if (match.status !== 'open') return res.status(400).json({ error: 'This match is already complete' });
      if (!gameFitsMatch(t1Ids, t2Ids, parseIds(match.side1_player_ids), parseIds(match.side2_player_ids))) {
        return res.status(400).json({ error: "Game players don't match this match's sides" });
      }
      matchId = match.id;
    }

    // Reject frozen participants — their access to this league is limited
    const allParticipantIds = [...t1Ids, ...t2Ids];
    const frozenMembers = !allParticipantIds.length ? [] : await db
      .selectFrom('league_memberships as lm')
      .innerJoin('users as u', 'u.id', 'lm.user_id')
      .select(['u.display_name'])
      .where('lm.league_id', '=', req.leagueId)
      .where('lm.user_id', 'in', allParticipantIds)
      .where('lm.frozen_at', 'is not', null)
      .execute();
    if (frozenMembers.length > 0) {
      const names = frozenMembers.map((m) => m.display_name).join(', ');
      return res.status(403).json({ error: `${names} cannot participate — their access to this league is limited.` });
    }

    // Cutthroat (pool): 1 winner (team1) + 2 losers (team2), no numeric scores.
    const isCutthroat = game_type === 'cutthroat';
    let t1Score = 0;
    let t2Score = 0;

    if (isCutthroat) {
      if (team1.length !== 1 || team2.length !== 2) {
        return res.status(400).json({ error: 'Cutthroat requires exactly 1 winner (team1) and 2 losers (team2)' });
      }
    } else if (stored) {
      t1Score = stored.result ? stored.result.team1_score : team1[0].score;
      t2Score = stored.result ? stored.result.team2_score : team2[0].score; // free-for-all: the runner-up
    } else {
      t1Score = team1[0]?.score ?? 0;
      t2Score = team2[0]?.score ?? 0;

      if (team1.some((p) => (p.score || 0) < 0) || team2.some((p) => (p.score || 0) < 0)) {
        return res.status(400).json({ error: 'Scores must be non-negative' });
      }
      if (team1.some((p) => (p.score || 0) > 99) || team2.some((p) => (p.score || 0) > 99)) {
        return res.status(400).json({ error: 'Score seems too high' });
      }
      if (t1Score === t2Score) {
        return res.status(400).json({ error: 'Games cannot end in a tie' });
      }
    }

    // Euchre: winner 10–13, loser 0–9, and optional per-team loner / euchre
    // counts that must fit inside each team's points (lib/euchre.js). Counts
    // are team-owned: sent on each partner's entry, stored on both rows.
    let euchreCounts = null;
    if (isEuchre) {
      euchreCounts = {
        t1: { loners: toCount(team1[0]?.loners), euchres: toCount(team1[0]?.euchres) },
        t2: { loners: toCount(team2[0]?.loners), euchres: toCount(team2[0]?.euchres) },
      };
      const err = validateEuchreResult({
        t1Score, t2Score,
        t1Loners: team1[0]?.loners, t1Euchres: team1[0]?.euchres,
        t2Loners: team2[0]?.loners, t2Euchres: team2[0]?.euchres,
      });
      if (err) return res.status(400).json({ error: err });
    }
    // Per-team extra columns for the participant rows (empty for other sports,
    // so their inserts are unchanged). Euchre stores the TEAM score on both
    // partners' rows, whatever each entry carried.
    const euchreRow = (team) => (isEuchre
      ? { loners: euchreCounts[team].loners, euchres: euchreCounts[team].euchres, score: team === 't1' ? t1Score : t2Score }
      : {});

    // team1 always holds the winner for cutthroat; otherwise higher score wins.
    const isTeam1Winner = isCutthroat ? true : (t1Score > t2Score);

    // Pool 8-ball extras. Only meaningful for pool eight_ball games; null else.
    const validatedBallsRemaining =
      balls_remaining !== null && balls_remaining !== undefined && !isNaN(parseInt(balls_remaining))
        ? Math.min(7, Math.max(0, parseInt(balls_remaining)))
        : null;
    const endCondition =
      isPool && game_variant === 'eight_ball' && ['sunk', 'scratch'].includes(eight_ball_end_condition)
        ? eight_ball_end_condition
        : null;
    // Persisted variant + per-loser balls_remaining helpers.
    const persistVariant = sportVariants ? (game_variant || null) : null;
    const loserBalls = (isPool && game_variant === 'eight_ball') ? validatedBallsRemaining : null;

    // Cutthroat finish placement: winner = 1, the two losers are 2 (runner-up)
    // and 3 (last). The client sends each loser's `placement`; fall back to
    // team2 array order (first loser = 2nd) when it's missing or malformed.
    // Non-cutthroat participants always get NULL.
    const placementByUser = new Map();
    if (isCutthroat) {
      placementByUser.set(t1Ids[0], 1);
      const p0 = parseInt(team2[0]?.placement, 10);
      const p1 = parseInt(team2[1]?.placement, 10);
      const explicitValid = [p0, p1].every((n) => n === 2 || n === 3) && p0 !== p1;
      placementByUser.set(t2Ids[0], explicitValid ? p0 : 2);
      placementByUser.set(t2Ids[1], explicitValid ? p1 : 3);
    }
    const placementFor = (userId) => placementByUser.get(userId) ?? null;

    // Which definition and settings a stored game was played under.
    const storedColumns = stored
      ? { sport_version: sportCfg.version, sport_settings_json: JSON.stringify(scoringSettings(storedDefinition(leagueSport), sportCfg.settings)) }
      : {};
    const insertParticipants = async (gameId) => {
      if (stored) {
        if (stored.rows.length) await db.insertInto('game_participants').values(stored.rows.map((r) => ({ game_id: gameId, ...r }))).execute();
        await writeGameStats(db, gameId, stored.stats, stored.rounds);
        return;
      }
      for (const p of team1) {
        await db.insertInto('game_participants').values({ game_id: gameId, user_id: p.user_id, team: 1, score: isCutthroat ? 1 : (p.score || 0), is_winner: isTeam1Winner ? 1 : 0, balls_remaining: isTeam1Winner ? null : loserBalls, placement: placementFor(p.user_id), ...euchreRow('t1') }).execute();
      }
      for (const p of team2) {
        await db.insertInto('game_participants').values({ game_id: gameId, user_id: p.user_id, team: 2, score: isCutthroat ? 0 : (p.score || 0), is_winner: isTeam1Winner ? 0 : 1, balls_remaining: isTeam1Winner ? loserBalls : null, placement: placementFor(p.user_id), ...euchreRow('t2') }).execute();
      }
    };

    // ── Fetch league settings (rules + policies) ─────────────────────────────
    const { rows: leagueRows } = await sql`
      SELECT rules, custom_rules_json, score_submit_policy, score_submit_allowed_ids, score_verify_mode
      FROM leagues WHERE id = ${req.leagueId}
    `.execute(db);
    const league = leagueRows[0] || {};

    // ── Submit policy check ──────────────────────────────────────────────────
    const submitPolicy = league.score_submit_policy || 'all_members';
    const isLeagueAdmin = ['owner', 'admin'].includes(req.leagueRole);
    if (submitPolicy === 'admins_only' && !isLeagueAdmin) {
      return res.status(403).json({ error: 'Only league admins can submit scores in this league' });
    }
    if (submitPolicy === 'select_players' && !isLeagueAdmin) {
      let allowedIds = [];
      try { allowedIds = JSON.parse(league.score_submit_allowed_ids || '[]'); } catch (_) {}
      if (!allowedIds.includes(req.session.userId)) {
        return res.status(403).json({ error: 'You are not authorised to submit scores in this league' });
      }
    }

    // ── Custom rules validation ──────────────────────────────────────────────
    const leagueRules = league.rules;
    const customRules = league.custom_rules_json;
    // Custom point rules only exist for sports with the scoringRules capability.
    if (!isCutthroat && getSport(leagueSport).scoringRules && leagueRules === 'custom' && customRules) {
      const target = customRules.target_score;
      const winBy  = customRules.win_by ?? 1;
      const winner = Math.max(t1Score, t2Score);
      const loser  = Math.min(t1Score, t2Score);
      if (target && winner < target) {
        return res.status(400).json({ error: `Winning score must be at least ${target} (custom rules)` });
      }
      if (winBy > 1 && (winner - loser) < winBy) {
        return res.status(400).json({ error: `Win by ${winBy} required (custom rules)` });
      }
    }

    const gameDate = played_at ? new Date(played_at) : new Date();
    const gameSeason = season || gameDate.getFullYear();
    const verifyMode = league.score_verify_mode || 'immediate';

    // ── both_submit mode: store submission and try to match ──────────────────
    if (verifyMode === 'both_submit') {
      const submitterTeam = t1Ids.includes(req.session.userId) ? 1 : 2;

      const newSub = await db
        .insertInto('pending_game_submissions')
        .values({
          league_id: req.leagueId,
          submitter_user_id: req.session.userId,
          submitter_team: submitterTeam,
          game_type,
          played_at: gameDate.toISOString(),
          season: gameSeason,
          venue_id: venue_id || null,
          team1_player_ids: JSON.stringify(t1Ids),
          team2_player_ids: JSON.stringify(t2Ids),
          team1_score: t1Score,
          team2_score: t2Score,
          ...(isEuchre ? { extras_json: JSON.stringify({ team1: euchreCounts.t1, team2: euchreCounts.t2 }) } : {}),
          ...(stored ? { extras_json: JSON.stringify({ rows: stored.rows, stats: stored.stats, rounds: stored.rounds, result: stored.result }) } : {}),
        })
        .returningAll()
        .executeTakeFirstOrThrow();

      // Look for a matching submission from the opposing team (within 48h)
      const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
      const { rows: existing } = await sql`
        SELECT * FROM pending_game_submissions
        WHERE league_id = ${req.leagueId}
          AND id != ${newSub.id}
          AND created_at > ${cutoff}
      `.execute(db);

      const normalizeIds = (arr) => [...arr].sort((a, b) => a - b).join(',');
      const newT1 = normalizeIds(t1Ids);
      const newT2 = normalizeIds(t2Ids);

      // Only the other side can confirm a game: never the person who entered it,
      // nor their partner. `mySide` maps each player to their side in THIS entry.
      // With every player for themselves, anybody else will do.
      const fromOtherSide = (sub, mySide) => {
        if (sub.submitter_user_id === req.session.userId) return false;
        if (game_type === 'cutthroat' || game_type === 'ffa') return true;
        const me = mySide.get(req.session.userId);
        const them = mySide.get(sub.submitter_user_id);
        return !(me && them && me === them);
      };
      // An entry that agrees wins over one that doesn't: the same players often
      // log several games in one night.
      const best = (candidates) => candidates.find((c) => c.agrees) || candidates[0] || null;

      // Stored games compare what every player (or named team) got, so sides, or
      // who won a free-for-all, can be entered in any order.
      const storedMatch = async () => {
        const everyone = normalizeIds([...t1Ids, ...t2Ids]);
        const mine = outcomeOf(stored);
        const mySide = new Map(stored.rows.map((r) => [r.user_id, r.team]));
        const named = (r) => [r?.team1_id ?? 0, r?.team2_id ?? 0];
        const myTeams = named(stored.result);
        if (!mySide.size) {
          // Only team names: rosters say who speaks for which side.
          const { 1: one, 2: two } = (await rostersFor(db, [{ id: 0, ...stored.result }])).get(0);
          one.filter((id) => !two.includes(id)).forEach((id) => mySide.set(id, 1));
          two.filter((id) => !one.includes(id)).forEach((id) => mySide.set(id, 2));
        }
        // Partners must be the same people, whichever side they're on.
        const sideKey = (rows, t) => normalizeIds(rows.filter((r) => r.team === t).map((r) => r.user_id));
        const candidates = [];
        for (const sub of existing) {
          if (sub.game_type !== game_type || !fromOtherSide(sub, mySide)) continue;
          let theirs;
          try { theirs = JSON.parse(sub.extras_json); } catch (_) { continue; }
          if (!theirs?.rows) continue;
          const theirTeams = named(theirs.result);
          // One captain may list the players while the other only names the teams.
          const bothListed = theirs.rows.length > 0 && stored.rows.length > 0;
          if (bothListed && normalizeIds(theirs.rows.map((r) => r.user_id)) !== everyone) continue;
          if (normalizeIds(theirTeams) !== normalizeIds(myTeams)) continue;
          if (!bothListed && !myTeams[0]) continue;
          if (game_type !== 'ffa') {
            const lined = (flip) => [1, 2].every((t) => {
              const side = flip ? 3 - t : t;
              return theirTeams[side - 1] === myTeams[t - 1]
                && (!bothListed || sideKey(theirs.rows, side) === sideKey(stored.rows, t));
            });
            const straight = lined(false);
            const turned = !straight && lined(true);
            if (!straight && !turned) continue;
            if (turned) theirs = flipEntry(theirs);
          } else {
            // Players who shared first can be listed in either order, and only
            // the first is on team 1. Use the teams from this entry.
            const mineOnly = (r) => ({ ...r, team: mySide.get(r.user_id) });
            theirs = { ...theirs, rows: theirs.rows.map(mineOnly), stats: theirs.stats.map(mineOnly), rounds: (theirs.rounds || []).map(mineOnly) };
          }
          const agrees = [...outcomeOf(theirs)].every(([who, got]) => !mine.has(who) || mine.get(who) === got);
          candidates.push({ sub, theirs, agrees });
        }
        return best(candidates);
      };

      const builtInMatch = () => {
        const mySide = new Map([...t1Ids.map((id) => [id, 1]), ...t2Ids.map((id) => [id, 2])]);
        const candidates = [];
        for (const sub of existing) {
          if (!fromOtherSide(sub, mySide)) continue;
          const subT1 = normalizeIds(JSON.parse(sub.team1_player_ids || '[]'));
          const subT2 = normalizeIds(JSON.parse(sub.team2_player_ids || '[]'));
          const flipped = subT1 === newT2 && subT2 === newT1;
          if (!flipped && !(subT1 === newT1 && subT2 === newT2)) continue;
          const agrees = flipped
            ? (t1Score === sub.team2_score && t2Score === sub.team1_score)
            : (t1Score === sub.team1_score && t2Score === sub.team2_score);
          candidates.push({ sub, flipped, agrees });
        }
        return best(candidates);
      };

      const match = stored ? await storedMatch() : builtInMatch();
      if (!match) {
        return res.status(202).json({ pending: true, submission_id: newSub.id, message: 'Submission recorded. Waiting for the other team to submit.' });
      }

      // Check if scores agree
      const { sub, flipped, agrees: scoresMatch } = match;

      const gameStatus = scoresMatch ? 'official' : 'disputed';
      if (stored && scoresMatch) {
        const { theirs } = match;
        // Keep whichever entry says more: the players, the rounds, the stats.
        if (!stored.rows.length && theirs.rows.length) {
          const extra = stored.stats.filter((s) => sportCfg.stats.some((x) => x.key === s.stat_key));
          stored.rows = theirs.rows;
          stored.stats = mergeStats(theirs.stats, extra, sportCfg);
        } else {
          stored.stats = mergeStats(stored.stats, theirs.stats, sportCfg);
        }
        if (!stored.rounds.length) stored.rounds = theirs.rounds || [];
      }

      // Euchre: if this (second) submission left the loner/euchre counts empty
      // but the first team entered them, keep the first team's counts (in this
      // submission's team orientation) rather than dropping them.
      if (isEuchre && scoresMatch && sub.extras_json) {
        const mine = euchreCounts.t1.loners + euchreCounts.t1.euchres + euchreCounts.t2.loners + euchreCounts.t2.euchres;
        if (mine === 0) {
          try {
            const prev = typeof sub.extras_json === 'string' ? JSON.parse(sub.extras_json) : sub.extras_json;
            const a = flipped ? prev.team2 : prev.team1;
            const b = flipped ? prev.team1 : prev.team2;
            if (a && b) {
              euchreCounts = {
                t1: { loners: toCount(a.loners) || 0, euchres: toCount(a.euchres) || 0 },
                t2: { loners: toCount(b.loners) || 0, euchres: toCount(b.euchres) || 0 },
              };
            }
          } catch (_) { /* malformed → keep this submission's (empty) counts */ }
        }
      }

      const newGame = await db
        .insertInto('games')
        .values({
          game_type,
          game_variant: persistVariant,
          eight_ball_end_condition: endCondition,
          played_at: gameDate.toISOString(),
          season: gameSeason,
          venue_id: venue_id || null,
          submitted_by_user_id: req.session.userId,
          league_id: req.leagueId,
          status: gameStatus,
          match_id: matchId,
          ...storedColumns,
        ...resultColumns(stored),
        })
        .returning(['id'])
        .executeTakeFirstOrThrow();

      const gameId = newGame.id;
      await insertParticipants(gameId);

      // Remove both matched submissions
      await db.deleteFrom('pending_game_submissions').where('id', 'in', [newSub.id, sub.id]).execute();

      if (gameStatus === 'official') {
        await replayOfficialGames(db);
        evaluateAchievements(gameId).catch((e) => console.warn('[Achievements]', e.message));
      }
      if (matchId) await recomputeMatch(db, matchId);

      if (venue_id && isOutdoor) {
        const venue = await db.selectFrom('venues').select(['lat', 'lng']).where('id', '=', venue_id).executeTakeFirst();
        if (venue?.lat && venue?.lng) {
          fetchWeatherForGame(venue.lat, venue.lng, gameDate.toISOString()).then(async (weather) => {
            if (weather) await db.updateTable('games').set({ weather_json: JSON.stringify(weather) }).where('id', '=', gameId).execute();
          }).catch(() => {});
        }
      }

      const { rows: gameRows } = await sql`SELECT * FROM games WHERE id = ${gameId}`.execute(db);
      return res.status(201).json({ ...gameRows[0], scores_matched: scoresMatch });
    }

    // ── opponent_approve or immediate ────────────────────────────────────────
    const gameStatus = verifyMode === 'opponent_approve' ? 'pending_approval' : 'official';

    const newGame = await db
      .insertInto('games')
      .values({
        game_type,
        game_variant: persistVariant,
        eight_ball_end_condition: endCondition,
        played_at: gameDate.toISOString(),
        season: gameSeason,
        venue_id: venue_id || null,
        submitted_by_user_id: req.session.userId,
        league_id: req.leagueId,
        status: gameStatus,
        match_id: matchId,
        ...storedColumns,
        ...resultColumns(stored),
      })
      .returning(['id'])
      .executeTakeFirstOrThrow();

    const gameId = newGame.id;

    await insertParticipants(gameId);

    if (gameStatus === 'official') {
      await replayOfficialGames(db);
      evaluateAchievements(gameId).catch((e) => console.warn('[Achievements]', e.message));
    }
    // Update the parent match's running score / completion (WS-G).
    if (matchId) await recomputeMatch(db, matchId);

    if (venue_id && isOutdoor) {
      const venue = await db.selectFrom('venues').select(['lat', 'lng']).where('id', '=', venue_id).executeTakeFirst();
      if (venue?.lat && venue?.lng) {
        fetchWeatherForGame(venue.lat, venue.lng, gameDate.toISOString()).then(async (weather) => {
          if (weather) await db.updateTable('games').set({ weather_json: JSON.stringify(weather) }).where('id', '=', gameId).execute();
        }).catch(() => {});
      }
    }

    const { rows: gameRows } = await sql`SELECT * FROM games WHERE id = ${gameId}`.execute(db);
    res.status(201).json(gameRows[0]);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/games/:id/approve — approve a pending_approval game (opposing team player)
router.post('/:id/approve', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const gameId = parseInt(req.params.id);
    const userId = req.session.userId;

    const game = await db.selectFrom('games').selectAll().where('id', '=', gameId).where('league_id', '=', req.leagueId).executeTakeFirst();
    if (!game) return res.status(404).json({ error: 'Game not found' });
    if (game.status !== 'pending_approval') return res.status(409).json({ error: 'Game is not pending approval' });

    const refusal = await confirmRefusal(db, req, game, 'approve');
    if (refusal) return res.status(403).json({ error: refusal });

    await db.updateTable('games').set({ status: 'official' }).where('id', '=', gameId).execute();
    await replayOfficialGames(db);
    evaluateAchievements(gameId).catch((e) => console.warn('[Achievements]', e.message));

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/games/:id/dispute — dispute a pending_approval game (opposing team player)
router.post('/:id/dispute', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const gameId = parseInt(req.params.id);
    const userId = req.session.userId;

    const game = await db.selectFrom('games').selectAll().where('id', '=', gameId).where('league_id', '=', req.leagueId).executeTakeFirst();
    if (!game) return res.status(404).json({ error: 'Game not found' });
    if (game.status !== 'pending_approval') return res.status(409).json({ error: 'Game is not pending approval' });

    const refusal = await confirmRefusal(db, req, game, 'dispute');
    if (refusal) return res.status(403).json({ error: refusal });

    await db.updateTable('games').set({ status: 'disputed' }).where('id', '=', gameId).execute();

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// DELETE /api/games/submissions/:id — retract a pending submission (submitter only)
router.delete('/submissions/:id', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const sub = await db.selectFrom('pending_game_submissions').selectAll().where('id', '=', parseInt(req.params.id)).executeTakeFirst();
    if (!sub) return res.status(404).json({ error: 'Submission not found' });
    if (sub.submitter_user_id !== req.session.userId) return res.status(403).json({ error: 'You can only retract your own submissions' });
    await db.deleteFrom('pending_game_submissions').where('id', '=', sub.id).execute();
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// PATCH /api/games/:id (admin only)
router.patch('/:id', requireAdmin, async (req, res) => {
  try {
    const db = getDb();
    const gameId = parseInt(req.params.id);

    const game = await db.selectFrom('games').selectAll().where('id', '=', gameId).executeTakeFirst();
    if (!game) return res.status(404).json({ error: 'Game not found' });

    const {
      played_at, venue_id, game_type, t1_score, t2_score, balls_remaining, eight_ball_end_condition,
      // Euchre per-team counts (optional; omitted = unchanged).
      team1_loners, team1_euchres, team2_loners, team2_euchres,
    } = req.body;
    const updates = {};

    // The game's league sport decides which score rules apply to an edit.
    const { rows: editSportRows } = await sql`SELECT sport FROM leagues WHERE id = ${game.league_id}`.execute(db);
    const editSport = editSportRows[0]?.sport || DEFAULT_SPORT;
    const isEuchre = editSport === 'euchre';

    // Stored games: re-score the whole result, under the settings the game was
    // played with, BEFORE writing anything. Players can't change, only results.
    let storedEdit = null;
    if (storedDefinition(editSport)) {
      const { players, sides } = req.body;
      if (t1_score !== undefined || t2_score !== undefined || players !== undefined || sides !== undefined) {
        const { rows: cur } = await sql`SELECT user_id, team FROM game_participants WHERE game_id = ${gameId}`.execute(db);
        const byName = !cur.length;
        const sent = Array.isArray(players) ? new Map(players.map((p) => [Number(p?.user_id), p])) : (byName ? new Map() : null);
        if (byName && !Array.isArray(sides)) return res.status(400).json({ error: 'Send a result for both teams' });
        if (!sent || sent.size !== cur.length || cur.some((c) => !sent.has(c.user_id))) {
          return res.status(400).json({ error: 'Send a score for every player in this game' });
        }
        // The league may have switched this format off since; the game still stands.
        const cfg = { ...sportForGame(editSport, game), gameTypes: [game.game_type] };
        const teamPlayers = (team) => cur.filter((c) => c.team === team).map((c) => sent.get(c.user_id));
        storedEdit = scoreGame(cfg, {
          game_type: game.game_type,
          players: storedPlayers({ game_type: game.game_type, players, team1: teamPlayers(1), team2: teamPlayers(2) }),
          sides: storedSides({ game_type: game.game_type, sides }, [game.team1_id, game.team2_id]),
        });
        if (storedEdit.error) return res.status(400).json({ error: storedEdit.error });
      }
    }

    // Euchre: validate the edited result (new values merged over the stored
    // ones) BEFORE writing anything, so a bad edit changes nothing.
    const countsSent = [team1_loners, team1_euchres, team2_loners, team2_euchres].some((v) => v !== undefined);
    let euchreEdit = null;
    if (isEuchre && ((t1_score !== undefined && t2_score !== undefined) || countsSent)) {
      const { rows: cur } = await sql`
        SELECT team, MAX(score) AS score, MAX(loners) AS loners, MAX(euchres) AS euchres
        FROM game_participants WHERE game_id = ${gameId} GROUP BY team
      `.execute(db);
      const t1 = cur.find((r) => Number(r.team) === 1) || {};
      const t2 = cur.find((r) => Number(r.team) === 2) || {};
      const pick = (sent, stored) => (sent !== undefined ? sent : stored);
      const merged = {
        t1Score: t1_score !== undefined && t2_score !== undefined ? parseInt(t1_score) : Number(t1.score),
        t2Score: t1_score !== undefined && t2_score !== undefined ? parseInt(t2_score) : Number(t2.score),
        t1Loners: pick(team1_loners, t1.loners), t1Euchres: pick(team1_euchres, t1.euchres),
        t2Loners: pick(team2_loners, t2.loners), t2Euchres: pick(team2_euchres, t2.euchres),
      };
      const err = validateEuchreResult(merged);
      if (err) return res.status(400).json({ error: err });
      euchreEdit = {
        t1: { loners: toCount(merged.t1Loners), euchres: toCount(merged.t1Euchres) },
        t2: { loners: toCount(merged.t2Loners), euchres: toCount(merged.t2Euchres) },
      };
    }

    if (played_at !== undefined) updates.played_at = played_at;
    if (venue_id !== undefined) updates.venue_id = venue_id || null;
    // The format is fixed by who played (team sizes) — changing it here would
    // leave e.g. a "1v1" with four participants. The edit form never sends it.
    if (game_type !== undefined && game_type !== game.game_type) {
      return res.status(400).json({ error: "A game's format can't be changed — delete it and log it again" });
    }
    // 8-ball foul loss (loser sank the 8 early / scratched on it). Display-only.
    if (eight_ball_end_condition !== undefined && game.game_variant === 'eight_ball') {
      if (![null, '', 'sunk', 'scratch'].includes(eight_ball_end_condition)) {
        return res.status(400).json({ error: "eight_ball_end_condition must be 'sunk', 'scratch', or null" });
      }
      updates.eight_ball_end_condition = eight_ball_end_condition || null;
    }

    if (Object.keys(updates).length) {
      await db.updateTable('games').set(updates).where('id', '=', gameId).execute();
    }

    if (storedEdit) {
      await db.transaction().execute(async (trx) => {
        for (const { user_id, ...row } of storedEdit.rows) {
          await trx.updateTable('game_participants').set(row)
            .where('game_id', '=', gameId).where('user_id', '=', user_id).execute();
        }
        await writeGameStats(trx, gameId, storedEdit.stats, storedEdit.rounds);
        if (storedEdit.result) await trx.updateTable('games').set(storedEdit.result).where('id', '=', gameId).execute();
      });
      await replayOfficialGames(db);
      // An edit can change who won, and with it a series score.
      if (game.match_id) await recomputeMatch(db, game.match_id);
    }

    // Update scores if provided
    if (!storedEdit && t1_score !== undefined && t2_score !== undefined) {
      const s1 = parseInt(t1_score);
      const s2 = parseInt(t2_score);
      if (isNaN(s1) || isNaN(s2) || s1 < 0 || s2 < 0) {
        return res.status(400).json({ error: 'Scores must be non-negative integers' });
      }
      // Same ceiling as logging a game. (This used to cap edits at 10 "Hamilton
      // rules", which blocked fixing any ACA 21-point game, Hamilton overtime
      // like 12–11, or a pool/straight-pool score.)
      if (s1 > 99 || s2 > 99) return res.status(400).json({ error: 'Score seems too high' });
      if (s1 === s2) return res.status(400).json({ error: 'Games cannot end in a tie' });

      const t1Won = s1 > s2;

      // If this edit flips the winner, any recorded loser balls_remaining (pool
      // 8-ball) described the OLD loser's table and no longer applies — and the
      // edit form gives no way to re-enter it. Clear it so the UI shows "—" and
      // the Elo margin falls back to flat rather than asserting a wrong count.
      // No-op for cornhole (balls_remaining is always null there).
      const priorT1 = await db.selectFrom('game_participants')
        .select(['is_winner']).where('game_id', '=', gameId).where('team', '=', 1)
        .executeTakeFirst();
      const winnerFlipped = priorT1 != null && (priorT1.is_winner === 1) !== t1Won;
      const ballsPatch = winnerFlipped ? { balls_remaining: null } : {};
      // Same for a foul-on-the-8 note: it described the old loser — unless this
      // edit explicitly set it for the new result.
      if (winnerFlipped && eight_ball_end_condition === undefined && game.eight_ball_end_condition) {
        await db.updateTable('games').set({ eight_ball_end_condition: null }).where('id', '=', gameId).execute();
      }

      await db.updateTable('game_participants')
        .set({ score: s1, is_winner: t1Won ? 1 : 0, ...ballsPatch })
        .where('game_id', '=', gameId)
        .where('team', '=', 1)
        .execute();
      await db.updateTable('game_participants')
        .set({ score: s2, is_winner: t1Won ? 0 : 1, ...ballsPatch })
        .where('game_id', '=', gameId)
        .where('team', '=', 2)
        .execute();

      await replayOfficialGames(db);
    }

    // Euchre counts belong to a TEAM (not "the loser"), so a winner flip
    // leaves them on the right side. Written for both partners' rows.
    if (euchreEdit && countsSent) {
      for (const [team, c] of [[1, euchreEdit.t1], [2, euchreEdit.t2]]) {
        await db.updateTable('game_participants')
          .set({ loners: c.loners, euchres: c.euchres })
          .where('game_id', '=', gameId).where('team', '=', team)
          .execute();
      }
    }

    // Correct the ball margin (pool 8-ball): balls live on the LOSING row(s); the
    // winner stays null. The margin feeds Elo, so recompute after.
    if (balls_remaining !== undefined && game.game_variant === 'eight_ball') {
      const clamped = (balls_remaining === null || balls_remaining === '' || isNaN(parseInt(balls_remaining)))
        ? null
        : Math.min(7, Math.max(0, parseInt(balls_remaining)));
      await db.updateTable('game_participants').set({ balls_remaining: null }).where('game_id', '=', gameId).where('is_winner', '=', 1).execute();
      await db.updateTable('game_participants').set({ balls_remaining: clamped }).where('game_id', '=', gameId).where('is_winner', '=', 0).execute();
      await replayOfficialGames(db);
    }

    const updated = await db.selectFrom('games').selectAll().where('id', '=', gameId).executeTakeFirstOrThrow();

    // Indoor sports skip weather (see create path).
    const editIsOutdoor = getSport(editSport).outdoor !== false;

    const venueChanged = venue_id !== undefined && (venue_id || null) !== (game.venue_id || null);
    const dateChanged = played_at !== undefined && played_at !== game.played_at;
    if ((venueChanged || dateChanged) && editIsOutdoor) {
      if (updated.venue_id) {
        const venue = await db.selectFrom('venues').select(['lat', 'lng']).where('id', '=', updated.venue_id).executeTakeFirst();
        if (venue && venue.lat && venue.lng) {
          await db.updateTable('games').set({ weather_json: null }).where('id', '=', gameId).execute();
          fetchWeatherForGame(venue.lat, venue.lng, updated.played_at)
            .then(async (weather) => {
              if (weather) {
                await db.updateTable('games').set({ weather_json: JSON.stringify(weather) }).where('id', '=', gameId).execute();
              }
            })
            .catch(() => {});
        }
      } else {
        await db.updateTable('games').set({ weather_json: null }).where('id', '=', gameId).execute();
      }
    }

    res.json(updated);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// DELETE /api/games/:id (admin only)
router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    const db = getDb();
    await deleteGames(db, [parseInt(req.params.id)]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
