// Euchre — sport #3 (EUCHRE_PLAN.md, PR 2).
//
// Covers the locked rules end to end through the real routes:
//   - partners only; winner 10–13, loser 0–9, no ties
//   - optional per-team loners / euchres (loners + 2×euchres ≤ team points)
//   - counts are team-owned: both partners' rows, survive a winner-flip edit
//   - both-teams-submit carries the first team's counts; opponent-approve keeps them
//   - series + tournament results follow the same rules (and keep a 0 score)
//   - Elo margin 1.05× / 1.25× / 1.5×, and only euchre ratings move
//   - 🦨 Skunk / 🐺 Lone Wolf / 🛡️ Brick Wall / 😬 Ice Water; no Shutout in euchre
//   - skunk columns in standings, euchre block on profiles
//   - house rules (validated, admins only, euchre only)
//   - share image: crimson, no format chip, 🦨 / 😬 flourish
//   - weekly digest: Players + Partnerships sections in the euchre accent

let rawTestDb;
let kyselyTestDb;
const renderedNodes = [];
const sentMail = [];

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
jest.mock('../og/render', () => {
  const actual = jest.requireActual('../og/render');
  return { ...actual, render: jest.fn(async (node) => { renderedNodes.push(node); return Buffer.from('PNG'); }) };
});
// Capture digest emails instead of calling Gmail.
jest.mock('googleapis', () => ({
  google: {
    auth: { OAuth2: class { setCredentials() {} } },
    gmail: () => ({ users: { messages: { send: async ({ requestBody }) => { sentMail.push(Buffer.from(requestBody.raw, 'base64url').toString('utf8')); } } } }),
  },
}));

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { getSport } = require('../lib/sports');
const { validateEuchreResult, isSkunk, isNailBiter } = require('../lib/euchre');
const { achievementsForSport } = require('../lib/achievements');
const standingsRouter = require('../routes/standings');
const app = require('../index');

const OG_CACHE = path.join(__dirname, '../og/cache');
let ogCacheBefore;
beforeAll(() => { ogCacheBefore = new Set(fs.existsSync(OG_CACHE) ? fs.readdirSync(OG_CACHE) : []); });
afterAll(() => {
  if (fs.existsSync(OG_CACHE)) {
    for (const f of fs.readdirSync(OG_CACHE)) if (!ogCacheBefore.has(f)) fs.unlinkSync(path.join(OG_CACHE, f));
  }
});

const E = 2; // euchre league id
const EU = '/api/l/euchre249';

beforeEach(() => {
  rawTestDb.exec(`
    DELETE FROM achievements; DELETE FROM tournament_matches; DELETE FROM tournaments;
    DELETE FROM pending_game_submissions; DELETE FROM game_participants; DELETE FROM games; DELETE FROM matches;
    DELETE FROM user_sport_ratings; DELETE FROM league_memberships; DELETE FROM leagues; DELETE FROM users;
  `);
  rawTestDb.prepare(`INSERT INTO leagues (id, slug, name, sport, plan, is_public) VALUES
    (1, 'cornhole249', 'Cornhole249', 'cornhole', 'pro', 1),
    (2, 'euchre249', 'Euchre249', 'euchre', 'pro', 1)`).run();
  rawTestDb.prepare(`INSERT INTO users (id, display_name, elo_rating) VALUES
    (1, 'Alice', 1000), (2, 'Bob', 1000), (3, 'Carol', 1000), (4, 'Dave', 1000), (5, 'Erin', 1000)`).run();
  for (const lid of [1, E]) {
    rawTestDb.prepare(`INSERT INTO league_memberships (user_id, league_id, role) VALUES (1, ?, 'owner')`).run(lid);
    for (const uid of [2, 3, 4, 5]) rawTestDb.prepare(`INSERT INTO league_memberships (user_id, league_id, role) VALUES (?, ?, 'player')`).run(uid, lid);
  }
  standingsRouter.clearCache();
  renderedNodes.length = 0;
  sentMail.length = 0;
});

