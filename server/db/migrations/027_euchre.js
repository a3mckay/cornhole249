/**
 * Migration 027: Euchre (sport #3). See EUCHRE_PLAN.md §2.2.
 *
 * - game_participants.loners / .euchres — per-TEAM counts for a euchre game
 *   (lone hands made, and times the team euchred the callers), written on both
 *   partners' rows exactly like `score`. Team-owned, so an edit that flips the
 *   winner can't strand them on the wrong side (the pool balls_remaining bug).
 *   NULL for every cornhole/pool row and for "not recorded".
 * - leagues.house_rules_json — the euchre house rules an admin has ticked
 *   (e.g. {"stick_the_dealer": true}); shown on that league's rules page.
 *   JSONB like theme_json / custom_rules_json.
 * - pending_game_submissions.extras_json — carries the first team's loner /
 *   euchre counts through "both teams submit" verification so they aren't lost
 *   when the second submission creates the game.
 *
 * leagues.sport already allows 'euchre' (migration 019's CHECK list) and
 * game_type '2v2' already exists, so no constraint changes are needed.
 *
 * Additive only — nullable columns, IF NOT EXISTS, nothing existing touched.
 */

const { sql } = require('kysely');

async function up(db) {
  await sql`ALTER TABLE game_participants ADD COLUMN IF NOT EXISTS loners INTEGER`.execute(db);
  await sql`ALTER TABLE game_participants ADD COLUMN IF NOT EXISTS euchres INTEGER`.execute(db);

  // Counts are never negative (NULL = cornhole/pool or not recorded).
  await sql`ALTER TABLE game_participants DROP CONSTRAINT IF EXISTS game_participants_euchre_counts_check`.execute(db);
  await sql`
    ALTER TABLE game_participants
    ADD CONSTRAINT game_participants_euchre_counts_check
    CHECK ((loners IS NULL OR loners >= 0) AND (euchres IS NULL OR euchres >= 0))
  `.execute(db);

  await sql`ALTER TABLE leagues ADD COLUMN IF NOT EXISTS house_rules_json JSONB`.execute(db);
  await sql`ALTER TABLE pending_game_submissions ADD COLUMN IF NOT EXISTS extras_json TEXT`.execute(db);
}

module.exports = { up };
