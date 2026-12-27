// Team (doubles partnership) page — GET /api/l/:slug/standings/team/:p1/:p2.
//
// A doubles row on the Standings page opens this page in every sport, so its
// numbers have to agree with the row the person clicked:
//   - cornhole: +/- is points for minus points against
//   - pool: +/- is the ball differential (as the standings column is)
//   - euchre: adds the partnership's skunks, loners and euchres
// and each league only counts its own games.

let rawTestDb;
let kyselyTestDb;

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

const request = require('supertest');
const standingsRouter = require('../routes/standings');
const app = require('../index');

const CORN = '/api/l/cornhole249';
const EU = '/api/l/euchre249';
const POOL = '/api/l/pool249';

beforeEach(() => {
  rawTestDb.exec(`
    DELETE FROM achievements; DELETE FROM game_participants; DELETE FROM games; DELETE FROM matches;
    DELETE FROM user_sport_ratings; DELETE FROM league_memberships; DELETE FROM leagues; DELETE FROM users;
  `);
  rawTestDb.prepare(`INSERT INTO leagues (id, slug, name, sport, plan, is_public) VALUES
    (1, 'cornhole249', 'Cornhole249', 'cornhole', 'pro', 1),
    (2, 'euchre249', 'Euchre249', 'euchre', 'pro', 1),
    (3, 'pool249', 'Pool249', 'pool', 'pro', 1)`).run();
  rawTestDb.prepare(`INSERT INTO users (id, display_name, elo_rating) VALUES
    (1, 'Alice', 1000), (2, 'Bob', 1000), (3, 'Carol', 1000), (4, 'Dave', 1000), (5, 'Erin', 1000), (6, 'Finn', 1000)`).run();
  for (const lid of [1, 2, 3]) {
    rawTestDb.prepare(`INSERT INTO league_memberships (user_id, league_id, role) VALUES (1, ?, 'owner')`).run(lid);
    for (const uid of [2, 3, 4, 5, 6]) rawTestDb.prepare(`INSERT INTO league_memberships (user_id, league_id, role) VALUES (?, ?, 'player')`).run(uid, lid);
  }
  standingsRouter.clearCache();
});

async function agentAs(userId) {
  const agent = request.agent(app);
  await agent.post('/auth/login').send({ user_id: userId });
  return agent;
}

// [a, b] vs [c, d] with team scores s1 / s2, plus any extra body fields.
const doubles = ([a, b], [c, d], s1, s2, extra = {}, counts = {}) => ({
  game_type: '2v2',
  team1: [a, b].map((id) => ({ user_id: id, score: s1, loners: counts.l1, euchres: counts.e1 })),
  team2: [c, d].map((id) => ({ user_id: id, score: s2, loners: counts.l2, euchres: counts.e2 })),
  ...extra,
});

async function teamAndRow(base, p1, p2) {
  standingsRouter.clearCache();
  const team = await request(app).get(`${base}/standings/team/${p1}/${p2}`);
  const standings = await request(app).get(`${base}/standings/2v2`);
  return { team: team.body, status: team.status, row: standings.body.find((r) => r.key === `${p1}-${p2}`) };
}

