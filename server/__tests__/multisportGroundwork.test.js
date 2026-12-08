// Multi-sport groundwork (EUCHRE_PLAN.md §3, PR 1).
//
// Proves the shared plumbing a third sport needs, and that cornhole + pool are
// unchanged by it:
//   - registry capabilities (formats, game types, labels)
//   - format + team-size validation on games / series / tournaments, driven by
//     the registry (exercised with a fake partners-only sport)
//   - league-scoped individual standings (/standings/players)
//   - per-sport Elo on the roster and tournament seeding
//   - the real-shutout rule (pool win/loss + cutthroat no longer award it)
//   - per-sport achievement lists
//   - share images / link previews: league name, sport colour, Games249 footer

let rawTestDb;
let kyselyTestDb;
const renderedNodes = [];

jest.mock('../db', () => {
  const Database = require('better-sqlite3');
  const { Kysely, SqliteDialect, sql } = require('kysely');
  const { SCHEMA_SQL } = require('./fixtures');
  rawTestDb = new Database(':memory:');
  rawTestDb.pragma('foreign_keys = ON');
  rawTestDb.exec(SCHEMA_SQL);
  kyselyTestDb = new Kysely({ dialect: new SqliteDialect({ database: rawTestDb }) });
  return { getDb: () => kyselyTestDb, runMigrations: jest.fn(), sql };
});
jest.mock('../seed', () => ({ seedIfEmpty: jest.fn() }));
// Capture share-image element trees instead of rasterising them.
jest.mock('../og/render', () => {
  const actual = jest.requireActual('../og/render');
  return {
    ...actual,
    render: jest.fn(async (node) => { renderedNodes.push(node); return Buffer.from('PNG'); }),
  };
});

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const sports = require('../lib/sports');
const { achievementsForSport } = require('../lib/achievements');
const { resolveMeta } = require('../middleware/og-meta');
const standingsRouter = require('../routes/standings');
const app = require('../index');

const OG_CACHE = path.join(__dirname, '../og/cache');
let ogCacheBefore;

// A partners-only sport that exists only in this test, to prove the plumbing
// is registry-driven before any real partners-only sport ships.
beforeAll(() => {
  sports.SPORTS.testpairs = {
    ...sports.SPORTS.cornhole,
    key: 'testpairs',
    displayName: 'Test Pairs',
    formats: ['2v2'],
    gameTypes: ['2v2'],
    formatLabels: { '2v2': 'Partners', players: 'Players' },
    scoringRules: false,
    outdoor: false,
  };
  ogCacheBefore = new Set(fs.existsSync(OG_CACHE) ? fs.readdirSync(OG_CACHE) : []);
});
afterAll(() => {
  delete sports.SPORTS.testpairs;
  // Remove any share-image cache files these tests wrote.
  if (fs.existsSync(OG_CACHE)) {
    for (const f of fs.readdirSync(OG_CACHE)) {
      if (!ogCacheBefore.has(f)) fs.unlinkSync(path.join(OG_CACHE, f));
    }
  }
});

const LEAGUES = { corn: 1, pool: 2, pairs: 3 };

beforeEach(() => {
  rawTestDb.exec(`
    DELETE FROM achievements; DELETE FROM tournament_matches; DELETE FROM tournaments;
    DELETE FROM game_participants; DELETE FROM games; DELETE FROM matches;
    DELETE FROM user_sport_ratings; DELETE FROM league_memberships; DELETE FROM leagues; DELETE FROM users;
  `);
  rawTestDb.prepare(`INSERT INTO leagues (id, slug, name, sport, plan, is_public) VALUES
    (1, 'cornhole249', 'Cornhole249', 'cornhole', 'pro', 1),
    (2, 'pool249', 'Pool249', 'pool', 'pro', 1),
    (3, 'pairs', 'Pairs League', 'testpairs', 'pro', 1)`).run();
  rawTestDb.prepare(`INSERT INTO users (id, display_name, elo_rating) VALUES
    (1, 'Alice', 1100), (2, 'Bob', 1050), (3, 'Carol', 1000), (4, 'Dave', 950)`).run();
  for (const lid of Object.values(LEAGUES)) {
    rawTestDb.prepare(`INSERT INTO league_memberships (user_id, league_id, role) VALUES (1, ?, 'owner')`).run(lid);
    for (const uid of [2, 3, 4]) {
      rawTestDb.prepare(`INSERT INTO league_memberships (user_id, league_id, role) VALUES (?, ?, 'player')`).run(uid, lid);
    }
  }
  standingsRouter.clearCache();
  renderedNodes.length = 0;
});

