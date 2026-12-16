/**
 * PATCH /api/users/:id — a player editing their own profile (display name,
 * nickname, photo, throwing hand), and a site admin editing someone else's.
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

function setupUser(id, name, is_admin = 0) {
  rawTestDb.prepare(
    `INSERT INTO users (id, display_name, nickname, is_admin, elo_rating, pin, handedness)
     VALUES (?, ?, 'Old Nick', ?, 1000, '1234', 'right')`,
  ).run(id, name, is_admin);
}
async function loginAs(userId) {
  const res = await request(app).post('/auth/login').send({ user_id: userId, pin: '1234' });
  return res.headers['set-cookie'];
}
function patch(cookie, id, body) {
  const req = request(app).patch(`/api/users/${id}`);
  if (cookie) req.set('Cookie', cookie);
  return req.send(body);
}
const row = (id) => rawTestDb.prepare('SELECT * FROM users WHERE id = ?').get(id);

beforeEach(() => {
  rawTestDb.exec('DELETE FROM users;');
  setupUser(1, 'Alice', 1); // site admin
  setupUser(2, 'Bob');
  setupUser(3, 'Carol');
});

describe('editing your own profile', () => {
  test('updates display name, nickname and throwing hand', async () => {
    const res = await patch(await loginAs(2), 2, {
      display_name: 'Robert',
      nickname: 'The Corninator',
      handedness: 'left',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: 2, display_name: 'Robert', nickname: 'The Corninator', handedness: 'left' });
    expect(row(2)).toMatchObject({ display_name: 'Robert', nickname: 'The Corninator', handedness: 'left' });
  });

  test('trims whitespace from name and nickname', async () => {
    const res = await patch(await loginAs(2), 2, { display_name: '  Robert  ', nickname: '  Bobby  ' });
    expect(res.status).toBe(200);
    expect(row(2)).toMatchObject({ display_name: 'Robert', nickname: 'Bobby' });
  });

  test('a blank or null nickname clears it', async () => {
    const cookie = await loginAs(2);
    expect((await patch(cookie, 2, { nickname: '   ' })).status).toBe(200);
    expect(row(2).nickname).toBeNull();

    rawTestDb.prepare(`UPDATE users SET nickname = 'Back' WHERE id = 2`).run();
    expect((await patch(cookie, 2, { nickname: null })).status).toBe(200);
    expect(row(2).nickname).toBeNull();
  });

  test('changing only the nickname leaves the display name alone', async () => {
    const res = await patch(await loginAs(2), 2, { nickname: 'Bobby' });
    expect(res.status).toBe(200);
    expect(row(2)).toMatchObject({ display_name: 'Bob', nickname: 'Bobby' });
  });
});

describe('validation', () => {
  test('rejects an empty display name', async () => {
    const res = await patch(await loginAs(2), 2, { display_name: '   ' });
    expect(res.status).toBe(400);
    expect(row(2).display_name).toBe('Bob');
  });

  test('rejects a non-string display name with 400, not 500', async () => {
    const res = await patch(await loginAs(2), 2, { display_name: 42 });
    expect(res.status).toBe(400);
  });

  test('rejects a non-string nickname', async () => {
    const res = await patch(await loginAs(2), 2, { nickname: { evil: true } });
    expect(res.status).toBe(400);
    expect(row(2).nickname).toBe('Old Nick');
  });

  test('rejects names and nicknames over 40 characters', async () => {
    const cookie = await loginAs(2);
    expect((await patch(cookie, 2, { display_name: 'x'.repeat(41) })).status).toBe(400);
    expect((await patch(cookie, 2, { nickname: 'x'.repeat(41) })).status).toBe(400);
    expect((await patch(cookie, 2, { display_name: 'x'.repeat(40) })).status).toBe(200);
  });

  test('rejects an invalid throwing hand', async () => {
    const res = await patch(await loginAs(2), 2, { handedness: 'both' });
    expect(res.status).toBe(400);
  });

  test('rejects an empty update', async () => {
    const res = await patch(await loginAs(2), 2, {});
    expect(res.status).toBe(400);
  });
});

describe('permissions', () => {
  test('signed-out requests are rejected', async () => {
    const res = await patch(null, 2, { nickname: 'Hacker' });
    expect(res.status).toBe(401);
    expect(row(2).nickname).toBe('Old Nick');
  });

  test("a player cannot edit someone else's profile", async () => {
    const res = await patch(await loginAs(2), 3, { display_name: 'Pwned' });
    expect(res.status).toBe(403);
    expect(row(3).display_name).toBe('Carol');
  });

  test("a site admin can edit someone else's profile", async () => {
    const res = await patch(await loginAs(1), 3, { nickname: 'Admin-approved' });
    expect(res.status).toBe(200);
    expect(row(3).nickname).toBe('Admin-approved');
  });

  test('editing a user that does not exist returns 404', async () => {
    const res = await patch(await loginAs(1), 999, { nickname: 'Ghost' });
    expect(res.status).toBe(404);
  });
});
