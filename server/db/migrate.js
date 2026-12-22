/**
 * Migration runner.
 *
 * Tracks applied migrations in a `_migrations` table (auto-created).
 * Reads pending migrations in numeric order, calls up(db) for each,
 * and records the name on success.
 *
 * Also runnable as a CLI script:
 *   node server/db/migrate.js
 */

const path = require('path');
const { sql } = require('kysely');

const MIGRATIONS = [
  { name: '001_initial_schema',                 file: './migrations/001_initial_schema' },
  { name: '002_league_model',                   file: './migrations/002_league_model' },
  { name: '003_achievements_unique_constraint', file: './migrations/003_achievements_unique_constraint' },
  { name: '004_leagues_columns',                file: './migrations/004_leagues_columns' },
  { name: '005_auth_upgrade',                   file: './migrations/005_auth_upgrade' },
  { name: '006_stripe_billing',                 file: './migrations/006_stripe_billing' },
  { name: '007_league_tagline',                 file: './migrations/007_league_tagline' },
  { name: '008_invite_tokens',                  file: './migrations/008_invite_tokens' },
  { name: '009_league_id_indexes',              file: './migrations/009_league_id_indexes' },
  { name: '010_pass_warning_sent_at',           file: './migrations/010_pass_warning_sent_at' },
  { name: '011_downgrade_grace',               file: './migrations/011_downgrade_grace' },
  { name: '012_digest_unsubscribed',           file: './migrations/012_digest_unsubscribed' },
  { name: '013_venue_plan',                    file: './migrations/013_venue_plan' },
  { name: '014_anniversary_triggers',          file: './migrations/014_anniversary_triggers' },
  { name: '015_league_controls',               file: './migrations/015_league_controls' },
  { name: '016_league_short_code',             file: './migrations/016_league_short_code' },
  { name: '017_missing_fk_indexes',            file: './migrations/017_missing_fk_indexes' },
  { name: '018_leagues_seq_fix',               file: './migrations/018_leagues_seq_fix' },
  { name: '019_league_sport',                  file: './migrations/019_league_sport' },
  { name: '020_pool_game_variants',            file: './migrations/020_pool_game_variants' },
  { name: '021_league_race_to_target',         file: './migrations/021_league_race_to_target' },
  { name: '022_user_sport_ratings',            file: './migrations/022_user_sport_ratings' },
  { name: '023_matches',                       file: './migrations/023_matches' },
  { name: '024_stub_player',                   file: './migrations/024_stub_player' },
  { name: '025_cutthroat_placement',           file: './migrations/025_cutthroat_placement' },
  { name: '026_comp_superadmin_leagues',       file: './migrations/026_comp_superadmin_leagues' },
  { name: '027_euchre',                        file: './migrations/027_euchre' },
  { name: '028_stored_games',                  file: './migrations/028_stored_games' },
  { name: '029_game_formats',                  file: './migrations/029_game_formats' },
];

async function run(db) {
  // Ensure the tracking table exists
  await sql`
    CREATE TABLE IF NOT EXISTS _migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `.execute(db);

  // Fetch already-applied migrations
  const { rows: applied } = await sql`SELECT name FROM _migrations`.execute(db);
  const appliedSet = new Set(applied.map((r) => r.name));

  for (const migration of MIGRATIONS) {
    if (appliedSet.has(migration.name)) continue;

    console.log(`[DB] Applying migration: ${migration.name}`);
    const { up } = require(migration.file);
    await up(db);

    await sql`INSERT INTO _migrations (name) VALUES (${migration.name})`.execute(db);
    console.log(`[DB] Applied: ${migration.name}`);
  }
}

module.exports = { run, MIGRATIONS };

// CLI entry point
if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../../.env') });
  const { getDb } = require('./index');
  run(getDb())
    .then(() => {
      console.log('[Migrate] Done');
      process.exit(0);
    })
    .catch((e) => {
      console.error('[Migrate] Failed:', e.message);
      process.exit(1);
    });
}