async function agentAs(userId) {
  const agent = request.agent(app);
  await agent.post('/auth/login').send({ user_id: userId });
  return agent;
}
const g1v1 = (a, b, sa = 21, sb = 15) => ({ game_type: '1v1', team1: [{ user_id: a, score: sa }], team2: [{ user_id: b, score: sb }] });
const g2v2 = (a, b, c, d, sa = 21, sb = 10) => ({
  game_type: '2v2',
  team1: [{ user_id: a, score: sa }, { user_id: b, score: sa }],
  team2: [{ user_id: c, score: sb }, { user_id: d, score: sb }],
});

// Every string in a satori element tree (for asserting share-image text).
function textOf(node) {
  if (node == null || node === false) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.props && node.props.children);
}
// Every style colour value in the tree.
function coloursOf(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { node.forEach((n) => coloursOf(n, out)); return out; }
  const st = node.props && node.props.style;
  if (st) for (const v of Object.values(st)) if (typeof v === 'string') out.push(v);
  coloursOf(node.props && node.props.children, out);
  return out;
}

describe('sport registry capabilities', () => {
  test('cornhole and pool keep both formats; pool adds cutthroat game type', () => {
    expect(sports.sportFormats('cornhole')).toEqual(['1v1', '2v2']);
    expect(sports.sportFormats('pool')).toEqual(['1v1', '2v2']);
    expect(sports.allowedGameTypes('cornhole')).toEqual(['1v1', '2v2']);
    expect(sports.allowedGameTypes('pool')).toEqual(['1v1', '2v2', 'cutthroat']);
    expect(sports.formatLabel('pool', '1v1')).toBe('Singles');
    expect(sports.formatLabel('cornhole', '2v2')).toBe('2v2');
    expect(sports.getSport('cornhole').scoringRules).toBe(true);
    expect(sports.getSport('pool').scoringRules).toBe(false);
    expect(sports.getSport('pool').raceToTarget).toBe(true);
  });
});

