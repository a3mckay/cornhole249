/**
 * Anyone who signs in with an email address must be able to reset their
 * password: request → emailed link → set a new password → sign in with it.
 * Runs the real routes against an in-memory DB with Gmail mocked.
 */
let rawTestDb;
let kyselyTestDb;
const mockSentMail = [];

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
jest.mock('googleapis', () => ({
  google: {
    auth: { OAuth2: class { setCredentials() {} } },
    gmail: () => ({
      users: {
        messages: {
          send: async ({ requestBody }) => {
            mockSentMail.push(Buffer.from(requestBody.raw, 'base64url').toString('utf8'));
          },
        },
      },
    }),
  },
}));

const request = require('supertest');
const app = require('../index');

const OLD_PW = 'Old-passw0rd';
const NEW_PW = 'N3w-passw0rd';

/** Reset emails sent so far (the route sends in the background, so wait briefly). */
async function resetEmails(expected = 1) {
  for (let i = 0; i < 50; i++) {
    const found = mockSentMail.filter((m) => m.includes('Subject: Reset your Cornhole249 password'));
    if (found.length >= expected) return found;
    await new Promise((r) => setTimeout(r, 5));
  }
  return mockSentMail.filter((m) => m.includes('Subject: Reset your Cornhole249 password'));
}

function tokenFrom(mail) {
  const m = mail.match(/\/reset-password\?token=([a-f0-9]{64})/);
  return m && m[1];
}

const login = (email, password) => request(app).post('/auth/login').send({ email, password });

beforeAll(() => {
  process.env.GMAIL_USER = 'sender@test.local';
  process.env.GMAIL_REFRESH_TOKEN = 'test-token';
});
afterAll(() => {
  delete process.env.GMAIL_USER;
  delete process.env.GMAIL_REFRESH_TOKEN;
});
beforeEach(() => {
  rawTestDb.exec('DELETE FROM league_memberships; DELETE FROM users;');
  mockSentMail.length = 0;
});

test('email sign-up → forgot password → link → new password → sign in', async () => {
  // Signed up with mixed case and stray spaces; asks for a reset typed differently.
  const reg = await request(app).post('/auth/register')
    .send({ email: ' Eric.Test@Example.com ', password: OLD_PW, display_name: 'Eric' });
  expect(reg.status).toBe(201);
  expect((await login('eric.test@example.com', OLD_PW)).status).toBe(200);

  const forgot = await request(app).post('/auth/forgot-password').send({ email: '  ERIC.test@example.COM' });
  expect(forgot.status).toBe(200);

  const [mail] = await resetEmails();
  expect(mail).toBeDefined();
  expect(mail).toContain('To: eric.test@example.com');
  const token = tokenFrom(mail);
  expect(token).toBeTruthy();

  const reset = await request(app).post('/auth/reset-password').send({ token, password: NEW_PW });
  expect(reset.status).toBe(200);

  expect((await login('eric.test@example.com', OLD_PW)).status).toBe(401);
  expect((await login('Eric.Test@Example.com', NEW_PW)).status).toBe(200);

  // The link is single-use.
  const again = await request(app).post('/auth/reset-password').send({ token, password: 'An0ther-pass!' });
  expect(again.status).toBe(400);
});

test('an email account that later linked Google can still reset', async () => {
  await request(app).post('/auth/register').send({ email: 'linked@example.com', password: OLD_PW, display_name: 'Linked' });
  rawTestDb.prepare("UPDATE users SET google_id = 'g-1', google_email = 'linked@example.com' WHERE email = 'linked@example.com'").run();

  await request(app).post('/auth/forgot-password').send({ email: 'linked@example.com' });
  const token = tokenFrom((await resetEmails())[0]);
  expect((await request(app).post('/auth/reset-password').send({ token, password: NEW_PW })).status).toBe(200);
  expect((await login('linked@example.com', NEW_PW)).status).toBe(200);
});

test('a Google sign-up can use reset to add a password and sign in by email', async () => {
  rawTestDb.prepare(
    "INSERT INTO users (display_name, is_admin, elo_rating, email, google_id, google_email) VALUES ('Gee', 0, 1000, 'gee@example.com', 'g-2', 'gee@example.com')"
  ).run();
  expect((await login('gee@example.com', NEW_PW)).status).toBe(401);

  await request(app).post('/auth/forgot-password').send({ email: 'gee@example.com' });
  const token = tokenFrom((await resetEmails())[0]);
  expect((await request(app).post('/auth/reset-password').send({ token, password: NEW_PW })).status).toBe(200);
  expect((await login('gee@example.com', NEW_PW)).status).toBe(200);
});

test('a second request replaces the first link', async () => {
  await request(app).post('/auth/register').send({ email: 'twice@example.com', password: OLD_PW, display_name: 'Twice' });
  await request(app).post('/auth/forgot-password').send({ email: 'twice@example.com' });
  await request(app).post('/auth/forgot-password').send({ email: 'twice@example.com' });
  const [first, second] = await resetEmails(2);

  expect((await request(app).post('/auth/reset-password').send({ token: tokenFrom(first), password: NEW_PW })).status).toBe(400);
  expect((await request(app).post('/auth/reset-password').send({ token: tokenFrom(second), password: NEW_PW })).status).toBe(200);
});

test('an expired link is refused', async () => {
  await request(app).post('/auth/register').send({ email: 'late@example.com', password: OLD_PW, display_name: 'Late' });
  await request(app).post('/auth/forgot-password').send({ email: 'late@example.com' });
  const token = tokenFrom((await resetEmails())[0]);
  rawTestDb.prepare("UPDATE users SET password_reset_expires_at = '2000-01-01T00:00:00.000Z' WHERE email = 'late@example.com'").run();

  const res = await request(app).post('/auth/reset-password').send({ token, password: NEW_PW });
  expect(res.status).toBe(400);
  expect(res.body.error).toMatch(/expired/);
  expect((await login('late@example.com', OLD_PW)).status).toBe(200);
});

test('an unknown email gets the same answer and no email', async () => {
  const res = await request(app).post('/auth/forgot-password').send({ email: 'nobody@example.com' });
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ ok: true });
  expect(await resetEmails()).toHaveLength(0);
});
