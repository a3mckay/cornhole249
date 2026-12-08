// League field visibility (security fix): GET /api/leagues/:slug and
// /api/leagues/mine used to return every column — including a private
// league's invite token, its instant-join short code and Stripe ids — to
// anyone, even signed out. Visibility now follows the viewer's role.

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
const app = require('../index');

const SECRET_KEYS = ['invite_token', 'invite_token_expires_at', 'plan_override_reason', 'stripe_subscription_id', 'stripe_price_id', 'stripe_current_period_end', 'stripe_subscription_started_at'];

beforeEach(() => {
  rawTestDb.exec('DELETE FROM league_memberships; DELETE FROM leagues; DELETE FROM users;');
  rawTestDb.prepare(`INSERT INTO leagues (id, slug, name, is_public, short_code, invite_token, invite_token_expires_at, stripe_subscription_id, stripe_price_id, plan_override_reason)
    VALUES (1, 'cornhole249', 'Cornhole249', 1, 'CORN01', NULL, NULL, NULL, NULL, NULL),
           (2, 'secret-club', 'Secret Club', 0, 'SEC123', 'tok_private_abc', '2030-01-01', 'sub_123', 'price_456', 'comp')`).run();
  rawTestDb.prepare(`INSERT INTO users (id, display_name, is_admin) VALUES (1, 'Owner', 0), (2, 'Player', 0), (3, 'Stranger', 0), (4, 'SiteAdmin', 1)`).run();
  rawTestDb.prepare(`INSERT INTO league_memberships (user_id, league_id, role) VALUES (1, 2, 'owner'), (2, 2, 'player')`).run();
});

async function as(userId) {
  const agent = request.agent(app);
  if (userId) await agent.post('/auth/login').send({ user_id: userId });
  return agent;
}

describe('GET /api/leagues/:slug field visibility', () => {
  test('signed out: no invite token, join code or billing ids', async () => {
    const res = await request(app).get('/api/leagues/secret-club');
    expect(res.status).toBe(200);
    for (const k of SECRET_KEYS) expect(res.body).not.toHaveProperty(k);
    expect(res.body).not.toHaveProperty('short_code');
    expect(res.body.join_code).toBeNull();
    expect(res.body.name).toBe('Secret Club'); // basic info still there
  });

  test('a non-member who is signed in sees the same as signed out', async () => {
    const res = await (await as(3)).get('/api/leagues/secret-club');
    for (const k of SECRET_KEYS) expect(res.body).not.toHaveProperty(k);
    expect(res.body).not.toHaveProperty('short_code');
  });

  test('a member gets the short code (for Scan to Join) but no secrets', async () => {
    const res = await (await as(2)).get('/api/leagues/secret-club');
    expect(res.body.short_code).toBe('SEC123');
    for (const k of SECRET_KEYS) expect(res.body).not.toHaveProperty(k);
  });

  test('the owner sees everything', async () => {
    const res = await (await as(1)).get('/api/leagues/secret-club');
    expect(res.body.short_code).toBe('SEC123');
    expect(res.body.invite_token).toBe('tok_private_abc');
    expect(res.body.stripe_subscription_id).toBe('sub_123');
  });

  test('a site admin sees everything', async () => {
    const res = await (await as(4)).get('/api/leagues/secret-club');
    expect(res.body.invite_token).toBe('tok_private_abc');
    expect(res.body.short_code).toBe('SEC123');
  });
});

describe('GET /api/leagues/mine field visibility', () => {
  test('players get their leagues’ short codes but not invite tokens or billing ids', async () => {
    const res = await (await as(2)).get('/api/leagues/mine');
    const league = res.body.find((l) => l.slug === 'secret-club');
    expect(league.short_code).toBe('SEC123');
    expect(league.role).toBe('player');
    for (const k of SECRET_KEYS) expect(league).not.toHaveProperty(k);
  });

  test('owners still get everything', async () => {
    const res = await (await as(1)).get('/api/leagues/mine');
    const league = res.body.find((l) => l.slug === 'secret-club');
    expect(league.invite_token).toBe('tok_private_abc');
    expect(league.stripe_subscription_id).toBe('sub_123');
  });
});
