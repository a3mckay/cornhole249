#!/usr/bin/env node
/**
 * Mint a new GMAIL_REFRESH_TOKEN for outbound email (password resets, join
 * requests, digests). Run it when email fails with `invalid_grant`.
 *
 * Run on your own computer — it signs you in to Google in your browser:
 *
 *   GOOGLE_CLIENT_ID=… GOOGLE_CLIENT_SECRET=… GMAIL_USER=… node server/scripts/gmail-token.js
 *
 * (Or put those in a local .env.) Use the same values as in Railway.
 *
 * One-time setup: the OAuth client must allow this redirect URI. In Google
 * Cloud Console → APIs & Services → Credentials → the OAuth 2.0 Client ID,
 * add  http://localhost:3999/oauth2callback  to "Authorized redirect URIs".
 * (Set GMAIL_TOKEN_PORT to use another port.)
 *
 * Sign in as the GMAIL_USER account — the address the app sends from — not
 * your personal account. Then paste the printed token into GMAIL_REFRESH_TOKEN
 * on every Railway service that sends email, and check it with the admin
 * "Send test email" button.
 */
require('dotenv').config();
const http = require('http');
const crypto = require('crypto');
const { google } = require('googleapis');

const PORT = Number(process.env.GMAIL_TOKEN_PORT) || 3999;
const REDIRECT_URI = `http://localhost:${PORT}/oauth2callback`;
// gmail.send is all sendEmail needs; openid+email only tell us which account signed in.
const SCOPES = ['https://www.googleapis.com/auth/gmail.send', 'openid', 'email'];

const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GMAIL_USER } = process.env;
if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
  console.error('Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (same values as in Railway).');
  process.exit(1);
}

const oauth2 = new google.auth.OAuth2(GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, REDIRECT_URI);
const state = crypto.randomBytes(16).toString('hex');
const authUrl = oauth2.generateAuthUrl({
  access_type: 'offline', // ask for a refresh token
  prompt: 'consent',      // and get one even if this account approved the app before
  scope: SCOPES,
  state,
  ...(GMAIL_USER ? { login_hint: GMAIL_USER } : {}),
});

/** Email address in an ID token straight from Google's token endpoint. */
function emailFromIdToken(idToken) {
  try {
    return JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString('utf8')).email || null;
  } catch (_) {
    return null;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, REDIRECT_URI);
  if (url.pathname !== '/oauth2callback') {
    res.writeHead(404).end();
    return;
  }
  const reply = (status, text) => res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(text);

  if (url.searchParams.get('state') !== state) {
    reply(400, 'This sign-in did not come from this script run. Use the URL printed in your terminal.');
    return;
  }
  const error = url.searchParams.get('error');
  if (error) {
    reply(400, `Google returned: ${error}. See your terminal.`);
    console.error(`\nGoogle returned "${error}" — nothing was changed.`);
    process.exitCode = 1;
    server.close();
    return;
  }

  try {
    const { tokens } = await oauth2.getToken(url.searchParams.get('code'));
    if (!tokens.refresh_token) {
      reply(500, 'Google sent no refresh token. See your terminal.');
      console.error('\nGoogle sent no refresh token. Remove the app at https://myaccount.google.com/permissions for that account and run this again.');
      process.exitCode = 1;
      return;
    }

    const who = tokens.id_token ? emailFromIdToken(tokens.id_token) : null;
    reply(200, 'Done. Go back to your terminal.');
    console.log(`\nSigned in as: ${who || '(unknown)'}`);
    if (GMAIL_USER && who && who.toLowerCase() !== GMAIL_USER.toLowerCase()) {
      console.warn(`WARNING: GMAIL_USER is ${GMAIL_USER}, but you signed in as ${who}.`);
      console.warn('Email would be sent from the wrong account. Run this again and sign in as GMAIL_USER.');
      process.exitCode = 1;
      return;
    }
    console.log('\nNew GMAIL_REFRESH_TOKEN (keep it secret):\n');
    console.log(tokens.refresh_token);
    console.log('\nSet it on every Railway service that sends email, then use the admin "Send test email" button.');
  } catch (e) {
    reply(500, 'Token exchange failed. See your terminal.');
    console.error('\nToken exchange failed:', e.response?.data || e.message);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Sign in${GMAIL_USER ? ` as ${GMAIL_USER}` : ' as the account the app sends from'} at:\n\n${authUrl}\n`);
  console.log(`Waiting for Google to redirect to ${REDIRECT_URI} …`);
});