describe('team page', () => {
  test('cornhole: points +/-, head-to-head, no euchre extras; agrees with the standings row', async () => {
    const a = await agentAs(1);
    await a.post(`${CORN}/games`).send(doubles([1, 2], [3, 4], 21, 15));
    await a.post(`${CORN}/games`).send(doubles([1, 2], [3, 4], 12, 21));
    await a.post(`${CORN}/games`).send(doubles([2, 1], [5, 6], 21, 0));

    const { team, status, row } = await teamAndRow(CORN, 1, 2);
    expect(status).toBe(200);
    expect(team.players.map((p) => p.display_name)).toEqual(['Alice', 'Bob']);
    expect(team.overall).toMatchObject({ gp: 3, wins: 2, losses: 1, plus_minus: 6 + -9 + 21, best_streak: 1, worst_streak: 1 });
    expect(team.overall).toMatchObject({ gp: row.gp, wins: row.wins, losses: row.losses, plus_minus: row.plus_minus });
    expect(team.overall).not.toHaveProperty('skunks');
    expect(team).not.toHaveProperty('euchre');

    const byOpp = Object.fromEntries(team.h2h.map((m) => [m.opponents.map((o) => o.user_id).join('-'), m]));
    expect(byOpp['3-4']).toMatchObject({ gp: 2, wins: 1, losses: 1 });
    expect(byOpp['3-4'].opponents.map((o) => o.display_name)).toEqual(['Carol', 'Dave']);
    expect(byOpp['5-6']).toMatchObject({ gp: 1, wins: 1, losses: 0 });
    expect(team.recent_games).toHaveLength(3);
    expect(team.history.map((h) => h.cumulative_win_pct)).toEqual([100, 50, 66.7]);
  });

  test('pool: +/- is the ball differential, as on the standings', async () => {
    const a = await agentAs(1);
    // Win with the losers on 4 balls, win with them on 2, lose with 3 of ours left.
    await a.post(`${POOL}/games`).send(doubles([1, 2], [3, 4], 1, 0, { game_variant: 'eight_ball', balls_remaining: 4 }));
    await a.post(`${POOL}/games`).send(doubles([1, 2], [3, 4], 1, 0, { game_variant: 'eight_ball', balls_remaining: 2 }));
    await a.post(`${POOL}/games`).send(doubles([1, 2], [3, 4], 0, 1, { game_variant: 'eight_ball', balls_remaining: 3 }));

    const { team, row } = await teamAndRow(POOL, 1, 2);
    expect(team.overall).toMatchObject({ gp: 3, wins: 2, losses: 1, plus_minus: 4 + 2 - 3 });
    expect(team.overall.plus_minus).toBe(row.plus_minus);
    expect(team).not.toHaveProperty('euchre');

    const other = await teamAndRow(POOL, 3, 4);
    expect(other.team.overall.plus_minus).toBe(-(4 + 2) + 3);
    expect(other.team.overall.plus_minus).toBe(other.row.plus_minus);
  });

  test('euchre: skunks, loners and euchres, each game counted once (not once per partner)', async () => {
    const a = await agentAs(1);
    await a.post(`${EU}/games`).send(doubles([1, 2], [3, 4], 10, 0, {}, { l1: 2, e1: 1 }));
    await a.post(`${EU}/games`).send(doubles([1, 2], [3, 4], 4, 10, {}, { e1: 2, l2: 1 }));
    await a.post(`${EU}/games`).send(doubles([3, 4], [1, 2], 10, 0));

    const { team, row } = await teamAndRow(EU, 1, 2);
    expect(team.overall).toMatchObject({ gp: 3, wins: 1, losses: 2, skunks: 1, skunked: 1, plus_minus: 10 - 6 - 10 });
    expect(team.euchre).toEqual({ skunks: 1, skunked: 1, loners: 2, euchres: 3 });
    expect(team.overall).toMatchObject({ skunks: row.skunks, skunked: row.skunked, plus_minus: row.plus_minus });

    const them = await teamAndRow(EU, 3, 4);
    expect(them.team.euchre).toEqual({ skunks: 1, skunked: 1, loners: 1, euchres: 0 });
  });

  test('only counts the league’s own games; a team with none is empty, not an error', async () => {
    const a = await agentAs(1);
    await a.post(`${CORN}/games`).send(doubles([1, 2], [3, 4], 21, 10));
    await a.post(`${POOL}/games`).send(doubles([1, 2], [3, 4], 1, 0));

    const corn = await teamAndRow(CORN, 1, 2);
    expect(corn.team.overall).toMatchObject({ gp: 1, plus_minus: 11 });
    const pool = await teamAndRow(POOL, 1, 2);
    expect(pool.team.overall).toMatchObject({ gp: 1, wins: 1 });

    const empty = await request(app).get(`${EU}/standings/team/1/2`);
    expect(empty.status).toBe(200);
    expect(empty.body.overall).toMatchObject({ gp: 0, wins: 0, losses: 0, plus_minus: 0 });
    expect(empty.body.euchre).toEqual({ skunks: 0, skunked: 0, loners: 0, euchres: 0 });
    expect(empty.body.h2h).toEqual([]);
  });

  test('rejects a team of one and unknown players', async () => {
    expect((await request(app).get(`${CORN}/standings/team/1/1`)).status).toBe(400);
    expect((await request(app).get(`${CORN}/standings/team/1/99`)).status).toBe(404);
  });
});

