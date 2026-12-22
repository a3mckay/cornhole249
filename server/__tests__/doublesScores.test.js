/**
 * Both partners in a doubles game carry the team's score, so anything that
 * reports a score or a margin must count it once.
 */

let rawTestDb;
let kyselyTestDb;

jest.mock('../db', () => {
  const Database = require('better-sqlite3');
  const { Kysely, SqliteDialect, sql } = require('kysely');
  const { SCHEMA_SQL } = require('./fixtures');

  rawTestDb = new Database(':memory:');
  rawTestDb.pragma('foreign_keys = OFF');
  rawTestDb.exec(SCHEMA_SQL);

  kyselyTestDb = new Kysely({ dialect: new SqliteDialect({ database: rawTestDb }) });
  return { getDb: () => kyselyTestDb, runMigrations: jest.fn(), sql };
});

jest.mock('../seed', () => ({ seedIfEmpty: jest.fn() }));

// Capture digest emails instead of calling Gmail.
const sentMail = [];
jest.mock('googleapis', () => ({
  google: {
    auth: { OAuth2: class { setCredentials() {} } },
    gmail: () => ({ users: { messages: { send: async ({ requestBody }) => { sentMail.push(Buffer.from(requestBody.raw, 'base64url').toString('utf8')); } } } }),
  },
}));

const request = require('supertest');
const app = require('../index');
const { sideScore } = require('../lib/sideScore');

const side = (ids, score) => ids.map((user_id) => ({ user_id, score, display_name: 'P' + user_id }));
let agent;

beforeEach(async () => {
  rawTestDb.exec('DELETE FROM game_participants; DELETE FROM games; DELETE FROM league_memberships; DELETE FROM leagues; DELETE FROM users;');
  rawTestDb.prepare("INSERT INTO leagues (id, slug, name, is_public, plan_override) VALUES (1, 'cornhole249', 'Cornhole249', 1, 'pro')").run();
  for (const id of [1, 2, 3, 4]) {
    rawTestDb.prepare("INSERT INTO users (id, display_name, elo_rating, pin) VALUES (?, ?, 1000, '1234')").run(id, 'P' + id);
    rawTestDb.prepare("INSERT INTO league_memberships (user_id, league_id, role) VALUES (?, 1, 'owner')").run(id);
  }
  agent = request.agent(app);
  await agent.post('/auth/login').send({ user_id: 1, pin: '1234' });
});

const log = (game_type, team1, team2) => agent.post('/api/l/cornhole249/games').send({ game_type, team1, team2, played_at: new Date().toISOString() });

test('sideScore: one score per side', () => {
  expect(sideScore(side([1, 2], 21))).toBe(21);
  expect(sideScore(side([1], 7))).toBe(7);
  expect(sideScore([{ score: null }])).toBe(0);
  expect(sideScore([])).toBe(0);
});

test('weekly recap: a 21–12 singles win beats a 21–15 doubles win', async () => {
  await log('2v2', side([1, 2], 21), side([3, 4], 15));
  await log('1v1', side([1], 21), side([3], 12));
  const { body } = await agent.get('/api/l/cornhole249/stats/recap');
  expect(body.biggest_win).toMatchObject({ game_type: '1v1', margin: 9, t1Score: 21, t2Score: 12 });
});

test('clutch: a 3-point doubles game is close, a 4-point one is not', async () => {
  await log('2v2', side([1, 2], 21), side([3, 4], 18));
  await log('2v2', side([1, 2], 18), side([3, 4], 21));
  await log('2v2', side([1, 2], 21), side([3, 4], 17));
  const { body } = await agent.get('/api/l/cornhole249/stats/clutch');
  expect(body.map((r) => [r.user_id, r.gp, r.wins]).sort()).toEqual([[1, 2, 1], [2, 2, 1], [3, 2, 1], [4, 2, 1]]);
});

test('weekly email: the results list shows the real doubles score', async () => {
  process.env.GMAIL_USER = 'digest@test.local';
  process.env.GMAIL_REFRESH_TOKEN = 'test-token';
  try {
    const { sendDigestEmail } = require('../lib/email');
    await sendDigestEmail({
      to: 'player@test.local', name: 'P1', userId: 1,
      league: { id: 1, slug: 'cornhole249', name: 'Cornhole249', sport: 'cornhole' },
      games: [{ id: 1, game_type: '2v2', played_at: new Date().toISOString(), teams: { 1: side([1, 2], 21), 2: side([3, 4], 15) } }],
      highlights: {}, standings1v1: [], standings2v2: [],
      standingsLabels: { first: '1v1', firstType: '1v1', second: '2v2', secondType: '2v2' },
      preheader: null, intro: null, weekLabel: 'Week of Dec 1',
    });
  } finally {
    delete process.env.GMAIL_USER;
    delete process.env.GMAIL_REFRESH_TOKEN;
  }
  const raw = sentMail.at(-1);
  const html = raw + raw.split(/\r?\n\r?\n/).map((part) => Buffer.from(part, 'base64').toString('utf8')).join('');
  expect(html).toMatch(/>21</);
  expect(html).toMatch(/>15</);
  expect(html).not.toMatch(/>(42|30)</);
});