async function agentAs(userId) {
  const agent = request.agent(app);
  await agent.post('/auth/login').send({ user_id: userId });
  return agent;
}
// Alice & Bob (team 1) vs Carol & Dave (team 2).
const eg = (s1, s2, c = {}) => ({
  game_type: '2v2',
  team1: [1, 2].map((id) => ({ user_id: id, score: s1, loners: c.l1, euchres: c.e1 })),
  team2: [3, 4].map((id) => ({ user_id: id, score: s2, loners: c.l2, euchres: c.e2 })),
});
const rows = (gameId) => rawTestDb.prepare('SELECT user_id, team, score, is_winner, loners, euchres FROM game_participants WHERE game_id = ? ORDER BY user_id').all(gameId);
const settle = () => new Promise((r) => setTimeout(r, 60));
function textOf(node) {
  if (node == null || node === false) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.props && node.props.children);
}
function coloursOf(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { node.forEach((n) => coloursOf(n, out)); return out; }
  const st = node.props && node.props.style;
  if (st) for (const v of Object.values(st)) if (typeof v === 'string') out.push(v);
  coloursOf(node.props && node.props.children, out);
  return out;
}

describe('euchre rules (pure)', () => {
  test('score bounds', () => {
    expect(validateEuchreResult({ t1Score: 10, t2Score: 6 })).toBeNull();
    expect(validateEuchreResult({ t1Score: 13, t2Score: 4 })).toBeNull();
    expect(validateEuchreResult({ t1Score: 0, t2Score: 10 })).toBeNull();
    expect(validateEuchreResult({ t1Score: 9, t2Score: 8 })).toMatch(/must reach 10/);
    expect(validateEuchreResult({ t1Score: 14, t2Score: 3 })).toMatch(/above 13/);
    expect(validateEuchreResult({ t1Score: 11, t2Score: 10 })).toMatch(/9 or fewer/);
    expect(validateEuchreResult({ t1Score: 10, t2Score: 10 })).toMatch(/tie/);
  });

  test('loners + 2×euchres must fit inside a team’s points', () => {
    expect(validateEuchreResult({ t1Score: 10, t2Score: 4, t2Loners: 2, t2Euchres: 1 })).toBeNull();
    expect(validateEuchreResult({ t1Score: 10, t2Score: 5, t2Euchres: 3 })).toMatch(/Team 2: 0 loners and 3 euchres are worth at least 6/);
    expect(validateEuchreResult({ t1Score: 10, t2Score: 0, t2Loners: 1 })).toMatch(/Team 2/);
    expect(validateEuchreResult({ t1Score: 10, t2Score: 4, t1Loners: -1 })).toMatch(/whole numbers/);
    expect(validateEuchreResult({ t1Score: 10, t2Score: 4, t1Euchres: 1.5 })).toMatch(/whole numbers/);
  });

  test('skunk and nail-biter', () => {
    expect(isSkunk(10, 0)).toBe(true);
    expect(isSkunk(13, 0)).toBe(true);
    expect(isSkunk(10, 1)).toBe(false);
    expect(isNailBiter(10, 9)).toBe(true);
    expect(isNailBiter(11, 9)).toBe(false);
  });

  test('registry: partners only, crimson, margin 1.05 / 1.25 / 1.5', () => {
    const s = getSport('euchre');
    expect(s.formats).toEqual(['2v2']);
    expect(s.accent.primary).toBe('#8E1B2C');
    expect(s.outdoor).toBe(false);
    expect(s.marginFn({ score: 10 }, { score: 9 })).toBeCloseTo(1.05);
    expect(s.marginFn({ score: 10 }, { score: 5 })).toBeCloseTo(1.25);
    expect(s.marginFn({ score: 10 }, { score: 0 })).toBeCloseTo(1.5);
    expect(s.marginFn({ score: 13 }, { score: 0 })).toBeCloseTo(1.5);
  });
});

