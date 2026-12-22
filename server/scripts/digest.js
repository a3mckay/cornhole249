#!/usr/bin/env node
/**
 * Weekly digest mailer.
 *
 * Run via Railway Cron service — create a separate "Cron" service in Railway
 * pointing to the same repo, with:
 *   Start command:  node server/scripts/digest.js
 *   Cron schedule:  0 13 * * 1
 *   Timezone env:   TZ=America/Toronto  (makes 13:00 UTC → 08:00 ET)
 *
 * What it does:
 *   1. Finds all active Pro leagues.
 *   2. For each league, loads games played in the past 7 days.
 *   3. Skips the league if no games were logged (quiet week).
 *   4. Computes highlights: active win streak leader, biggest win margin,
 *      player of the week (most wins).
 *   5. Queries current overall standings (top 10 by wins).
 *   6. Sends a digest email to every league member with a verified email
 *      who hasn't unsubscribed.
 *
 * Required env vars (same as the web server):
 *   DATABASE_URL, GMAIL_USER, GMAIL_APP_PASS, APP_URL, JWT_SECRET
 *   DIGEST_ADDRESS — physical mailing address for CAN-SPAM/CASL footer
 *                    e.g. "Hamilton, ON, Canada"
 */

// Force IPv4 DNS resolution — Railway containers lack IPv6 routing and
// Nodemailer's smtp.gmail.com lookup otherwise resolves to an IPv6 address.
require('dns').setDefaultResultOrder('ipv4first');

require('../instrument'); // Sentry init + dotenv
const { getDb, runMigrations, sql } = require('../db');
const { isPro }               = require('../lib/plan');
const { sendDigestEmail }     = require('../lib/email');
const { sideScores }          = require('../lib/sideScore');
const { gameSides }           = require('../lib/gameSides');
const { outcome, record, points } = require('../lib/record');
const { teamStandings }       = require('../lib/leagueTeams');
const Anthropic               = require('@anthropic-ai/sdk');
const { hasFormat, formatLabel, leagueSport } = require('../lib/sports');
const { loadStoredGames, attachTeamNames } = require('../lib/storedGames');

// ── Week-label helper ─────────────────────────────────────────────────────────
// Digest runs Monday 08:00. "This week" = the 7 days just completed (Mon–Sun).
function weekLabel() {
  const now    = new Date();
  const sun    = new Date(now); sun.setDate(now.getDate() - 1);   // yesterday = Sunday
  const mon    = new Date(sun); mon.setDate(sun.getDate() - 6);   // Monday before that
  const fmt    = (d) => d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
  return `${fmt(mon)} – ${fmt(sun)}`;
}