describe('game format + team-size validation', () => {
  test('cornhole 1v1 and 2v2 still save', async () => {
    const agent = await agentAs(1);
    expect((await agent.post('/api/games').send(g1v1(1, 2))).status).toBe(201);
    expect((await agent.post('/api/games').send(g2v2(1, 2, 3, 4))).status).toBe(201);
  });

  test('a 1v1 with two players a side is rejected', async () => {
    const agent = await agentAs(1);
    const res = await agent.post('/api/games').send({
      game_type: '1v1',
      team1: [{ user_id: 1, score: 21 }, { user_id: 2, score: 21 }],
      team2: [{ user_id: 3, score: 10 }, { user_id: 4, score: 10 }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/1v1 needs exactly 1 player/);
  });

  test('a 2v2 with one player a side is rejected', async () => {
    const agent = await agentAs(1);
    const res = await agent.post('/api/games').send({ ...g1v1(1, 2), game_type: '2v2' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/2v2 needs exactly 2 players/);
  });

  test('the same player twice on one team is rejected', async () => {
    const agent = await agentAs(1);
    const res = await agent.post('/api/games').send(g2v2(1, 1, 3, 4));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/twice/);
  });

  test('a partners-only sport rejects 1v1 and accepts 2v2', async () => {
    const agent = await agentAs(1);
    const single = await agent.post('/api/l/pairs/games').send(g1v1(1, 2));
    expect(single.status).toBe(400);
    expect(single.body.error).toMatch(/game_type/i);
    const pair = await agent.post('/api/l/pairs/games').send(g2v2(1, 2, 3, 4));
    expect(pair.status).toBe(201);
  });

  test("an edit can't change a game's format", async () => {
    const agent = await agentAs(1);
    rawTestDb.prepare('UPDATE users SET is_admin = 1 WHERE id = 1').run();
    const admin = await agentAs(1);
    const created = await agent.post('/api/games').send(g1v1(1, 2));
    const flip = await admin.patch(`/api/games/${created.body.id}`).send({ game_type: '2v2' });
    expect(flip.status).toBe(400);
    const same = await admin.patch(`/api/games/${created.body.id}`).send({ game_type: '1v1', t1_score: 21, t2_score: 12 });
    expect(same.status).toBe(200);
  });

  test('series in a partners-only sport must be 2v2', async () => {
    const agent = await agentAs(1);
    const single = await agent.post('/api/l/pairs/matches').send({ game_type: '1v1', side1: [1], side2: [2], target_wins: 2 });
    expect(single.status).toBe(400);
    const pair = await agent.post('/api/l/pairs/matches').send({ game_type: '2v2', side1: [1, 2], side2: [3, 4], target_wins: 2 });
    expect(pair.status).toBe(201);
    // Cornhole keeps 1v1 series.
    const corn = await agent.post('/api/matches').send({ game_type: '1v1', side1: [1], side2: [2], target_wins: 2 });
    expect(corn.status).toBe(201);
  });

  test('a series rejects a variant its sport does not have', async () => {
    const agent = await agentAs(1);
    const res = await agent.post('/api/matches').send({ game_type: '1v1', game_variant: 'eight_ball', side1: [1], side2: [2], target_wins: 2 });
    expect(res.status).toBe(400);
    const pool = await agent.post('/api/l/pool249/matches').send({ game_type: '1v1', game_variant: 'eight_ball', side1: [1], side2: [2], target_wins: 2 });
    expect(pool.status).toBe(201);
  });

  test('tournaments in a partners-only sport must be 2v2', async () => {
    const agent = await agentAs(1);
    const res = await agent.post('/api/l/pairs/tournaments').send({
      name: 'T', format: 'single_elim', game_type: '1v1', season: 2026, teams: [[1], [2]],
    });
    expect(res.status).toBe(400);
    const ok = await agent.post('/api/l/pairs/tournaments').send({
      name: 'T', format: 'single_elim', game_type: '2v2', season: 2026, teams: [[1, 2], [3, 4]],
    });
    expect(ok.status).toBe(201);
  });

  test('balanced tournament seeding uses the sport rating, not cornhole Elo', async () => {
    // Cornhole order (users.elo_rating) is Alice > Bob > Carol > Dave; pool
    // ratings are the reverse.
    rawTestDb.prepare(`INSERT INTO user_sport_ratings (user_id, sport, rating) VALUES
      (1, 'pool', 900), (2, 'pool', 950), (3, 'pool', 1050), (4, 'pool', 1100)`).run();
    const agent = await agentAs(1);
    const res = await agent.post('/api/l/pool249/tournaments').send({
      name: 'Seeded', format: 'single_elim', game_type: '1v1', season: 2026, seeding: 'balanced',
      teams: [[1], [2], [3], [4]],
    });
    expect(res.status).toBe(201);
    const first = rawTestDb.prepare('SELECT team1_player_ids, team2_player_ids FROM tournament_matches WHERE tournament_id = ? AND round = 1 AND match_number = 1').get(res.body.id);
    expect(JSON.parse(first.team1_player_ids)).toEqual([4]); // top pool seed
    expect(JSON.parse(first.team2_player_ids)).toEqual([3]);
  });
});

describe('GET /standings/players (individual records, any format)', () => {
  test('combines 1v1 and 2v2 games without double-counting team scores', async () => {
    const agent = await agentAs(1);
    await agent.post('/api/games').send(g1v1(1, 2, 21, 15));      // Alice +6, Bob -6
    await agent.post('/api/games').send(g2v2(1, 3, 2, 4, 21, 10)); // Alice/Carol +11, Bob/Dave -11
    standingsRouter.clearCache();
    const res = await request(app).get('/api/standings/players');
    expect(res.status).toBe(200);
    const alice = res.body.find((r) => r.user_id === 1);
    const bob = res.body.find((r) => r.user_id === 2);
    expect(alice).toMatchObject({ gp: 2, wins: 2, losses: 0, plus_minus: 17, win_pct: 100 });
    expect(bob).toMatchObject({ gp: 2, wins: 0, losses: 2, plus_minus: -17 });
    expect(res.body[0].user_id).toBe(1);
  });

  test('?type narrows to one format', async () => {
    const agent = await agentAs(1);
    await agent.post('/api/games').send(g1v1(1, 2));
    await agent.post('/api/games').send(g2v2(1, 3, 2, 4));
    standingsRouter.clearCache();
    const res = await request(app).get('/api/standings/players?type=2v2');
    expect(res.body.find((r) => r.user_id === 1)).toMatchObject({ gp: 1, plus_minus: 11 });
    expect(res.body.find((r) => r.user_id === 1).last5).toEqual(['W']);
  });

  test('is league-scoped and uses the sport rating', async () => {
    const agent = await agentAs(1);
    await agent.post('/api/games').send(g1v1(1, 2)); // cornhole only
    await agent.post('/api/l/pool249/games').send({ ...g1v1(3, 4, 1, 0), game_variant: 'nine_ball' });
    standingsRouter.clearCache();
    const res = await request(app).get('/api/l/pool249/standings/players');
    expect(res.body.map((r) => r.user_id).sort()).toEqual([3, 4]);
    const poolRating = rawTestDb.prepare(`SELECT rating FROM user_sport_ratings WHERE user_id = 3 AND sport = 'pool'`).get().rating;
    expect(res.body.find((r) => r.user_id === 3).elo_rating).toBe(poolRating);
  });

  test("pool 2v2 ball differential isn't doubled", async () => {
    const agent = await agentAs(1);
    await agent.post('/api/l/pool249/games').send({
      game_type: '2v2', game_variant: 'eight_ball', balls_remaining: 3,
      team1: [{ user_id: 1, score: 1 }, { user_id: 2, score: 1 }],
      team2: [{ user_id: 3, score: 0 }, { user_id: 4, score: 0 }],
    });
    standingsRouter.clearCache();
    const res = await request(app).get('/api/l/pool249/standings/players');
    expect(res.body.find((r) => r.user_id === 1).plus_minus).toBe(3);
    expect(res.body.find((r) => r.user_id === 3).plus_minus).toBe(-3);
  });
});

describe('per-sport roster Elo', () => {
  test("a pool league's roster shows pool ratings; cornhole keeps the mirror", async () => {
    rawTestDb.prepare(`INSERT INTO user_sport_ratings (user_id, sport, rating) VALUES (1, 'pool', 1234)`).run();
    const pool = await request(app).get('/api/l/pool249/users');
    const corn = await request(app).get('/api/l/cornhole249/users');
    expect(pool.status).toBe(200);
    expect(pool.body.find((u) => u.id === 1).elo_rating).toBe(1234);
    // No pool rating yet → falls back like standings do (the cornhole mirror).
    expect(pool.body.find((u) => u.id === 2).elo_rating).toBe(1050);
    expect(corn.status).toBe(200);
    expect(corn.body.find((u) => u.id === 1).elo_rating).toBe(1100);
    expect(corn.body.find((u) => u.id === 1).has_pin).toBe(0);
  });
});

describe('real-shutout rule + per-sport achievements', () => {
  const shutouts = () => rawTestDb.prepare(`SELECT user_id, league_id FROM achievements WHERE achievement_key = 'shutout'`).all();
  const settle = () => new Promise((r) => setTimeout(r, 50)); // achievements run after the response

  test('cornhole 21–0 earns Shutout', async () => {
    const agent = await agentAs(1);
    await agent.post('/api/games').send(g1v1(1, 2, 21, 0));
    await settle();
    expect(shutouts()).toEqual([{ user_id: 1, league_id: 1 }]);
  });

  test('pool win/loss games (saved 1–0) and cutthroat do not', async () => {
    const agent = await agentAs(1);
    await agent.post('/api/l/pool249/games').send({ ...g1v1(1, 2, 1, 0), game_variant: 'eight_ball' });
    await agent.post('/api/l/pool249/games').send({
      game_type: 'cutthroat', game_variant: 'cutthroat',
      team1: [{ user_id: 3 }], team2: [{ user_id: 1 }, { user_id: 4 }],
    });
    await settle();
    expect(shutouts()).toEqual([]);
  });

  test('a real pool race shutout (7–0) still earns it', async () => {
    const agent = await agentAs(1);
    await agent.post('/api/l/pool249/games').send({ ...g1v1(1, 2, 7, 0), game_variant: 'nine_ball' });
    await settle();
    expect(shutouts()).toEqual([{ user_id: 1, league_id: 2 }]);
  });

  test('achievement lists follow the sport', async () => {
    expect(achievementsForSport('cornhole').map((a) => a.key)).toContain('rain_warrior');
    expect(achievementsForSport('pool').map((a) => a.key)).not.toContain('rain_warrior');
    expect(achievementsForSport('pool').map((a) => a.key)).toContain('shutout');
    // The predicate never leaks into API output.
    expect(achievementsForSport('cornhole').every((a) => !('appliesTo' in a))).toBe(true);

    const pool = await request(app).get('/api/l/pool249/achievements/1');
    expect(pool.status).toBe(200);
    expect(pool.body.map((a) => a.key)).not.toContain('rain_warrior');
    const corn = await request(app).get('/api/achievements/1');
    expect(corn.body.map((a) => a.key)).toContain('rain_warrior');
  });
});

describe('share images + link previews', () => {
  test('a pool game image carries the pool league name, pool colour and Games249 footer', async () => {
    const agent = await agentAs(1);
    const game = await agent.post('/api/l/pool249/games').send({ ...g1v1(1, 2, 7, 3), game_variant: 'nine_ball' });
    const res = await request(app).get(`/og/game/${game.body.id}.png`);
    expect(res.status).toBe(200);
    const node = renderedNodes.at(-1);
    const text = textOf(node);
    expect(text).toContain('Pool249');
    expect(text).toContain('Games249');
    expect(text).not.toContain('Cornhole249');
    expect(coloursOf(node)).toContain(sports.getSport('pool').accent.primary);
  });

  test('cornhole game image keeps cornhole green', async () => {
    const agent = await agentAs(1);
    const game = await agent.post('/api/games').send(g1v1(1, 2, 21, 15));
    await request(app).get(`/og/game/${game.body.id}.png`);
    const colours = coloursOf(renderedNodes.at(-1));
    expect(colours).toContain('#3A6B35');
    expect(colours).not.toContain(sports.getSport('pool').accent.primary);
  });

  test("the standings image only counts that league's games", async () => {
    const agent = await agentAs(1);
    await agent.post('/api/games').send(g1v1(1, 2));                                            // cornhole
    await agent.post('/api/l/pool249/games').send({ ...g1v1(3, 4, 7, 2), game_variant: 'nine_ball' }); // pool
    await request(app).get('/og/standings.png?league=pool249&type=1v1');
    const poolText = textOf(renderedNodes.at(-1));
    expect(poolText).toContain('Pool249');
    expect(poolText).toContain('Singles');
    expect(poolText).toContain('Carol');
    expect(poolText).not.toContain('Alice');

    await request(app).get('/og/standings.png?type=1v1');
    const cornText = textOf(renderedNodes.at(-1));
    expect(cornText).toContain('Alice');
    expect(cornText).not.toContain('Carol');
  });

  test('a partners-only league image defaults to the Players view', async () => {
    const agent = await agentAs(1);
    await agent.post('/api/l/pairs/games').send(g2v2(1, 2, 3, 4));
    await request(app).get('/og/standings.png?league=pairs');
    const text = textOf(renderedNodes.at(-1));
    expect(text).toContain('Pairs League');
    expect(text).toContain('Players');
    expect(text).toContain('Alice');
  });

  test('a league-scoped player image counts only that league and labels ranks by sport', async () => {
    const agent = await agentAs(1);
    await agent.post('/api/games').send(g1v1(1, 2));
    await agent.post('/api/l/pool249/games').send({ ...g1v1(1, 3, 7, 2), game_variant: 'nine_ball' });
    await agent.post('/api/l/pool249/games').send({ ...g1v1(1, 4, 7, 5), game_variant: 'nine_ball' });
    await request(app).get('/og/player/1.png?league=pool249');
    const text = textOf(renderedNodes.at(-1));
    expect(text).toMatch(/\b2\b/); // 2 pool wins, not 3
    expect(text).toContain('Singles');
  });

  test('link previews name the league for /l/:slug pages', async () => {
    const agent = await agentAs(1);
    const game = await agent.post('/api/l/pool249/games').send({ ...g1v1(1, 2, 7, 3), game_variant: 'nine_ball' });
    const db = kyselyTestDb;
    const standings = await resolveMeta('/l/pool249/standings', db);
    expect(standings.title).toBe('Standings — Pool249');
    expect(standings.imagePath).toBe('/og/standings.png?league=pool249');
    const g = await resolveMeta(`/l/pool249/games/${game.body.id}`, db);
    expect(g.title).toBe('Alice beat Bob 7-3 — Pool249');
    const corn = await resolveMeta('/standings', db);
    expect(corn.title).toBe('Standings — Cornhole249');
    expect(await resolveMeta('/l/nope/standings', db)).toBeNull();
  });
});

describe('per-sport profile Elo', () => {
  test("a pool league profile shows the pool rating; cornhole shows the mirror", async () => {
    rawTestDb.prepare(`INSERT INTO user_sport_ratings (user_id, sport, rating) VALUES (1, 'pool', 1234)`).run();
    const pool = await request(app).get('/api/l/pool249/users/1');
    expect(pool.status).toBe(200);
    expect(pool.body.elo_rating).toBe(1234);
    const corn = await request(app).get('/api/l/cornhole249/users/1');
    expect(corn.body.elo_rating).toBe(1100);
  });
});

describe('weather is outdoor-only', () => {
  // Pool games logged before the indoor rule can still carry saved weather.
  const WEATHER = JSON.stringify({ condition: 'Thunderstorm', temp_c: 18 });

  test('indoor league weather endpoints return nothing', async () => {
    const pool = await request(app).get('/api/l/pool249/stats/weather');
    expect(pool.status).toBe(200);
    expect(pool.body).toEqual([]);
    const performers = await request(app).get('/api/l/pool249/stats/weather-performers');
    expect(performers.status).toBe(200);
    expect(performers.body).toEqual([]);
  });

  test('share images drop saved weather for indoor games but keep it outdoors', async () => {
    const agent = await agentAs(1);
    const poolGame = await agent.post('/api/l/pool249/games').send({ ...g1v1(1, 2, 7, 3), game_variant: 'nine_ball' });
    const cornGame = await agent.post('/api/games').send(g1v1(1, 2, 21, 15));
    rawTestDb.prepare('UPDATE games SET weather_json = ? WHERE id IN (?, ?)').run(WEATHER, poolGame.body.id, cornGame.body.id);

    await request(app).get(`/og/game/${poolGame.body.id}.png`);
    expect(textOf(renderedNodes.at(-1))).not.toContain('Thunderstorm');
    await request(app).get(`/og/game/${cornGame.body.id}.png`);
    expect(textOf(renderedNodes.at(-1))).toContain('Thunderstorm');
  });
});
