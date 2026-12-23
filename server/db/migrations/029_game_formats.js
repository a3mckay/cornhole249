/**
 * Migration 029: more ways to play stored games (GAME_CREATOR_PLAN.md §2.2).
 *
 * - game_participants.is_draw: 1 for everyone who shared first place. A loss is
 *   now "played, didn't win and didn't draw". Always 0 in Cornhole, Pool and
 *   Euchre, which can't end level.
 * - games: allows 'team' (sides of any size), and for two-sided stored games
 *   records each side's score, who won (0 = draw) and each side's named team.
 *   That is the whole result when a game is logged by team name alone.
 * - league_teams / league_team_members: named teams and their optional rosters.
 *   Teams with games are archived, never deleted.
 * - game_rounds: round-by-round scores, owned by a side, or by a player in a
 *   free-for-all.
 *
 * Additive: no existing column or row changes.
 */

const { sql } = require('kysely');

async function up(db) {
  await sql`
    CREATE TABLE IF NOT EXISTS league_teams (
      id SERIAL PRIMARY KEY,
      league_id INTEGER NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      archived_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `.execute(db);
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_league_teams_name ON league_teams (league_id, LOWER(name))`.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS league_team_members (
      team_id INTEGER NOT NULL REFERENCES league_teams(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (team_id, user_id)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_league_team_members_user ON league_team_members (user_id)`.execute(db);

  await sql`ALTER TABLE games DROP CONSTRAINT IF EXISTS games_game_type_check`.execute(db);
  await sql`
    ALTER TABLE games ADD CONSTRAINT games_game_type_check
    CHECK (game_type IN ('1v1', '2v2', 'cutthroat', 'ffa', 'team'))
  `.execute(db);
  await sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS team1_score INTEGER`.execute(db);
  await sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS team2_score INTEGER`.execute(db);
  await sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS winner_team INTEGER CHECK (winner_team IN (0, 1, 2))`.execute(db);
  await sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS team1_id INTEGER REFERENCES league_teams(id)`.execute(db);
  await sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS team2_id INTEGER REFERENCES league_teams(id)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_games_team1 ON games (team1_id) WHERE team1_id IS NOT NULL`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_games_team2 ON games (team2_id) WHERE team2_id IS NOT NULL`.execute(db);

  await sql`ALTER TABLE game_participants ADD COLUMN IF NOT EXISTS is_draw INTEGER NOT NULL DEFAULT 0`.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS game_rounds (
      id SERIAL PRIMARY KEY,
      game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
      round_no INTEGER NOT NULL,
      team INTEGER NOT NULL CHECK (team IN (1, 2)),
      user_id INTEGER REFERENCES users(id),
      score INTEGER NOT NULL
    )
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_game_rounds_owner
    ON game_rounds (game_id, round_no, team, COALESCE(user_id, 0))
  `.execute(db);
}

module.exports = { up };