describe('logging a euchre game', () => {
  test('a 10–6 saves; counts land on both partners’ rows', async () => {
    const agent = await agentAs(1);
    const res = await agent.post(`${EU}/games`).send(eg(10, 6, { l1: 1, e1: 2, l2: 0, e2: 1 }));
    expect(res.status).toBe(201);
    expect(rows(res.body.id)).toEqual([
      { user_id: 1, team: 1, score: 10, is_winner: 1, loners: 1, euchres: 2 },
      { user_id: 2, team: 1, score: 10, is_winner: 1, loners: 1, euchres: 2 },
      { user_id: 3, team: 2, score: 6, is_winner: 0, loners: 0, euchres: 1 },
      { user_id: 4, team: 2, score: 6, is_winner: 0, loners: 0, euchres: 1 },
    ]);
  });

  test('counts default to 0 when not entered', async () => {
    const agent = await agentAs(1);
    const res = await agent.post(`${EU}/games`).send(eg(10, 3));
    expect(rows(res.body.id).map((r) => [r.loners, r.euchres])).toEqual([[0, 0], [0, 0], [0, 0], [0, 0]]);
  });

  test('team 2 winning keeps each team’s counts on its own rows', async () => {
    const agent = await agentAs(1);
    const res = await agent.post(`${EU}/games`).send(eg(7, 12, { l1: 1, l2: 2, e2: 1 }));
    expect(res.status).toBe(201);
    const r = rows(res.body.id);
    expect(r.filter((x) => x.team === 2).every((x) => x.is_winner === 1 && x.loners === 2 && x.euchres === 1)).toBe(true);
    expect(r.filter((x) => x.team === 1).every((x) => x.is_winner === 0 && x.loners === 1 && x.euchres === 0)).toBe(true);
  });

  test.each([
    ['winner short of 10', eg(9, 8), /must reach 10/],
    ['winner above 13', eg(14, 3), /above 13/],
    ['loser on 10', eg(11, 10), /9 or fewer/],
    ['tie', eg(10, 10), /tie/],
    ['too many euchres', eg(10, 5, { e2: 3 }), /worth at least 6/],
  ])('rejects %s', async (_label, body, msg) => {
    const agent = await agentAs(1);
    const res = await agent.post(`${EU}/games`).send(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(msg);
    expect(rawTestDb.prepare('SELECT COUNT(*) as c FROM games').get().c).toBe(0);
  });

  test('1v1 is rejected (partners only)', async () => {
    const agent = await agentAs(1);
    const res = await agent.post(`${EU}/games`).send({ game_type: '1v1', team1: [{ user_id: 1, score: 10 }], team2: [{ user_id: 2, score: 4 }] });
    expect(res.status).toBe(400);
  });

  test('the team score is stored on both partners even if entries disagree', async () => {
    const agent = await agentAs(1);
    const body = eg(10, 6);
    body.team1[1].score = 99;
    const res = await agent.post(`${EU}/games`).send(body);
    expect(res.status).toBe(201);
    expect(rows(res.body.id).filter((r) => r.team === 1).map((r) => r.score)).toEqual([10, 10]);
  });

  test('cornhole games are unaffected (no counts written)', async () => {
    const agent = await agentAs(1);
    const res = await agent.post('/api/games').send({ game_type: '1v1', team1: [{ user_id: 1, score: 21, loners: 3 }], team2: [{ user_id: 2, score: 15 }] });
    expect(res.status).toBe(201);
    expect(rows(res.body.id).every((r) => r.loners === null && r.euchres === null)).toBe(true);
  });
});

describe('editing a euchre game', () => {
  async function makeAdminGame(body) {
    rawTestDb.prepare('UPDATE users SET is_admin = 1 WHERE id = 1').run();
    const admin = await agentAs(1);
    const res = await admin.post(`${EU}/games`).send(body);
    return { admin, id: res.body.id };
  }

  test('a winner flip keeps each team’s counts with that team', async () => {
    const { admin, id } = await makeAdminGame(eg(10, 4, { l1: 2, e2: 1 }));
    const res = await admin.patch(`/api/games/${id}`).send({ t1_score: 6, t2_score: 10 });
    expect(res.status).toBe(200);
    const r = rows(id);
    expect(r.filter((x) => x.team === 1).every((x) => x.is_winner === 0 && x.score === 6 && x.loners === 2)).toBe(true);
    expect(r.filter((x) => x.team === 2).every((x) => x.is_winner === 1 && x.score === 10 && x.euchres === 1)).toBe(true);
  });

  test('counts can be added after the fact', async () => {
    const { admin, id } = await makeAdminGame(eg(10, 4));
    const res = await admin.patch(`/api/games/${id}`).send({ team1_loners: 1, team1_euchres: 1, team2_loners: 0, team2_euchres: 2 });
    expect(res.status).toBe(200);
    expect(rows(id).map((r) => [r.team, r.loners, r.euchres])).toEqual([[1, 1, 1], [1, 1, 1], [2, 0, 2], [2, 0, 2]]);
  });

  test('an invalid edit changes nothing (validated before any write)', async () => {
    const { admin, id } = await makeAdminGame(eg(10, 4));
    const before = rawTestDb.prepare('SELECT played_at FROM games WHERE id = ?').get(id).played_at;
    const res = await admin.patch(`/api/games/${id}`).send({ played_at: '2020-01-01T00:00:00.000Z', t1_score: 10, t2_score: 11 });
    expect(res.status).toBe(400);
    expect(rawTestDb.prepare('SELECT played_at FROM games WHERE id = ?').get(id).played_at).toBe(before);
    const bad = await admin.patch(`/api/games/${id}`).send({ team2_euchres: 3 }); // 6 pts on a 4
    expect(bad.status).toBe(400);
    expect(rows(id).every((r) => r.euchres === 0)).toBe(true);
  });

  test('editing to 13–0 is allowed (the old 10-point edit cap is gone)', async () => {
    const { admin, id } = await makeAdminGame(eg(10, 4));
    const res = await admin.patch(`/api/games/${id}`).send({ t1_score: 13, t2_score: 0 });
    expect(res.status).toBe(200);
  });
});

describe('verification modes', () => {
  test('both teams submit: the first team’s counts survive when the second leaves them empty', async () => {
    rawTestDb.prepare(`UPDATE leagues SET score_verify_mode = 'both_submit' WHERE id = ?`).run(E);
    const a = await agentAs(1); // team 1
    const first = await a.post(`${EU}/games`).send(eg(10, 6, { l1: 1, e1: 1, e2: 2 }));
    expect(first.status).toBe(202);
    const c = await agentAs(3); // team 2, entering from their side (flipped)
    const second = await c.post(`${EU}/games`).send({
      game_type: '2v2',
      team1: [3, 4].map((id) => ({ user_id: id, score: 6 })),
      team2: [1, 2].map((id) => ({ user_id: id, score: 10 })),
    });
    expect(second.status).toBe(201);
    expect(second.body.status).toBe('official');
    const r = rows(second.body.id);
    // Alice & Bob are on team 2 of the created game (second submitter's view).
    expect(r.filter((x) => [1, 2].includes(x.user_id)).every((x) => x.loners === 1 && x.euchres === 1 && x.is_winner === 1)).toBe(true);
    expect(r.filter((x) => [3, 4].includes(x.user_id)).every((x) => x.loners === 0 && x.euchres === 2)).toBe(true);
  });

  test('opponent-approve keeps the counts on the pending game', async () => {
    rawTestDb.prepare(`UPDATE leagues SET score_verify_mode = 'opponent_approve' WHERE id = ?`).run(E);
    const a = await agentAs(1);
    const res = await a.post(`${EU}/games`).send(eg(10, 2, { l1: 2 }));
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('pending_approval');
    expect(rows(res.body.id).filter((r) => r.team === 1).every((r) => r.loners === 2)).toBe(true);
  });
});

describe('series + tournaments', () => {
  test('series games follow euchre rules', async () => {
    const a = await agentAs(1);
    const m = await a.post(`${EU}/matches`).send({ game_type: '2v2', side1: [1, 2], side2: [3, 4], target_wins: 2 });
    expect(m.status).toBe(201);
    const oneNil = await a.post(`${EU}/games`).send({ ...eg(1, 0), match_id: m.body.id });
    expect(oneNil.status).toBe(400); // the old 1–0 "rack" logging can't be used for euchre
    const ok = await a.post(`${EU}/games`).send({ ...eg(10, 7), match_id: m.body.id });
    expect(ok.status).toBe(201);
    const detail = await a.get(`${EU}/matches/${m.body.id}`);
    expect(detail.body.games[0].participants.find((p) => p.user_id === 1)).toMatchObject({ score: 10, loners: 0 });
  });

  test('bracket results follow euchre rules and keep a 0 score', async () => {
    const a = await agentAs(1);
    rawTestDb.prepare('UPDATE users SET is_admin = 1 WHERE id = 1').run();
    const admin = await agentAs(1);
    const t = await a.post(`${EU}/tournaments`).send({ name: 'Cup', format: 'single_elim', game_type: '2v2', season: 2026, teams: [[1, 2], [3, 4]] });
    expect(t.status).toBe(201);
    const matchId = rawTestDb.prepare('SELECT id FROM tournament_matches WHERE tournament_id = ? AND round = 1').get(t.body.id).id;
    const bad = await admin.patch(`/api/l/euchre249/tournament-matches/${matchId}`).send({ winner_team: 1, score_team1: 9, score_team2: 3 });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/must reach 10/);
    const wrongWinner = await admin.patch(`/api/l/euchre249/tournament-matches/${matchId}`).send({ winner_team: 2, score_team1: 10, score_team2: 3 });
    expect(wrongWinner.status).toBe(400);
    const ok = await admin.patch(`/api/l/euchre249/tournament-matches/${matchId}`).send({ winner_team: 1, score_team1: 10, score_team2: 0 });
    expect(ok.status).toBe(200);
    const tm = rawTestDb.prepare('SELECT score_team1, score_team2, game_id FROM tournament_matches WHERE id = ?').get(matchId);
    expect(tm.score_team2).toBe(0); // used to be saved as null
    expect(tm.game_id).not.toBeNull();
  });
});

