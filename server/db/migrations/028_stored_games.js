/**
 * Migration 028: games stored in the database (GAME_CREATOR_PLAN.md §2.2).
 *
 * - sports: one row per stored game. `key` never changes, because leagues and
 *   ratings point at it. Cornhole, Pool and Euchre stay in code (lib/sports.js).
 * - leagues.sport_settings_json: the settings a league picked (formats, length).
 * - leagues_sport_check is dropped: it listed six fixed names. The server now
 *   checks new leagues against the live games instead.
 * - games: allows 'ffa' (free-for-all), and records the definition version and
 *   scoring settings each game was played under, so later changes can't
 *   reinterpret it.
 * - game_participants.placement: 1..12 instead of 1..3.
 * - game_stats: one row per stat per game, owned by a player (user_id) or by a
 *   whole team (user_id NULL). Special results such as skunks live here too.
 *
 * Additive: no existing column or row changes. Ends by adding Cribbage.
 */

const { sql } = require('kysely');
const cribbage = require('../../lib/games/cribbage');

async function up(db) {
  await sql`
    CREATE TABLE IF NOT EXISTS sports (
      key TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'private' CHECK (status IN ('private', 'pending', 'held', 'public', 'blocked')),
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      definition_json JSONB NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      review_notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `.execute(db);

  await sql`ALTER TABLE leagues DROP CONSTRAINT IF EXISTS leagues_sport_check`.execute(db);
  await sql`ALTER TABLE leagues ADD COLUMN IF NOT EXISTS sport_settings_json JSONB`.execute(db);

  await sql`ALTER TABLE games DROP CONSTRAINT IF EXISTS games_game_type_check`.execute(db);
  await sql`
    ALTER TABLE games ADD CONSTRAINT games_game_type_check
    CHECK (game_type IN ('1v1', '2v2', 'cutthroat', 'ffa'))
  `.execute(db);
  await sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS sport_version INTEGER`.execute(db);
  await sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS sport_settings_json TEXT`.execute(db);

  await sql`ALTER TABLE game_participants DROP CONSTRAINT IF EXISTS game_participants_placement_check`.execute(db);
  await sql`
    ALTER TABLE game_participants ADD CONSTRAINT game_participants_placement_check
    CHECK (placement IS NULL OR placement BETWEEN 1 AND 12)
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS game_stats (
      id SERIAL PRIMARY KEY,
      game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
      team INTEGER NOT NULL CHECK (team IN (1, 2)),
      user_id INTEGER REFERENCES users(id),
      stat_key TEXT NOT NULL,
      value INTEGER NOT NULL
    )
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_game_stats_owner
    ON game_stats (game_id, team, COALESCE(user_id, 0), stat_key)
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_game_stats_user ON game_stats (user_id)`.execute(db);

  await sql`
    INSERT INTO sports (key, name, status, definition_json)
    VALUES (${cribbage.key}, ${cribbage.name}, 'public', ${JSON.stringify(cribbage)})
    ON CONFLICT (key) DO NOTHING
  `.execute(db);
}

module.exports = { up };