describe('matchup odds', () => {
  const odds = async (agent, base, team1, team2) => (await agent.post(`${base}/odds`).send({ type: '2v2', team1, team2 })).body;

  test('head-to-head counts only games between these two partnerships, in this sport', async () => {
    const a = await agentAs(1);
    const play = async (base, ...args) => expect((await a.post(`${base}/games`).send(doubles(...args))).status).toBe(201);
    await play(CORN, [1, 2], [3, 4], 21, 15);
    await play(CORN, [4, 3], [2, 1], 12, 21); // sides and seats swapped, same matchup
    await play(CORN, [1, 2], [3, 4], 10, 21);
    await play(CORN, [1, 3], [2, 4], 21, 10); // same four players, different partners
    await play(CORN, [1, 4], [2, 3], 21, 10);
    await play(EU, [1, 2], [3, 4], 10, 5); // another sport

    const corn = await odds(a, CORN, [1, 2], [3, 4]);
    expect(corn.h2h_games).toBe(3);
    expect(corn.explanation).toContain('In 3 head-to-head games, Alice & Bob have won 2.');
    expect((await odds(a, CORN, [1, 3], [2, 4])).h2h_games).toBe(1);
    expect((await odds(a, EU, [1, 2], [3, 4])).h2h_games).toBe(1);
  });

  test('the explanation names the favourite and credits the percentage to Elo', async () => {
    const a = await agentAs(1);
    for (let i = 0; i < 3; i++) await a.post(`${CORN}/games`).send(doubles([1, 2], [3, 4], 21, 15)).expect(201);
    const explain = async (e1, e2) => {
      rawTestDb.prepare('UPDATE users SET elo_rating = CASE WHEN id <= 2 THEN ? ELSE ? END').run(e1, e2);
      return (await odds(a, CORN, [1, 2], [3, 4])).explanation;
    };
    const record = ' In 3 head-to-head games, Alice & Bob have won 3.';

    expect(await explain(1037, 1020)).toBe(`Alice & Bob have a 52% chance to win based on current Elo ratings (1037 vs 1020).${record}`);
    expect(await explain(1000, 1100)).toBe(`Carol & Dave have a 64% chance to win based on current Elo ratings (1100 vs 1000).${record}`);
    expect(await explain(1000, 1000)).toBe(`An even matchup based on current Elo ratings (1000 vs 1000).${record}`);
  });

  test('pool: each game has its own odds; singles and doubles share', async () => {
    const a = await agentAs(1);
    const log = async (body) => expect((await a.post(`${POOL}/games`).send(body)).status).toBe(201);
    const ask = async (body) => (await a.post(`${POOL}/odds`).send(body)).body;
    const duo = { type: '2v2', team1: [1, 2], team2: [3, 4] };
    const eight = async () => [
      await ask({ ...duo, variant: 'eight_ball' }),
      await ask({ type: '1v1', team1: [1], team2: [3], variant: 'eight_ball' }),
      await ask({ type: '1v1', team1: [1], team2: [5], variant: 'eight_ball' }),
    ];
    const trio = () => ask({ type: 'cutthroat', team1: [5], team2: [1, 3] });
    const elo = async () => (await a.get(`${POOL}/users/1`)).body.elo_rating;

    for (let i = 0; i < 3; i++) await log(doubles([1, 2], [3, 4], 1, 0, { game_variant: 'eight_ball', balls_remaining: 3 }));
    const [before, eloBefore] = [await eight(), await elo()];
    expect(before[0]).toMatchObject({ h2h_games: 3, confidence: 'Low' });
    expect(before[0].explanation).toContain('based on 8-Ball Elo ratings');
    expect(before[1].team1_pct).toBeGreaterThan(50); // doubles results carry into singles
    expect(await ask(duo)).toEqual(before[0]); // 8-ball unless told otherwise
    expect((await trio()).players.map((p) => p.elo)).toEqual([1000, 1000, 1000]);

    // Enough lopsided results elsewhere to swing the ratings and earn "High".
    for (const [w, l1, l2] of [[3, 1, 2], [4, 1, 2], [5, 1, 3], [4, 5, 1]]) {
      for (let i = 0; i < 4; i++) {
        await log({ game_type: 'cutthroat', game_variant: 'cutthroat', team1: [{ user_id: w }], team2: [{ user_id: l1 }, { user_id: l2 }] });
      }
    }
    const cutthroat = await trio();
    expect(cutthroat).toMatchObject({ confidence: 'Medium' }); // Carol and Erin have 8 each
    for (let i = 0; i < 4; i++) await log(doubles([3, 4], [1, 2], 7, 1, { game_variant: 'nine_ball' }));

    expect(await elo()).toBeLessThan(eloBefore); // the overall pool rating still counts them all
    expect(await eight()).toEqual(before);
    expect(await trio()).toEqual(cutthroat);
    const nine = await ask({ ...duo, variant: 'nine_ball' });
    expect(nine).toMatchObject({ h2h_games: 4 });
    expect(nine.explanation).toMatch(/^Carol & Dave have .* based on 9-Ball Elo ratings .* Alice & Bob have won 0\.$/);

    for (const variant of ['cutthroat', 'toString']) {
      expect((await a.post(`${POOL}/odds`).send({ ...duo, variant })).status).toBe(400);
    }
  });
});