describe('ratings', () => {
  test('a euchre game moves only euchre ratings', async () => {
    const a = await agentAs(1);
    await a.post(`${EU}/games`).send(eg(10, 0));
    const ratings = rawTestDb.prepare('SELECT user_id, sport, rating FROM user_sport_ratings ORDER BY user_id').all();
    expect(ratings.every((r) => r.sport === 'euchre')).toBe(true);
    expect(ratings.find((r) => r.user_id === 1).rating).toBeGreaterThan(1000);
    expect(rawTestDb.prepare('SELECT elo_rating FROM users WHERE id = 1').get().elo_rating).toBe(1000); // cornhole mirror
  });

  test('a skunk moves ratings more than a 10–9', async () => {
    const a = await agentAs(1);
    await a.post(`${EU}/games`).send(eg(10, 9));
    const close = rawTestDb.prepare(`SELECT rating FROM user_sport_ratings WHERE user_id = 1 AND sport = 'euchre'`).get().rating;
    rawTestDb.exec('DELETE FROM game_participants; DELETE FROM games; DELETE FROM user_sport_ratings;');
    await a.post(`${EU}/games`).send(eg(10, 0));
    const skunk = rawTestDb.prepare(`SELECT rating FROM user_sport_ratings WHERE user_id = 1 AND sport = 'euchre'`).get().rating;
    expect(skunk - 1000).toBeGreaterThan(close - 1000);
  });
});

