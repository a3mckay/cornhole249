/**
 * CSV data export routes — all Pro-gated via mountLeaguePro in index.js.
 *
 * GET /api/l/:slug/export/standings  — rank, name, W, L, games, win%, avg +/-
 * GET /api/l/:slug/export/games      — full game log
 * GET /api/l/:slug/export/players    — roster with contact info + stats
 * GET /api/l/:slug/export/stats      — per-player stat summary
 */

const express = require('express');
const router = express.Router();
const { getDb, sql } = require('../db');
const { leagueSport, formatLabel } = require('../lib/sports');
const { gameSides } = require('../lib/gameSides');
const { playerStatTotals, attachGameStats } = require('../lib/storedGames');
const { specialsInGame, pluralName } = require('../lib/gameDefs');

// ── CSV helpers ──────────────────────────────────────────────────────────────

function escapeCSVField(val) {
  const str = val == null ? '' : String(val);
  if (str.includes(',') || str.includes('\n') || str.includes('"')) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

function toCSV(rows, columns) {
  const header = columns.map((c) => escapeCSVField(c.label)).join(',');
  const lines = rows.map((row) =>
    columns.map((c) => escapeCSVField(row[c.key])).join(',')
  );
  return [header, ...lines].join('\r\n');
}

function sendCSV(res, filename, csv) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(csv);
}

/** How this league's tables read: which way is good, and whether draws happen. */
function tableOptions(req) {
  const cfg = leagueSport(req.league);
  return { low: cfg.result === 'low', drawColumn: cfg.scoring?.ties ? [{ key: 'draws', label: 'D' }] : [] };
}

/**
 * Extra columns for a stored game: one per special result and per stat.
 * Returns { columns, valuesFor(user_id) }; empty for the built-in sports.
 */
async function statColumns(req) {
  const cfg = leagueSport(req.league);
  if (!cfg.custom) return { columns: [], valuesFor: () => ({}) };
  const totals = await playerStatTotals(getDb(), req.leagueId);
  const columns = [
    ...cfg.allSpecials.flatMap((s) => [
      { key: s.key, label: `${pluralName(s.name)} given` }, { key: `${s.key}:against`, label: `${pluralName(s.name)} taken` },
    ]),
    ...cfg.stats.map((s) => ({ key: s.key, label: pluralName(s.name) })),
  ];
  return {
    columns,
    valuesFor: (userId) => Object.fromEntries(columns.map((c) => [c.key, totals.get(userId)?.[c.key] || 0])),
  };
}

// ── GET /standings ───────────────────────────────────────────────────────────

