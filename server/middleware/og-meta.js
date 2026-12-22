// Server-side OG meta tag injection. Crawlers (iMessage, Discord, Twitter,
// Slack, etc.) fetch the HTML page and read <meta property="og:image"> from
// <head>. They don't run JavaScript — so without this middleware they'd see
// the same generic site-wide meta on every URL and every share preview would
// look identical.
//
// This middleware:
//   1. Reads index.html once at startup, caches the contents.
//   2. On matching routes (/games/:id, /players/:id, etc.), loads minimal
//      data, builds a <title> + og:image + og:description, and inlines them
//      into <head> before sending the modified HTML.
//   3. On all other routes, sends index.html unmodified.

const fs = require('fs');
const path = require('path');
const { getDb, sql } = require('../db');
const { getSport, formatLabel, sportForGame, DEFAULT_SPORT } = require('../lib/sports');
const { attachTeamNames } = require('../lib/storedGames');
const { gameSides, joinNames } = require('../lib/gameSides');
const { record, recordText } = require('../lib/record');

let indexHtmlCache = null;

function loadIndexHtml(clientDist) {
  if (indexHtmlCache) return indexHtmlCache;
  indexHtmlCache = fs.readFileSync(path.join(clientDist, 'index.html'), 'utf8');
  return indexHtmlCache;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function originFor(req) {
  if (process.env.PUBLIC_ORIGIN) return process.env.PUBLIC_ORIGIN;
  const proto = req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http');
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}`;
}

// Build the <meta> tag block. og:image must be absolute for most crawlers.
function metaTags({ title, description, imagePath, url }) {
  const t = escapeHtml(title);
  const d = escapeHtml(description);
  const img = escapeHtml(imagePath);
  const u = escapeHtml(url);
  return `
    <title>${t}</title>
    <meta name="description" content="${d}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Games249" />
    <meta property="og:title" content="${t}" />
    <meta property="og:description" content="${d}" />
    <meta property="og:image" content="${img}" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:url" content="${u}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${t}" />
    <meta name="twitter:description" content="${d}" />
    <meta name="twitter:image" content="${img}" />
  `;
}

// Inject our meta block into <head> by replacing the static <title>. The
// existing index.html has exactly one <title> tag with the default text, so
// we swap it out — that preserves the surrounding fonts/styles links.
function injectMeta(html, tagBlock) {
  return html.replace(
    /<title>[^<]*<\/title>/,
    tagBlock.trim()
  );
}

// ── route resolvers ─────────────────────────────────────────────────────────
// Each resolver inspects the URL, loads minimal data, returns { title,
// description, imagePath } if matched, or null if it's a route we don't have
// custom meta for.
//
// League-aware: /l/:slug/<page> previews use that league's name (and the
// cornhole249 flagship serves the same pages at bare paths). Brand = Games249.

const BRAND = 'Games249';

async function loadLeague(db, slug) {
  const row = await db.selectFrom('leagues').select(['id', 'name', 'slug', 'sport'])
    .where('slug', '=', slug).executeTakeFirst();
  return row || null;
}

async function resolveMeta(url, db) {
  // Split an optional /l/:slug prefix off the page path.
  let slug = 'cornhole249';
  let page = url;
  const lm = url.match(/^\/l\/([^/]+)(\/.*)?$/);
  if (lm) {
    slug = decodeURIComponent(lm[1]);
    page = lm[2] || '/';
  }
  const league = await loadLeague(db, slug);
  if (lm && !league) return null; // unknown league → leave generic meta
  const leagueName = league?.name || 'Cornhole249';
  const sportKey = league?.sport || DEFAULT_SPORT;
  const leagueQs = `league=${encodeURIComponent(slug)}`;

  // /games/:id
  let m = page.match(/^\/games\/(\d+)\/?$/);
  if (m) {
    const id = parseInt(m[1]);
    const { rows: gameRows } = await sql`
      SELECT g.*, v.name as venue_name
      FROM games g LEFT JOIN venues v ON g.venue_id = v.id WHERE g.id = ${id}
    `.execute(db);
    const game = gameRows[0];
    if (!game) return null;
    // The game's own league names the preview (ids are global).
    const { rows: gl } = await sql`SELECT name, sport FROM leagues WHERE id = ${game.league_id}`.execute(db);
    const gName = gl[0]?.name || leagueName;
    const gSport = gl[0]?.sport || sportKey;

    const { rows: participants } = await sql`
      SELECT gp.team, gp.score, gp.is_winner, gp.is_draw, gp.placement, u.display_name
      FROM game_participants gp JOIN users u ON gp.user_id = u.id
      WHERE gp.game_id = ${id} ORDER BY gp.team, gp.id
    `.execute(db);
    const cfg = sportForGame(gSport, game);
    await attachTeamNames(db, [game]);
    const { sides, winner } = gameSides(game, participants, cfg);
    if (!sides[0].name || !sides[1].name) return null;
    const t2 = sides[1].players;
    // Free-for-all: everyone's score, best finish first.
    if (game.game_type === 'ffa') t2.sort((a, b) => a.placement - b.placement);
    const [top, rest] = winner === 2 ? [sides[1], sides[0]] : sides;
    const restNames = game.game_type === 'ffa' ? joinNames(t2.map((p) => p.display_name)) : rest.name;
    const restScore = game.game_type === 'ffa' ? t2.map((p) => p.score).join('-') : rest.score;
    const score = top.score == null ? '' : ` ${top.score}-${restScore}`;
    const shared = game.game_type === 'ffa' && winner === 0;
    return {
      title: shared
        ? `${joinNames(participants.filter((p) => p.is_draw).map((p) => p.display_name))} shared first — ${gName}`
        : `${top.name} ${winner === 0 ? 'drew with' : 'beat'} ${restNames}${score} — ${gName}`,
      description: `${getSport(gSport).displayName} · ${formatLabel(gSport, game.game_type)} game${game.venue_name ? ` at ${game.venue_name}` : ''} · ${gName}`,
      imagePath: `/og/game/${id}.png`,
    };
  }

  // /players/:id
  m = page.match(/^\/players\/(\d+)\/?$/);
  if (m) {
    const id = parseInt(m[1]);
    const user = await db
      .selectFrom('users')
      .select(['display_name', 'nickname'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!user) return null;
    const { rows: statsRows } = await sql`
      SELECT COUNT(*) as gp, SUM(gp.is_winner) as wins, SUM(gp.is_draw) as draws
      FROM game_participants gp JOIN games g ON g.id = gp.game_id
      WHERE gp.user_id = ${id} AND g.league_id = ${league?.id ?? 1}
    `.execute(db);
    const stats = statsRows[0] || {};
    const name = user.nickname ? `${user.display_name} "${user.nickname}"` : user.display_name;
    return {
      title: `${name} — ${leagueName}`,
      description: `${recordText(record(stats))} in ${leagueName} · ${BRAND} player profile`,
      imagePath: `/og/player/${id}.png?${leagueQs}`,
    };
  }

  // /standings
  m = page.match(/^\/standings\/?$/);
  if (m) {
    return {
      title: `Standings — ${leagueName}`,
      description: `Live ${getSport(sportKey).displayName.toLowerCase()} standings, win streaks, and head-to-head records`,
      imagePath: `/og/standings.png?${leagueQs}`,
    };
  }

  // /tournaments — list page or with hash for specific tournament
  // (the tournaments page uses query params, not path params, so just match
  // the bare /tournaments path)
  m = page.match(/^\/tournaments\/?$/);
  if (m) {
    return {
      title: `Tournaments — ${leagueName}`,
      description: `Bracket-based tournaments in ${leagueName}`,
      imagePath: `/og/fallback.png`,
    };
  }

  // /teams/:p1/:p2 — 2v2 pair profile
  m = page.match(/^\/teams\/(\d+)\/(\d+)\/?$/);
  if (m) {
    const p1 = parseInt(m[1]);
    const p2 = parseInt(m[2]);
    const [u1, u2] = await Promise.all([
      db.selectFrom('users').select(['display_name']).where('id', '=', p1).executeTakeFirst(),
      db.selectFrom('users').select(['display_name']).where('id', '=', p2).executeTakeFirst(),
    ]);
    if (!u1 || !u2) return null;
    return {
      title: `${u1.display_name} & ${u2.display_name} — ${leagueName}`,
      description: `${formatLabel(sportKey, '2v2')} team profile · ${leagueName}`,
      imagePath: `/og/fallback.png`,
    };
  }

  // /join/:code — invite landing page (global path; the code names the league)
  m = !lm && page.match(/^\/join\/([A-Z0-9]+)\/?$/i);
  if (m) {
    const code = m[1].toUpperCase();
    const joinCode = await db
      .selectFrom('join_codes')
      .select(['created_by', 'league_id'])
      .where('code', '=', code)
      .executeTakeFirst();
    let inviterName = 'Someone';
    if (joinCode?.created_by) {
      const inviter = await db
        .selectFrom('users')
        .select(['display_name'])
        .where('id', '=', joinCode.created_by)
        .executeTakeFirst();
      if (inviter) inviterName = inviter.display_name;
    }
    let target = { name: 'Cornhole249', slug: 'cornhole249' };
    if (joinCode?.league_id) {
      const jl = await db.selectFrom('leagues').select(['name', 'slug'])
        .where('id', '=', joinCode.league_id).executeTakeFirst();
      if (jl) target = jl;
    }
    return {
      title: `${inviterName} invited you to ${target.name}`,
      description: 'Join the crew. Log games, track standings, talk trash.',
      imagePath: `/og/standings.png?league=${encodeURIComponent(target.slug)}`,
    };
  }

  return null;
}

// ── middleware factory ──────────────────────────────────────────────────────
function ogMetaMiddleware(clientDist) {
  return async function (req, res, next) {
    // Only intercept GETs that look like HTML page loads.
    if (req.method !== 'GET') return next();
    // Skip explicit asset requests — /assets/, files with extensions, /og/, /api/.
    if (req.path.startsWith('/api/') || req.path.startsWith('/og/') || req.path.startsWith('/auth/')) {
      return next();
    }
    if (/\.[a-z0-9]+$/i.test(req.path)) return next();

    let meta;
    try {
      meta = await resolveMeta(req.path, getDb());
    } catch (e) {
      console.warn('[OG-Meta] resolver error:', e.message);
      return next();
    }
    if (!meta) return next();

    let html;
    try {
      html = loadIndexHtml(clientDist);
    } catch (e) {
      console.warn('[OG-Meta] index.html read failed:', e.message);
      return next();
    }

    const origin = originFor(req);
    const tagBlock = metaTags({
      title: meta.title,
      description: meta.description,
      imagePath: origin + meta.imagePath,
      url: origin + req.originalUrl,
    });

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    return res.send(injectMeta(html, tagBlock));
  };
}

// resolveMeta is exported for tests.
module.exports = { ogMetaMiddleware, resolveMeta };