describe('achievements', () => {
  const earned = (uid) => rawTestDb.prepare('SELECT achievement_key FROM achievements WHERE user_id = ? AND league_id = ? ORDER BY achievement_key').all(uid, E).map((r) => r.achievement_key);

  test('the euchre list swaps Shutout for Skunk and adds the milestones', () => {
    const keys = achievementsForSport('euchre').map((a) => a.key);
    expect(keys).toEqual(expect.arrayContaining(['skunk', 'lone_wolf', 'brick_wall', 'ice_water']));
    expect(keys).not.toContain('shutout');
    expect(keys).not.toContain('rain_warrior');
    expect(keys).not.toContain('comeback_kid');
    expect(achievementsForSport('cornhole').map((a) => a.key)).not.toContain('skunk');
  });

  test('🦨 Skunk goes to both partners on a 10–0 (no Shutout)', async () => {
    const a = await agentAs(1);
    await a.post(`${EU}/games`).send(eg(10, 0));
    await settle();
    expect(earned(1)).toContain('skunk');
    expect(earned(2)).toContain('skunk');
    expect(earned(1)).not.toContain('shutout');
    expect(earned(3)).not.toContain('skunk');
  });

  test('🐺 Lone Wolf at 5 loners, 🛡️ Brick Wall at 25 euchres', async () => {
    const a = await agentAs(1);
    await a.post(`${EU}/games`).send(eg(10, 0, { l1: 4 }));
    await settle();
    expect(earned(1)).not.toContain('lone_wolf');
    await a.post(`${EU}/games`).send(eg(10, 0, { l1: 1 }));
    await settle();
    expect(earned(1)).toContain('lone_wolf');
    expect(earned(2)).toContain('lone_wolf');

    for (let i = 0; i < 4; i++) await a.post(`${EU}/games`).send(eg(12, 0, { e1: 6 }));
    await settle();
    expect(earned(1)).not.toContain('brick_wall'); // 24
    await a.post(`${EU}/games`).send(eg(10, 0, { e1: 1 }));
    await settle();
    expect(earned(1)).toContain('brick_wall'); // 25
  });

  test('😬 Ice Water after three 10–9 wins', async () => {
    const a = await agentAs(1);
    for (let i = 0; i < 2; i++) await a.post(`${EU}/games`).send(eg(10, 9));
    await settle();
    expect(earned(1)).not.toContain('ice_water');
    await a.post(`${EU}/games`).send(eg(10, 9));
    await settle();
    expect(earned(1)).toContain('ice_water');
  });
});

