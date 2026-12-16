/**
 * Outbound email failures must not be silent: a dead Gmail refresh token
 * (invalid_grant) once broke every reset link, join request and digest with
 * nothing but a log line. sendEmail now reports to Sentry and throws an error
 * that says how to fix it.
 */
const mockSend = jest.fn();
const mockCapture = jest.fn();

jest.mock('googleapis', () => ({
  google: {
    auth: { OAuth2: class { setCredentials() {} } },
    gmail: () => ({ users: { messages: { send: (...args) => mockSend(...args) } } }),
  },
}));
jest.mock('@sentry/node', () => ({ captureException: (...args) => mockCapture(...args) }));

const { sendPasswordResetEmail, sendTestEmail } = require('../lib/email');

const TO = 'friend@example.com';

/** What googleapis throws when the refresh token is expired or revoked. */
function invalidGrantError() {
  const err = new Error('invalid_grant');
  err.response = { status: 400, data: { error: 'invalid_grant', error_description: 'Bad Request' } };
  return err;
}

beforeEach(() => {
  mockSend.mockReset();
  mockCapture.mockReset();
  process.env.GMAIL_USER = 'sender@test.local';
  process.env.GMAIL_REFRESH_TOKEN = 'test-token';
});

afterEach(() => {
  delete process.env.GMAIL_USER;
  delete process.env.GMAIL_REFRESH_TOKEN;
});

test('a dead refresh token throws a fix-it message and reports once to Sentry', async () => {
  mockSend.mockRejectedValue(invalidGrantError());

  const err = await sendPasswordResetEmail(TO, 'tok123').catch((e) => e);
  expect(err.message).toMatch(/expired or revoked/);
  expect(err.message).toContain('server/scripts/gmail-token.js');
  expect(err.message).toContain('GMAIL_REFRESH_TOKEN');
  expect(err.cause.message).toBe('invalid_grant');

  expect(mockCapture).toHaveBeenCalledTimes(1);
  const [reported, context] = mockCapture.mock.calls[0];
  expect(reported).toBe(err);
  expect(context.fingerprint).toEqual(['gmail-send', 'invalid_grant']);
  expect(context.tags).toEqual({ area: 'email', email_failure: 'invalid_grant' });
});

test('the recipient address never goes to Sentry', async () => {
  mockSend.mockRejectedValue(invalidGrantError());
  await sendPasswordResetEmail(TO, 'tok123').catch(() => {});

  const [reported, context] = mockCapture.mock.calls[0];
  expect(reported.message).not.toContain(TO);
  expect(JSON.stringify(context)).not.toContain(TO);
});

test('the admin test-email check surfaces the same fix-it message', async () => {
  mockSend.mockRejectedValue(invalidGrantError());
  await expect(sendTestEmail(TO)).rejects.toThrow(/gmail-token\.js/);
});

test('other Gmail errors keep their message and group by their own cause', async () => {
  const err = new Error('Invalid To header');
  err.response = { status: 400, data: { error: 'invalidArgument' } };
  mockSend.mockRejectedValue(err);

  await expect(sendPasswordResetEmail(TO, 'tok123')).rejects.toThrow('Gmail send failed: Invalid To header');
  expect(mockCapture.mock.calls[0][1].fingerprint).toEqual(['gmail-send', 'invalidArgument']);
});

test('a successful send reports nothing', async () => {
  mockSend.mockResolvedValue({ data: { id: 'm1' } });
  await sendPasswordResetEmail(TO, 'tok123');
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockCapture).not.toHaveBeenCalled();
});

test('with no credentials, nothing is sent or reported', async () => {
  delete process.env.GMAIL_REFRESH_TOKEN;
  await sendPasswordResetEmail(TO, 'tok123');
  expect(mockSend).not.toHaveBeenCalled();
  expect(mockCapture).not.toHaveBeenCalled();
});
