// Shared test fixtures for route tests.
// Returns a Kysely instance backed by an in-memory better-sqlite3 database.
// `rawDb` is the underlying better-sqlite3 instance, used for sync setup/cleanup.

const Database = require('better-sqlite3');
const { Kysely, SqliteDialect } = require('kysely');

let _rawDb = null;
let _db = null;

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS leagues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    slug TEXT UNIQUE NOT NULL,
    owner_user_id INTEGER,
    plan TEXT NOT NULL DEFAULT 'free',
    plan_override TEXT,
    plan_override_reason TEXT,
    is_public INTEGER NOT NULL DEFAULT 1,
    rules TEXT NOT NULL DEFAULT 'hamilton',
    custom_rules_json TEXT,
    theme_json TEXT,
    tagline TEXT,
    invite_token TEXT,
    invite_token_expires_at TEXT,
    expires_at TEXT,
    pass_warning_sent_at TEXT,
    use_case TEXT,
    grace_period_ends_at TEXT,
    stripe_subscription_id TEXT,
    stripe_price_id TEXT,
    stripe_current_period_end TEXT,
    -- migration 014: anniversary triggers
    weekend_pass_purchased_at TEXT,
    pass_anniversary_sent_at TEXT,
    stripe_subscription_started_at TEXT,
    pro_recap_sent_year INTEGER,
    -- migration 015: league controls
    score_submit_policy TEXT NOT NULL DEFAULT 'all_members',
    tournament_create_policy TEXT NOT NULL DEFAULT 'admins_only',
    score_submit_allowed_ids TEXT NOT NULL DEFAULT '[]',
    tournament_create_allowed_ids TEXT NOT NULL DEFAULT '[]',
    score_verify_mode TEXT NOT NULL DEFAULT 'immediate',
    -- migration 016: league short code
    short_code TEXT UNIQUE,
    -- migration 019: multi-sport foundation
    sport TEXT NOT NULL DEFAULT 'cornhole',
    -- migration 021: per-league race-to-N target (NULL = off)
    race_to_target INTEGER,
    -- migration 027: euchre house rules
    house_rules_json TEXT,
    -- migration 028: a stored game's league settings
    sport_settings_json TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  INSERT OR IGNORE INTO leagues (id, slug, name, plan) VALUES (1, 'cornhole249', 'Cornhole249', 'pro');

  CREATE TABLE IF NOT EXISTS league_memberships (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    league_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    role TEXT NOT NULL DEFAULT 'player',
    joined_at TEXT NOT NULL DEFAULT (datetime('now')),
    frozen_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(league_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS plan_override_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    league_id INTEGER NOT NULL,
    changed_by_user_id INTEGER,
    from_plan TEXT,
    to_plan TEXT,
    reason TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    display_name TEXT NOT NULL,
    nickname TEXT,
    avatar_url TEXT,
    is_admin INTEGER NOT NULL DEFAULT 0,
    elo_rating REAL NOT NULL DEFAULT 1000,
    ref_token TEXT,
    pin TEXT,
    referred_by_user_id INTEGER,
    handedness TEXT,
    email TEXT UNIQUE,
    password_hash TEXT,
    email_verified_at TEXT,
    email_verify_token TEXT,
    email_verify_token_expires_at TEXT,
    password_reset_token TEXT,
    password_reset_expires_at TEXT,
    google_id TEXT UNIQUE,
    google_email TEXT,
    -- migration 006: Stripe billing
    stripe_customer_id TEXT,
    -- migration 012: digest opt-out
    digest_unsubscribed_at TEXT,
    -- migration 013: Venue Plan
    venue_plan TEXT,
    venue_stripe_subscription_id TEXT,
    venue_stripe_period_end TEXT,
    -- migration 024: stub player claim
    claim_token TEXT,
    claim_token_expires_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS venues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    lat REAL,
    lng REAL,
    league_id INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS games (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_type TEXT NOT NULL,
    played_at TEXT NOT NULL,
    season INTEGER NOT NULL,
    venue_id INTEGER,
    weather_json TEXT,
    submitted_by_user_id INTEGER,
    tournament_match_id INTEGER,
    league_id INTEGER NOT NULL DEFAULT 1,
    -- migration 015: score verification status
    status TEXT NOT NULL DEFAULT 'official',
    -- migration 020: pool game variants (NULL for cornhole games)
    game_variant TEXT,
    eight_ball_end_condition TEXT,
    -- migration 023: match/series this game belongs to (NULL = standalone)
    match_id INTEGER,
    -- migration 028: what a stored game was logged under
    sport_version INTEGER,
    sport_settings_json TEXT,
    -- migration 029: a two-sided stored game's result (winner_team 0 = draw)
    team1_score INTEGER,
    team2_score INTEGER,
    winner_team INTEGER CHECK (winner_team IN (0, 1, 2)),
    team1_id INTEGER REFERENCES league_teams(id),
    team2_id INTEGER REFERENCES league_teams(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  -- migration 029: named teams, optional rosters, round-by-round scores
  CREATE TABLE IF NOT EXISTS league_teams (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    league_id INTEGER NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_by_user_id INTEGER,
    archived_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_league_teams_name ON league_teams (league_id, LOWER(name));
  CREATE TABLE IF NOT EXISTS league_team_members (
    team_id INTEGER NOT NULL REFERENCES league_teams(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL,
    PRIMARY KEY (team_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS game_rounds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    round_no INTEGER NOT NULL,
    team INTEGER NOT NULL,
    user_id INTEGER,
    score INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_game_rounds_owner
    ON game_rounds (game_id, round_no, team, COALESCE(user_id, 0));
  -- migration 028: games stored in the database + their per-game stats
  CREATE TABLE IF NOT EXISTS sports (
    key TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'private',
    created_by_user_id INTEGER,
    definition_json TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    review_notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS game_stats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    team INTEGER NOT NULL,
    user_id INTEGER,
    stat_key TEXT NOT NULL,
    value INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_game_stats_owner
    ON game_stats (game_id, team, COALESCE(user_id, 0), stat_key);
  CREATE TABLE IF NOT EXISTS game_participants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    team INTEGER NOT NULL,
    score INTEGER NOT NULL DEFAULT 0,
    is_winner INTEGER NOT NULL DEFAULT 0,
    -- migration 020: balls left on table for loser (pool ELO margin)
    balls_remaining INTEGER,
    -- migration 025: cutthroat finish order (1=winner, 2=runner-up, 3=last);
    -- 028 widens it to 1..12 for free-for-all games
    placement INTEGER,
    -- migration 027: euchre per-team counts (NULL off-euchre / not recorded)
    loners INTEGER,
    euchres INTEGER,
    -- migration 029: shared first place (stored games only)
    is_draw INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id INTEGER,
    user_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    league_id INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS trash_talk (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    league_id INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS achievements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    achievement_key TEXT NOT NULL,
    league_id INTEGER NOT NULL DEFAULT 1,
    earned_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, achievement_key, league_id)
  );
  CREATE TABLE IF NOT EXISTS matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    league_id INTEGER NOT NULL,
    season INTEGER NOT NULL,
    venue_id INTEGER,
    game_type TEXT NOT NULL,
    game_variant TEXT,
    side1_player_ids TEXT NOT NULL DEFAULT '[]',
    side2_player_ids TEXT NOT NULL DEFAULT '[]',
    target_wins INTEGER NOT NULL,
    format_label TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    winner_side INTEGER,
    created_by_user_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at TEXT
  );
  CREATE TABLE IF NOT EXISTS pending_game_submissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    league_id INTEGER NOT NULL,
    submitter_user_id INTEGER NOT NULL,
    submitter_team INTEGER NOT NULL,
    game_type TEXT NOT NULL,
    played_at TEXT NOT NULL,
    season INTEGER NOT NULL,
    venue_id INTEGER,
    team1_player_ids TEXT NOT NULL DEFAULT '[]',
    team2_player_ids TEXT NOT NULL DEFAULT '[]',
    team1_score INTEGER NOT NULL,
    team2_score INTEGER NOT NULL,
    -- migration 027: first submitter's euchre counts
    extras_json TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS tournaments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    format TEXT NOT NULL,
    game_type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    season INTEGER NOT NULL,
    league_id INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS tournament_matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tournament_id INTEGER NOT NULL,
    round INTEGER NOT NULL,
    match_number INTEGER NOT NULL,
    team1_player_ids TEXT NOT NULL DEFAULT '[]',
    team2_player_ids TEXT NOT NULL DEFAULT '[]',
    winner_team INTEGER,
    score_team1 INTEGER,
    score_team2 INTEGER,
    played_at TEXT,
    next_match_id INTEGER,
    game_id INTEGER
  );
  CREATE TABLE IF NOT EXISTS join_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT UNIQUE NOT NULL,
    created_by INTEGER,
    used_at TEXT,
    used_by INTEGER,
    league_id INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS join_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    league_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    message TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    reviewed_at TEXT,
    reviewed_by INTEGER
  );
  CREATE TABLE IF NOT EXISTS kv_store (
    key TEXT PRIMARY KEY,
    value TEXT
  );
  CREATE TABLE IF NOT EXISTS user_sport_ratings (
    user_id INTEGER NOT NULL,
    sport TEXT NOT NULL,
    rating REAL NOT NULL DEFAULT 1000,
    PRIMARY KEY (user_id, sport)
  );
`;

function getRawDb() {
  if (!_rawDb) {
    _rawDb = new Database(':memory:');
    _rawDb.pragma('journal_mode = WAL');
    _rawDb.pragma('foreign_keys = ON');
    _rawDb.exec(SCHEMA_SQL);
  }
  return _rawDb;
}

function getTestDb() {
  if (!_db) {
    _db = new Kysely({ dialect: new SqliteDialect({ database: getRawDb() }) });
  }
  return _db;
}

// Put a stored game (default: Cribbage, as migration 028 does) in a test DB and
// load it into the server's registry.
async function installStoredGame(rawDb, db, def = require('../lib/games/cribbage'), status = 'public') {
  rawDb.prepare('INSERT OR REPLACE INTO sports (key, name, status, definition_json) VALUES (?, ?, ?, ?)')
    .run(def.key, def.name, status, JSON.stringify(def));
  await require('../lib/storedGames').loadStoredGames(db);
}

// Synchronous helper — uses the raw better-sqlite3 API for test data setup.
function createUser(overrides = {}) {
  const rawDb = getRawDb();
  const result = rawDb.prepare(
    `INSERT INTO users (display_name, nickname, avatar_url, is_admin, elo_rating) VALUES (?, ?, ?, ?, ?)`
  ).run(
    overrides.display_name || 'TestUser',
    overrides.nickname || 'Tester',
    overrides.avatar_url || 'https://example.com/avatar.svg',
    overrides.is_admin !== undefined ? overrides.is_admin : 0,
    overrides.elo_rating || 1000
  );
  return rawDb.prepare(`SELECT * FROM users WHERE id = ?`).get(result.lastInsertRowid);
}

function createGame(overrides = {}) {
  const rawDb = getRawDb();
  const result = rawDb.prepare(
    `INSERT INTO games (game_type, played_at, season, venue_id, weather_json, submitted_by_user_id, league_id) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    overrides.game_type || '1v1',
    overrides.played_at || new Date().toISOString(),
    overrides.season || 2025,
    overrides.venue_id || null,
    overrides.weather_json || null,
    overrides.submitted_by_user_id || 1,
    overrides.league_id || 1
  );
  return rawDb.prepare(`SELECT * FROM games WHERE id = ?`).get(result.lastInsertRowid);
}

function addLeagueMember(userId, leagueId = 1, role = 'player') {
  const rawDb = getRawDb();
  rawDb.prepare(
    `INSERT OR IGNORE INTO league_memberships (league_id, user_id, role) VALUES (?, ?, ?)`
  ).run(leagueId, userId, role);
}

function createParticipants(gameId, team1Users, team2Users, team1Score, team2Score) {
  const rawDb = getRawDb();
  const team1Won = team1Score > team2Score;
  for (const user of team1Users) {
    rawDb.prepare(
      `INSERT INTO game_participants (game_id, user_id, team, score, is_winner) VALUES (?, ?, 1, ?, ?)`
    ).run(gameId, user.id, team1Score, team1Won ? 1 : 0);
  }
  for (const user of team2Users) {
    rawDb.prepare(
      `INSERT INTO game_participants (game_id, user_id, team, score, is_winner) VALUES (?, ?, 2, ?, ?)`
    ).run(gameId, user.id, team2Score, team1Won ? 0 : 1);
  }
}

module.exports = { getRawDb, getTestDb, createUser, createGame, createParticipants, addLeagueMember, installStoredGame, SCHEMA_SQL };