describe('standings + profile', () => {
  test('players and partnership standings carry skunk counts', async () => {
    const a = await agentAs(1);
    await a.post(`${EU}/games`).send(eg(10, 0));
    await a.post(`${EU}/games`).send(eg(10, 7));
    standingsRouter.clearCache();
    const players = await request(app).get(`${EU}/standings/players`);
    expect(players.body.find((r) => r.user_id === 1)).toMatchObject({ gp: 2, wins: 2, skunks: 1, skunked: 0, plus_minus: 13 });
    expect(players.body.find((r) => r.user_id === 3)).toMatchObject({ skunks: 0, skunked: 1 });
    const pairs = await request(app).get(`${EU}/standings/2v2`);
    expect(pairs.body.find((r) => r.key === '1-2')).toMatchObject({ wins: 2, skunks: 1 });
    expect(pairs.body.find((r) => r.key === '3-4')).toMatchObject({ skunked: 1 });
  });

  test('cornhole standings are unchanged (no skunk fields)', async () => {
    const a = await agentAs(1);
    await a.post('/api/games').send({ game_type: '1v1', team1: [{ user_id: 1, score: 21 }], team2: [{ user_id: 2, score: 0 }] });
    standingsRouter.clearCache();
    const res = await request(app).get('/api/standings/1v1');
    expect(res.body[0]).not.toHaveProperty('skunks');
    const players = await request(app).get('/api/standings/players');
    expect(players.body[0]).not.toHaveProperty('skunks');
  });

  test('a euchre profile includes skunks, loners and euchres', async () => {
    const a = await agentAs(1);
    await a.post(`${EU}/games`).send(eg(10, 0, { l1: 2, e1: 1 }));
    await a.post(`${EU}/games`).send(eg(4, 10, { e1: 2, l2: 1 }));
    const res = await request(app).get(`${EU}/users/1`);
    expect(res.body.euchre).toEqual({ skunks: 1, skunked: 0, loners: 2, euchres: 3 });
    const corn = await request(app).get('/api/l/cornhole249/users/1');
    expect(corn.body).not.toHaveProperty('euchre');
  });
});