// ── LLM copy generator ────────────────────────────────────────────────────────
// Generates one preheader + intro paragraph per league (not per recipient).
// Falls back gracefully if ANTHROPIC_API_KEY is missing or the call fails.
async function generateLeagueCopy({ leagueName, sportName = 'cornhole', games, highlights, weekLabel }) {
  if (!process.env.ANTHROPIC_API_KEY) return { preheader: null, intro: null };

  const { streakLeader, biggestMargin, topPlayer, topWins } = highlights;
  const bullets = [];
  if (streakLeader && streakLeader.streak >= 2) {
    bullets.push(`${streakLeader.name} is on a ${streakLeader.streak}-game win streak`);
  }
  if (topPlayer && topWins >= 2) {
    const { losses, draws } = topPlayer;
    bullets.push(`${topPlayer.name} went ${topWins}-${losses}${draws ? `-${draws}` : ''} this week`);
  }
  if (biggestMargin && biggestMargin.margin >= 5) {
    const winName = biggestMargin.winnerTeam || biggestMargin.winners.map((p) => p.nickname || p.display_name).join(' & ');
    bullets.push(`${winName} dominated with a ${biggestMargin.winScore}–${biggestMargin.loseScore} win`);
  }
  bullets.push(`${games.length} game${games.length !== 1 ? 's' : ''} played this week`);

  const contextStr = bullets.map((b) => `- ${b}`).join('\n');

  try {
    const client = new Anthropic();
    const msg = await client.messages.create({
      model: 'claude-haiku-4-5',
      max_tokens: 200,
      messages: [{
        role: 'user',
        content: `You are writing copy for a weekly ${sportName} league email digest.

League: ${leagueName}
Week: ${weekLabel}
Highlights:
${contextStr}

Write two things:
1. PREHEADER: A punchy ~90-character inbox preview line. Competitive, fun tone. No emoji. No "Weekly Digest". Use just the nickname portion of any name given (e.g. "The Inevitable", not 'Andrew "The Inevitable"').
2. INTRO: One or two short sentences (max 40 words total). Energetic, trash-talk-friendly. Can use 1-2 emojis. Reference a specific highlight. Use the FULL name format provided (e.g., Andrew "The Inevitable").

Reply in this exact format (nothing else):
PREHEADER: <text>
INTRO: <text>`,
      }],
    });

    const text = msg.content[0]?.text || '';
    const preheaderMatch = text.match(/^PREHEADER:\s*(.+)$/m);
    const introMatch     = text.match(/^INTRO:\s*(.+(?:\n.+)?)$/m);

    return {
      preheader: preheaderMatch ? preheaderMatch[1].trim() : null,
      intro:     introMatch     ? introMatch[1].trim()     : null,
    };
  } catch (err) {
    console.warn('[digest] LLM copy generation failed:', err.message);
    return { preheader: null, intro: null };
  }
}

// ── Streak helper ─────────────────────────────────────────────────────────────
async function getActiveStreak(userId, leagueId, db) {
  const { rows } = await sql`
    SELECT gp.is_winner
    FROM game_participants gp
    JOIN games g ON gp.game_id = g.id
    WHERE gp.user_id = ${userId} AND g.league_id = ${leagueId}
    ORDER BY g.played_at DESC LIMIT 20
  `.execute(db);
  if (!rows.length || !rows[0].is_winner) return 0;
  let count = 0;
  for (const r of rows) {
    if (r.is_winner) count++; else break;
  }
  return count;
}

// ── Player display name helper ────────────────────────────────────────────────
function playerLabel(players) {
  return players.map((p) => p.nickname || p.display_name).join(' & ');
}

