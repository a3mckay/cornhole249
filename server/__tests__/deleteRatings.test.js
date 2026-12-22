/**
 * Deleting a game takes its effect off the ratings straight away: the result
 * must match a history in which the game was never logged.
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

const request = require('supertest');
const app = require('../index');

const LEAGUES = [[1, 'cornhole249', 'cornhole'], [2, 'pool-pals', 'pool']];
let admin;

beforeEach(async () => {
  rawTestDb.exec('DELETE FROM user_sport_ratings; DELETE FROM game_participants; DELETE FROM games; DELETE FROM league_memberships; DELETE FROM leagues; DELETE FROM users;');
  for (const [id, slug, sport] of LEAGUES) {
    rawTestDb.prepare('INSERT INTO leagues (id, slug, name, is_public, sport) VALUES (?, ?, ?, 1, ?)').run(id, slug, slug, sport);
  }
  for (const id of [1, 2, 3]) {
    rawTestDb.prepare("INSERT INTO users (id, display_name, is_admin, elo_rating, pin) VALUES (?, ?, ?, 1000, '1234')").run(id, 'P' + id, id === 1 ? 1 : 0);
    for (const [league] of LEAGUES) rawTestDb.prepare("INSERT INTO league_memberships (user_id, league_id, role) VALUES (?, ?, 'owner')").run(id, league);
  }
  admin = request.agent(app);
  await admin.post('/auth/login').send({ user_id: 1, pin: '1234' });
});

const log = async (slug, day, a, b, scoreA, scoreB) => {
  const res = await admin.post(`/api/l/${slug}/games`).send({
    game_type: '1v1', played_at: `2025-06-0${day}T18:00:00.000Z`,
    team1: [{ user_id: a, score: scoreA }], team2: [{ user_id: b, score: scoreB }],
  });
  expect(res.status).toBe(201);
  return res.body.id;
};
const cornhole = () => rawTestDb.prepare('SELECT id, elo_rating FROM users ORDER BY id').all().map((u) => u.elo_rating);
const stored = () => rawTestDb.prepare('SELECT user_id, sport, rating FROM user_sport_ratings ORDER BY sport, user_id').all();

test('ratings go back to what they were without the game', async () => {
  await log('cornhole249', 1, 1, 2, 21, 5);
  const before = { cornhole: cornhole(), stored: stored() };
  const id = await log('cornhole249', 2, 2, 1, 21, 3);
  expect(cornhole()).not.toEqual(before.cornhole);
  expect((await admin.delete(`/api/l/cornhole249/games/${id}`)).status).toBe(200);
  expect(cornhole()).toEqual(before.cornhole);
  expect(stored()).toEqual(before.stored);
});

test('a player whose only game is deleted goes back to unrated', async () => {
  await log('cornhole249', 1, 1, 2, 21, 5);
  const before = { cornhole: cornhole(), stored: stored() };
  const id = await log('cornhole249', 2, 3, 1, 21, 3);
  await admin.delete(`/api/l/cornhole249/games/${id}`);
  expect(cornhole()).toEqual(before.cornhole);
  expect(stored()).toEqual(before.stored);
});

test('deleting the last game of one sport leaves the other sport alone', async () => {
  await log('cornhole249', 1, 1, 2, 21, 5);
  const before = { cornhole: cornhole(), stored: stored() };
  const id = await log('pool-pals', 2, 2, 1, 1, 0);
  expect(stored()).toHaveLength(4);
  await admin.delete(`/api/l/pool-pals/games/${id}`);
  expect(cornhole()).toEqual(before.cornhole);
  expect(stored()).toEqual(before.stored);
});

test('deleting every game by date resets everyone', async () => {
  await log('cornhole249', 1, 1, 2, 21, 5);
  await log('pool-pals', 2, 2, 3, 1, 0);
  const res = await admin.delete('/api/admin/games').send({ from: '2025-01-01', to: '2025-12-31' });
  expect(res.body.deleted).toBe(2);
  expect(cornhole()).toEqual([1000, 1000, 1000]);
  expect(stored()).toEqual([]);
});

test('deleting a game that is not there changes nothing', async () => {
  await log('cornhole249', 1, 1, 2, 21, 5);
  const before = stored();
  expect((await admin.delete('/api/l/cornhole249/games/9999')).status).toBe(200);
  expect(stored()).toEqual(before);
});