describe('stats: partnership loners & euchres', () => {
  test('totals per partnership, each game counted once per team (not per partner)', async () => {
    const a = await agentAs(1);
    await a.post(`${EU}/games`).send(eg(10, 0, { l1: 2, e1: 1 }));
    await a.post(`${EU}/games`).send(eg(4, 10, { e1: 2, l2: 1 }));
    await a.post(`${EU}/games`).send(eg(10, 8));
    // A third partnership (Alice & Erin) with nothing logged still gets a row.
    await a.post(`${EU}/games`).send({
      game_type: '2v2',
      team1: [1, 5].map((id) => ({ user_id: id, score: 10 })),
      team2: [3, 4].map((id) => ({ user_id: id, score: 3, euchres: 1 })),
    });
    const res = await request(app).get(`${EU}/stats/loners-euchres`);
    expect(res.status).toBe(200);
    const byKey = Object.fromEntries(res.body.map((r) => [r.key, r]));
    expect(byKey['1-2']).toMatchObject({ user_ids: [1, 2], gp: 3, loners: 2, euchres: 3 });
    expect(byKey['3-4']).toMatchObject({ user_ids: [3, 4], gp: 4, loners: 1, euchres: 1 });
    expect(byKey['1-5']).toMatchObject({ gp: 1, loners: 0, euchres: 0 });
    expect(byKey['1-2'].players.map((p) => p.display_name).sort()).toEqual(['Alice', 'Bob']);
    // Most loners first.
    expect(res.body.map((r) => r.key)).toEqual(['1-2', '3-4', '1-5']);
  });

  test('honors the season filter', async () => {
    const a = await agentAs(1);
    const { body: g } = await a.post(`${EU}/games`).send(eg(10, 2, { l1: 1 }));
    rawTestDb.prepare('UPDATE games SET season = 2020 WHERE id = ?').run(g.id);
    await a.post(`${EU}/games`).send(eg(10, 5, { e1: 2 }));
    const thisYear = new Date().getFullYear();
    const now = await request(app).get(`${EU}/stats/loners-euchres?season=${thisYear}`);
    expect(now.body.find((r) => r.key === '1-2')).toMatchObject({ gp: 1, loners: 0, euchres: 2 });
    const all = await request(app).get(`${EU}/stats/loners-euchres`);
    expect(all.body.find((r) => r.key === '1-2')).toMatchObject({ gp: 2, loners: 1, euchres: 2 });
  });

  test('empty for sports without loners / euchres', async () => {
    const a = await agentAs(1);
    await a.post('/api/l/cornhole249/games').send({
      game_type: '2v2',
      team1: [1, 2].map((id) => ({ user_id: id, score: 21 })),
      team2: [3, 4].map((id) => ({ user_id: id, score: 5 })),
    });
    const res = await request(app).get('/api/l/cornhole249/stats/loners-euchres');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});

describe('house rules', () => {
  test('admins can tick known rules on a euchre league', async () => {
    const owner = await agentAs(1);
    const res = await owner.patch('/api/leagues/euchre249').send({ house_rules_json: { stick_the_dealer: true, canadian_loner: false } });
    expect(res.status).toBe(200);
    const saved = JSON.parse(rawTestDb.prepare('SELECT house_rules_json FROM leagues WHERE id = ?').get(E).house_rules_json);
    expect(saved).toEqual({ stick_the_dealer: true, canadian_loner: false });
  });

  test('rejects unknown rules, non-booleans, non-admins and non-euchre leagues', async () => {
    const owner = await agentAs(1);
    expect((await owner.patch('/api/leagues/euchre249').send({ house_rules_json: { no_trump: true } })).status).toBe(400);
    expect((await owner.patch('/api/leagues/euchre249').send({ house_rules_json: { stick_the_dealer: 'yes' } })).status).toBe(400);
    expect((await owner.patch('/api/leagues/euchre249').send({ house_rules_json: ['stick_the_dealer'] })).status).toBe(400);
    expect((await owner.patch('/api/leagues/cornhole249').send({ house_rules_json: { stick_the_dealer: true } })).status).toBe(400);
    const player = await agentAs(2);
    expect((await player.patch('/api/leagues/euchre249').send({ house_rules_json: { stick_the_dealer: true } })).status).toBe(403);
  });
});

describe('creating a euchre league', () => {
  test('anyone can pick euchre', async () => {
    const a = await agentAs(5);
    const res = await a.post('/api/leagues').send({ name: 'Cottage Euchre', sport: 'euchre' });
    expect(res.status).toBe(201);
    expect(rawTestDb.prepare(`SELECT sport FROM leagues WHERE name = 'Cottage Euchre'`).get().sport).toBe('euchre');
  });
});

describe('share image + digest', () => {
  test('a skunk image: crimson, no format chip, 🦨 flourish', async () => {
    const a = await agentAs(1);
    const g = await a.post(`${EU}/games`).send(eg(10, 0));
    await request(app).get(`/og/game/${g.body.id}.png`);
    const node = renderedNodes.at(-1);
    const text = textOf(node);
    expect(text).toContain('🦨 Skunked!');
    expect(text).toContain('Euchre249');
    expect(text).not.toMatch(/\b2v2\b/);
    expect(coloursOf(node)).toContain('#8E1B2C');
  });

  test('a 10–9 image says nail-biter', async () => {
    const a = await agentAs(1);
    const g = await a.post(`${EU}/games`).send(eg(9, 10));
    await request(app).get(`/og/game/${g.body.id}.png`);
    expect(textOf(renderedNodes.at(-1))).toContain('😬 Nail-biter');
  });

  test('digest email: Players + Partnerships in the euchre accent', async () => {
    process.env.GMAIL_USER = 'digest@test.local';
    process.env.GMAIL_REFRESH_TOKEN = 'test-token';
    try {
      const { sendDigestEmail } = require('../lib/email');
      await sendDigestEmail({
        to: 'player@test.local', name: 'Alice', userId: 1,
        league: { id: E, slug: 'euchre249', name: 'Euchre249', sport: 'euchre' },
        games: [], highlights: {},
        standings1v1: [{ rank: 1, name: 'Alice', wins: 2, losses: 0, gp: 2, win_pct: 100 }],
        standings2v2: [{ rank: 1, name: 'Alice & Bob', wins: 2, losses: 0, gp: 2, win_pct: 100 }],
        standingsLabels: { first: 'Players', firstType: 'players', second: 'Partnerships', secondType: '2v2' },
        preheader: null, intro: null, weekLabel: 'Week of Dec 1',
      });
    } finally {
      delete process.env.GMAIL_USER;
      delete process.env.GMAIL_REFRESH_TOKEN;
    }
    const html = sentMail.at(-1);
    expect(html).toContain('>Players<');
    expect(html).toContain('>Partnerships<');
    expect(html).toContain('/l/euchre249/standings?type=players');
    expect(html).toContain('#8E1B2C');
    expect(html).not.toContain('#3a6b35');
  });
});