router.get('/standings', async (req, res) => {
  try {
    const db = getDb();
    const { low, drawColumn } = tableOptions(req);
    const { rows } = await sql`
      SELECT
        u.id                                                        AS user_id,
        u.display_name                                              AS name,
        COUNT(*) FILTER (WHERE gp.is_winner = 1)                        AS wins,
        COUNT(*) FILTER (WHERE gp.is_winner = 0 AND gp.is_draw = 0) AS losses,
        SUM(gp.is_draw)                                             AS draws,
        COUNT(*)                                                     AS games,
        ROUND(100.0 * (COUNT(*) FILTER (WHERE gp.is_winner = 1) + SUM(gp.is_draw) / 2.0)
              / NULLIF(COUNT(*), 0), 1)                             AS win_pct,
        ROUND(AVG(${low ? sql`opp.opp_score - gp.score` : sql`gp.score - opp.opp_score`}), 1)                    AS avg_diff
      FROM game_participants gp
      JOIN games g  ON gp.game_id = g.id AND g.league_id = ${req.leagueId}
      JOIN users u  ON gp.user_id  = u.id
      JOIN (
        SELECT game_id, team, ${low ? sql`MIN(score)` : sql`MAX(score)`} AS opp_score
        FROM game_participants GROUP BY game_id, team
      ) opp ON opp.game_id = gp.game_id AND opp.team != gp.team
      GROUP BY u.id, u.display_name
      ORDER BY wins DESC, losses ASC
    `.execute(db);

    const extra = await statColumns(req);
    const data = rows.map((r, i) => ({
      ...extra.valuesFor(r.user_id),
      rank:     i + 1,
      name:     r.name,
      wins:     parseInt(r.wins),
      losses:   parseInt(r.losses),
      draws:    parseInt(r.draws) || 0,
      games:    parseInt(r.games),
      win_pct:  r.win_pct != null ? `${r.win_pct}%` : '0%',
      avg_diff: r.avg_diff != null ? parseFloat(r.avg_diff).toFixed(1) : '0.0',
    }));

    sendCSV(res, 'standings.csv', toCSV(data, [
      { key: 'rank',     label: 'Rank' },
      { key: 'name',     label: 'Name' },
      { key: 'wins',     label: 'W' },
      { key: 'losses',   label: 'L' },
      ...drawColumn,
      { key: 'games',    label: 'GP' },
      { key: 'win_pct',  label: 'Win%' },
      { key: 'avg_diff', label: 'Avg +/-' },
      ...extra.columns,
    ]));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET /games ───────────────────────────────────────────────────────────────

router.get('/games', async (req, res) => {
  try {
    const db = getDb();

    const [{ rows: games }, { rows: participants }] = await Promise.all([
      sql`
        SELECT g.*, v.name AS venue_name
        FROM games g
        LEFT JOIN venues v ON g.venue_id = v.id
        WHERE g.league_id = ${req.leagueId}
        ORDER BY g.played_at DESC
      `.execute(db),
      sql`
        SELECT gp.id, gp.game_id, gp.user_id, gp.team, gp.score, gp.placement, gp.is_winner, gp.is_draw, u.display_name
        FROM game_participants gp
        JOIN users u ON gp.user_id = u.id
        JOIN games g  ON gp.game_id = g.id AND g.league_id = ${req.leagueId}
        ORDER BY gp.game_id, gp.team, gp.id
      `.execute(db),
    ]);

    const cfg = leagueSport(req.league);
    const byGame = new Map(games.map((g) => [g.id, g]));
    for (const g of games) g.participants = [];
    for (const p of participants) byGame.get(p.game_id)?.participants.push(p);
    if (cfg.custom) await attachGameStats(db, games);

    const data = games.map((g) => {
      // In a free-for-all, side 2 is everyone else, best finish first.
      const { sides: [one, two], winner } = gameSides(g, g.participants, cfg);
      if (g.game_type === 'ffa') {
        for (const side of [one, two]) {
          side.name = side.players.map((p) => p.display_name).join(' / ');
          side.score = cfg.scoreModel === 'result' ? null : side.players.map((p) => p.score).join(' / ');
        }
      }
      // Who played, when the team columns already hold the teams' names.
      const lineups = [one, two].filter((x) => x.team_name && x.players.length)
        .map((x) => `${x.team_name}: ${x.players.map((p) => p.display_name).join(', ')}`);
      return {
        date:    new Date(g.played_at).toLocaleDateString('en-CA'),
        format:  cfg.custom || g.game_type === 'cutthroat' ? formatLabel(cfg, g.game_type) : g.game_type,
        team1:   one.name,
        score1:  one.score ?? '',
        score2:  two.score ?? '',
        team2:   two.name,
        venue:   g.venue_name || '',
        winner:  winner === 1 ? one.name : winner === 2 ? two.name : winner === 0 ? 'Draw' : '',
        notes:   cfg.custom
          ? [
            ...lineups,
            ...specialsInGame(cfg, g.participants).map((s) => `${s.special.name}: ${s.players.map((p) => p.display_name).join(', ')}`),
            ...cfg.stats.flatMap((stat) => g.participants
              .filter((p) => p.stats?.[stat.key])
              .map((p) => `${stat.name}: ${p.display_name}${stat.kind === 'tick' ? '' : ` ${p.stats[stat.key]}`}`)),
            ...[one, two].flatMap((side, i) => cfg.stats
              .filter((stat) => g.team_stats?.[i + 1][stat.key])
              .map((stat) => `${stat.name}: ${side.name}${stat.kind === 'tick' ? '' : ` ${g.team_stats[i + 1][stat.key]}`}`)),
          ].join('; ')
          : '',
      };
    });

    sendCSV(res, 'games.csv', toCSV(data, [
      { key: 'date',   label: 'Date' },
      { key: 'format', label: 'Format' },
      { key: 'team1',  label: 'Team 1' },
      { key: 'score1', label: 'Score 1' },
      { key: 'score2', label: 'Score 2' },
      { key: 'team2',  label: 'Team 2' },
      { key: 'venue',  label: 'Venue' },
      { key: 'winner', label: 'Winner' },
      ...(cfg.custom ? [{ key: 'notes', label: 'Notes' }] : []),
    ]));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET /players ─────────────────────────────────────────────────────────────

router.get('/players', async (req, res) => {
  try {
    const db = getDb();
    const { drawColumn } = tableOptions(req);
    const { rows } = await sql`
      SELECT
        u.display_name                                              AS name,
        u.email,
        lm.role,
        lm.joined_at,
        COUNT(*) FILTER (WHERE gp.is_winner = 1)                        AS wins,
        COUNT(*) FILTER (WHERE gp.is_winner = 0 AND gp.is_draw = 0) AS losses,
        SUM(gp.is_draw)                                         AS draws
      FROM league_memberships lm
      JOIN users u ON lm.user_id = u.id
      LEFT JOIN game_participants gp ON gp.user_id = u.id
        AND gp.game_id IN (SELECT id FROM games WHERE league_id = ${req.leagueId})
      WHERE lm.league_id = ${req.leagueId}
      GROUP BY u.id, u.display_name, u.email, lm.role, lm.joined_at
      ORDER BY lm.joined_at ASC
    `.execute(db);

    const data = rows.map((r) => {
      const w = parseInt(r.wins) || 0;
      const l = parseInt(r.losses) || 0;
      const d = parseInt(r.draws) || 0;
      const played = w + l + d;
      return {
        name:     r.name,
        email:    r.email || '',
        role:     r.role,
        joined:   new Date(r.joined_at).toLocaleDateString('en-CA'),
        wins:     w,
        losses:   l,
        draws:    d,
        win_pct:  played > 0 ? `${Math.round((100 * (w + d / 2)) / played)}%` : 'N/A',
      };
    });

    sendCSV(res, 'players.csv', toCSV(data, [
      { key: 'name',    label: 'Name' },
      { key: 'email',   label: 'Email' },
      { key: 'role',    label: 'Role' },
      { key: 'joined',  label: 'Joined' },
      { key: 'wins',    label: 'W' },
      { key: 'losses',  label: 'L' },
      ...drawColumn,
      { key: 'win_pct', label: 'Win%' },
    ]));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET /stats ───────────────────────────────────────────────────────────────

router.get('/stats', async (req, res) => {
  try {
    const db = getDb();
    const { low, drawColumn } = tableOptions(req);
    const { rows } = await sql`
      SELECT
        u.id                                                        AS user_id,
        u.display_name                                              AS name,
        COUNT(*) FILTER (WHERE gp.is_winner = 1)                        AS wins,
        COUNT(*) FILTER (WHERE gp.is_winner = 0 AND gp.is_draw = 0) AS losses,
        SUM(gp.is_draw)                                             AS draws,
        COUNT(*)                                                     AS games,
        ROUND(100.0 * (COUNT(*) FILTER (WHERE gp.is_winner = 1) + SUM(gp.is_draw) / 2.0)
              / NULLIF(COUNT(*), 0), 1)                             AS win_pct,
        ROUND(AVG(${low ? sql`opp.opp_score - gp.score` : sql`gp.score - opp.opp_score`}), 1)                    AS avg_diff
      FROM game_participants gp
      JOIN games g  ON gp.game_id = g.id AND g.league_id = ${req.leagueId}
      JOIN users u  ON gp.user_id  = u.id
      JOIN (
        SELECT game_id, team, ${low ? sql`MIN(score)` : sql`MAX(score)`} AS opp_score
        FROM game_participants GROUP BY game_id, team
      ) opp ON opp.game_id = gp.game_id AND opp.team != gp.team
      GROUP BY u.id, u.display_name
      ORDER BY u.display_name ASC
    `.execute(db);

    const extra = await statColumns(req);
    const data = rows.map((r) => ({
      ...extra.valuesFor(r.user_id),
      name:     r.name,
      wins:     parseInt(r.wins),
      losses:   parseInt(r.losses),
      draws:    parseInt(r.draws) || 0,
      games:    parseInt(r.games),
      win_pct:  r.win_pct != null ? `${r.win_pct}%` : '0%',
      avg_diff: r.avg_diff != null ? parseFloat(r.avg_diff).toFixed(1) : '0.0',
    }));

    sendCSV(res, 'stats.csv', toCSV(data, [
      { key: 'name',     label: 'Name' },
      { key: 'wins',     label: 'W' },
      { key: 'losses',   label: 'L' },
      ...drawColumn,
      { key: 'games',    label: 'GP' },
      { key: 'win_pct',  label: 'Win%' },
      { key: 'avg_diff', label: 'Avg +/-' },
      ...extra.columns,
    ]));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