// ── Process one league ────────────────────────────────────────────────────────
async function processLeague(league, db, label) {
  const cfg   = leagueSport(league);
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

  // ── 1. This week's game participants ──────────────────────────────────────
  const { rows: parts } = await sql`
    SELECT
      g.id          AS game_id,
      g.played_at,
      g.game_type,
      gp.user_id,
      gp.team,
      gp.score,
      gp.is_winner,
      gp.is_draw,
      gp.placement,
      u.display_name,
      u.nickname
    FROM game_participants gp
    JOIN games g ON gp.game_id = g.id
    JOIN users u ON gp.user_id = u.id
    WHERE g.league_id = ${league.id}
      AND g.played_at >= ${since}
    ORDER BY g.played_at DESC, g.id, gp.team, gp.user_id
  `.execute(db);

  // Games between named teams: their names, and any logged without players.
  const { rows: teamGames } = cfg.team?.named ? await sql`
    SELECT id, played_at, game_type, team1_id, team2_id, team1_score, team2_score, winner_team
    FROM games WHERE league_id = ${league.id} AND played_at >= ${since} AND team1_id IS NOT NULL
  `.execute(db) : { rows: [] };
  await attachTeamNames(db, teamGames);

  if (!parts.length && !teamGames.length) {
    console.log(`[digest] ${league.slug}: quiet week — skipping`);
    return;
  }

  // ── 2. Assemble games from flat participant rows ───────────────────────────
  const gameMap = new Map();
  for (const p of parts) {
    if (!gameMap.has(p.game_id)) {
      gameMap.set(p.game_id, {
        id: p.game_id,
        played_at: p.played_at,
        game_type: p.game_type,
        teams: { 1: [], 2: [] },
      });
    }
    const g = gameMap.get(p.game_id);
    g.teams[p.team].push({
      user_id:      p.user_id,
      display_name: p.display_name,
      nickname:     p.nickname,
      score:        Number(p.score),
      is_winner:    p.is_winner,
      is_draw:      p.is_draw,
      placement:    p.placement,
    });
  }
  for (const { id, ...g } of teamGames) {
    gameMap.set(id, { id, teams: { 1: [], 2: [] }, ...gameMap.get(id), ...g });
  }
  const games = [...gameMap.values()].sort((a, b) => new Date(b.played_at) - new Date(a.played_at));
  // Free-for-all: beaten players in finishing order (the runner-up leads).
  for (const g of games) {
    if (g.game_type === 'ffa') g.teams[2].sort((a, b) => a.placement - b.placement);
    const everyone = [1, 2].flatMap((team) => g.teams[team].map((p) => ({ ...p, team })));
    g.winner = gameSides(g, everyone, cfg).winner; // 1, 2 or 0 for a draw
  }

  // ── 3. Highlights ─────────────────────────────────────────────────────────
  const playerWins  = new Map(); // uid → wins this week
  const playerWeek  = new Map(); // uid → { gp, wins, draws } this week
  const playerNames = new Map(); // uid → { display_name, nickname }
  let biggestMargin = null;

  // Returns "Display Name" or 'Display Name "Nickname"' for use in email copy
  function fullLabel(uid) {
    const p = playerNames.get(uid);
    if (!p) return 'Unknown';
    return p.nickname ? `${p.display_name} “${p.nickname}”` : p.display_name;
  }

  for (const game of games) {
    const t1 = game.teams[1] || [];
    const t2 = game.teams[2] || [];
    if (!t1.length || !t2.length) continue;

    // Track names and weekly wins
    for (const team of [t1, t2]) {
      for (const p of team) {
        playerNames.set(p.user_id, { display_name: p.display_name, nickname: p.nickname });
        if (!playerWins.has(p.user_id)) playerWins.set(p.user_id, 0);
        if (p.is_winner) playerWins.set(p.user_id, playerWins.get(p.user_id) + 1);
        const week = playerWeek.get(p.user_id) || { gp: 0, wins: 0, draws: 0 };
        week.gp++;
        if (outcome(p) === 'W') week.wins++;
        if (outcome(p) === 'D') week.draws++;
        playerWeek.set(p.user_id, week);
      }
    }

    // Biggest margin
    const scores  = sideScores(game, [...t1.map((p) => ({ ...p, team: 1 })), ...t2.map((p) => ({ ...p, team: 2 }))], cfg);
    if (!scores || game.winner === 0) continue; // nothing to compare, or nobody won
    const [score1, score2] = scores;
    const margin  = Math.abs(score1 - score2);
    const lowWins = cfg.result === 'low';
    const firstWon = lowWins ? score1 <= score2 : score1 >= score2;
    const winners = firstWon ? t1 : t2;
    const losers  = firstWon ? t2 : t1;
    // A close finish is never the "biggest win", and close depends on the game.
    if (cfg.custom && margin <= cfg.scoring.close) continue;
    if (!biggestMargin || margin > biggestMargin.margin) {
      biggestMargin = {
        margin,
        winScore: firstWon ? score1 : score2,
        loseScore: firstWon ? score2 : score1,
        winnerTeam: game[`team${firstWon ? 1 : 2}_name`] || null,
        winners,
        losers:  game.game_type === 'ffa' ? t2.filter((p) => p.placement === 2) : losers,
        played_at: game.played_at,
      };
    }
  }

  // Top player this week (most wins)
  let topPlayer = null;
  let topWins   = 0;
  for (const [uid, wins] of playerWins) {
    if (wins > topWins) {
      topWins   = wins;
      topPlayer = { user_id: uid, name: fullLabel(uid), wins, ...record(playerWeek.get(uid)) };
    }
  }

  // Active win streak leader (query last 20 games per player who played this week)
  let streakLeader = null;
  let maxStreak    = 0;
  for (const uid of playerWins.keys()) {
    const streak = await getActiveStreak(uid, league.id, db);
    if (streak > maxStreak) {
      maxStreak    = streak;
      streakLeader = { user_id: uid, name: fullLabel(uid), streak };
    }
  }

  // ── 4. Standings — 1v1 top 5 and 2v2 top 5 ──────────────────────────────
  const tableRow = (r) => {
    const { gp, wins, losses, draws } = record(r);
    return { gp, wins, losses, draws, win_pct: gp > 0 ? Math.round(((wins + draws / 2) / gp) * 100) : 0 };
  };
  // gameType null = every game in the league (partners-only sports have no
  // 1v1 games, so their individual table covers all games).
  async function standingsFor(gameType) {
    const { rows } = await sql`
      SELECT
        gp.user_id,
        u.display_name,
        COUNT(*)                          AS gp,
        SUM(gp.is_winner::int)            AS wins,
        SUM(gp.is_draw)                   AS draws
      FROM game_participants gp
      JOIN games g ON gp.game_id = g.id
      JOIN users u ON gp.user_id = u.id
      WHERE g.league_id = ${league.id}
        ${gameType ? sql`AND g.game_type = ${gameType}` : sql``}
      GROUP BY gp.user_id, u.display_name
      HAVING COUNT(*) >= 1
      ORDER BY SUM(gp.is_winner * 2 + gp.is_draw) DESC, COUNT(*) DESC
      LIMIT 5
    `.execute(db);
    return rows.map((r, i) => ({
      rank:    i + 1,
      name:    r.display_name,
      ...tableRow(r),
    }));
  }

  // Top-5 partnerships (pairs) across the league's 2v2 games.
  async function pairStandings() {
    const { rows } = await sql`
      SELECT gp.game_id, gp.team, gp.user_id, gp.is_winner, gp.is_draw, u.display_name
      FROM game_participants gp
      JOIN games g ON gp.game_id = g.id
      JOIN users u ON gp.user_id = u.id
      WHERE g.league_id = ${league.id} AND g.game_type = '2v2'
      ORDER BY gp.game_id, gp.team, gp.user_id
    `.execute(db);
    const teams = new Map(); // "gameId:team" → rows
    for (const r of rows) {
      const k = `${r.game_id}:${r.team}`;
      if (!teams.has(k)) teams.set(k, []);
      teams.get(k).push(r);
    }
    const pairs = new Map();
    for (const members of teams.values()) {
      if (members.length !== 2) continue;
      const sorted = [...members].sort((a, b) => a.user_id - b.user_id);
      const key = sorted.map((m) => m.user_id).join('-');
      if (!pairs.has(key)) pairs.set(key, { name: sorted.map((m) => m.display_name).join(' & '), wins: 0, losses: 0, draws: 0, gp: 0 });
      const p = pairs.get(key);
      p.gp++;
      p[{ W: 'wins', D: 'draws', L: 'losses' }[outcome(members[0])]]++;
    }
    return [...pairs.values()]
      .sort((a, b) => points(b) - points(a) || b.gp - a.gp)
      .slice(0, 5)
      .map((p, i) => ({ rank: i + 1, ...p, ...tableRow(p) }));
  }

  // Sections follow the sport: 1v1 + 2v2 normally; a partners-only sport
  // (euchre) gets "Players" (each person, any partner) + "Partnerships".
  // A stored game leads with every game, then its first two-sided format. With
  // named teams the team table leads, then everyone's own record.
  const named = !!cfg.team?.named;
  const partnersOnly = !hasFormat(cfg, '1v1');
  const secondType = hasFormat(cfg, '2v2') || !cfg.custom ? '2v2' : '1v1';
  const [standings1v1, standings2v2] = named
    ? await Promise.all([
      teamStandings(db, league.id, { cfg }).then((rows) => rows.slice(0, 5).map((r) => ({ ...r, ...tableRow(r) }))),
      standingsFor(null),
    ])
    : cfg.custom
    ? await Promise.all([standingsFor(null), secondType === '2v2' ? pairStandings() : partnersOnly ? [] : standingsFor('1v1')])
    : partnersOnly
    ? await Promise.all([standingsFor(null), pairStandings()])
    : await Promise.all([standingsFor('1v1'), standingsFor('2v2')]);
  const standingsLabels = named
    ? { first: formatLabel(cfg, 'team'), firstType: 'team', second: formatLabel(cfg, 'players'), secondType: 'players' }
    : partnersOnly || cfg.custom
    ? { first: formatLabel(cfg, 'players'), firstType: 'players', second: formatLabel(cfg, secondType), secondType }
    : { first: formatLabel(league.sport, '1v1'), firstType: null, second: formatLabel(league.sport, '2v2'), secondType: '2v2' };

  // ── 5. LLM-generated copy (once per league) ──────────────────────────────
  const { preheader, intro } = await generateLeagueCopy({
    leagueName: league.name,
    sportName: cfg.displayName.toLowerCase(),
    games,
    highlights: { streakLeader, biggestMargin, topPlayer, topWins },
    weekLabel:  label,
  });

  // ── 6. Eligible recipients ────────────────────────────────────────────────
  const { rows: members } = await sql`
    SELECT u.id, u.email, u.display_name, u.nickname
    FROM league_memberships lm
    JOIN users u ON lm.user_id = u.id
    WHERE lm.league_id = ${league.id}
      AND u.email IS NOT NULL
      AND u.email_verified_at IS NOT NULL
      AND u.digest_unsubscribed_at IS NULL
  `.execute(db);

  if (!members.length) {
    console.log(`[digest] ${league.slug}: no eligible recipients`);
    return;
  }

  console.log(`[digest] ${league.slug}: ${games.length} game(s), sending to ${members.length} recipient(s)`);

  // ── 7. Send ───────────────────────────────────────────────────────────────
  for (const member of members) {
    try {
      await sendDigestEmail({
        to:        member.email,
        name:      member.display_name,
        userId:    member.id,
        league,
        games,
        highlights: { streakLeader, biggestMargin, topPlayer, topWins },
        standings1v1,
        standings2v2,
        standingsLabels,
        preheader,
        intro,
        weekLabel: label,
      });
    } catch (err) {
      console.error(`[digest] Failed to send to ${member.email}:`, err.message);
    }
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  await runMigrations();
  const db    = getDb();
  await loadStoredGames(db);
  const label = weekLabel();

  console.log(`[digest] Running weekly digest — ${label}`);

  // Find all leagues that might be Pro (exclude definitely-free ones with no override)
  const { rows: candidates } = await sql`
    SELECT id, slug, name, sport, sport_settings_json, plan, plan_override,
           stripe_subscription_id, stripe_current_period_end
    FROM leagues
    WHERE plan != 'free' OR plan_override IS NOT NULL
  `.execute(db);

  const proLeagues = candidates.filter(isPro);
  console.log(`[digest] ${proLeagues.length} active Pro league(s)`);

  for (const league of proLeagues) {
    try {
      await processLeague(league, db, label);
    } catch (err) {
      console.error(`[digest] Error processing ${league.slug}:`, err);
    }
  }

  console.log('[digest] Done');
  process.exit(0);
}

main().catch((err) => {
  console.error('[digest] Fatal error:', err);
  process.exit(1);
});
