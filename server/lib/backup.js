/**
 * Daily Postgres backup — dumps all tables to a gzipped JSON file on the
 * Railway persistent volume at /data/backups/ (or BACKUP_DIR env var).
 *
 * Uses the pg Pool directly (not Kysely) so it can open/close its own
 * connection without interfering with the app pool.
 *
 * Schedule: registered in server/index.js via node-cron (production only).
 * Rotation: keeps the most recent MAX_BACKUPS files, deletes older ones.
 *
 * Restore:
 *   const raw = gunzipSync(fs.readFileSync('cornhole249_2026-06-01T03-00.json.gz'));
 *   const { tables } = JSON.parse(raw);
 *   // then INSERT INTO each table from tables[tableName]
 */

const { Pool } = require('pg');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const { promisify } = require('util');
const crypto = require('crypto');

const gzip = promisify(zlib.gzip);

// Encrypt with AES-256-GCM. Key must be 64 hex chars (32 bytes) via BACKUP_ENCRYPTION_KEY.
// Output format: 12-byte IV || 16-byte auth tag || ciphertext
function encryptBuffer(buf, keyHex) {
  const key = Buffer.from(keyHex, 'hex');
  if (key.length !== 32) throw new Error('BACKUP_ENCRYPTION_KEY must be 64 hex characters (32 bytes)');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(buf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]);
}

const BACKUP_DIR = process.env.BACKUP_DIR || '/data/backups';
const MAX_BACKUPS = 7;

// Tables in dependency order (parents before children) so a restore can INSERT in order.
const TABLES = [
  'leagues',
  'users',
  'league_memberships',
  'venues',
  'join_codes',
  'join_requests',
  'plan_override_audit',
  'tournaments',
  'tournament_matches',
  'matches',
  'league_teams',        // before games: a game points at its named teams
  'league_team_members',
  'games',
  'game_participants',
  'game_stats',
  'game_rounds',
  'pending_game_submissions',
  'comments',
  'trash_talk',
  'achievements',
  'user_sport_ratings',
  'kv_store',
];

// Public tables deliberately left out: login sessions are short-lived and hold
// session secrets, and _migrations is rebuilt by running migrations on restore.
// Any other table that isn't in TABLES is still backed up (appended at the end)
// so a new table can't silently go missing from backups.
const EXCLUDED_TABLES = ['session', '_migrations'];

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

// Primary key columns for each public table, in key order. Not every table has
// an `id` column (join_codes is keyed by `code`, user_sport_ratings by
// (user_id, sport)), so ORDER BY id would fail for those.
async function getPrimaryKeys(pool) {
  const { rows } = await pool.query(`
    SELECT tc.table_name, kcu.column_name
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON kcu.constraint_name = tc.constraint_name
     AND kcu.table_schema = tc.table_schema
     AND kcu.table_name = tc.table_name
    WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = 'public'
    ORDER BY tc.table_name, kcu.ordinal_position
  `);
  const keys = {};
  for (const { table_name, column_name } of rows) {
    (keys[table_name] ||= []).push(column_name);
  }
  return keys;
}

async function getPublicTables(pool) {
  const { rows } = await pool.query(`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name
  `);
  return rows.map((r) => r.table_name);
}

/**
 * Read every table into { tables, skipped }. A table that can't be read is
 * recorded in `skipped` (with the reason) instead of failing the whole backup.
 */
async function dumpTables(pool) {
  const [existing, primaryKeys] = await Promise.all([getPublicTables(pool), getPrimaryKeys(pool)]);
  const existingSet = new Set(existing);
  const extra = existing.filter((t) => !TABLES.includes(t) && !EXCLUDED_TABLES.includes(t));
  if (extra.length) {
    console.warn(`[Backup] Tables not in the backup order list, appended at the end: ${extra.join(', ')}`);
  }

  const tables = {};
  const skipped = [];
  for (const table of [...TABLES, ...extra]) {
    if (!existingSet.has(table)) {
      // Table may not exist in a migration-in-progress state.
      skipped.push({ table, reason: 'table does not exist' });
      tables[table] = [];
      continue;
    }
    const keyCols = primaryKeys[table] || [];
    const orderBy = keyCols.length ? ` ORDER BY ${keyCols.map(quoteIdent).join(', ')}` : '';
    try {
      const { rows } = await pool.query(`SELECT * FROM ${quoteIdent(table)}${orderBy}`);
      tables[table] = rows;
    } catch (e) {
      skipped.push({ table, reason: e.message });
      tables[table] = [];
    }
  }

  for (const { table, reason } of skipped) {
    console.warn(`[Backup] Skipping table "${table}": ${reason}`);
  }
  return { tables, skipped };
}

async function runBackup() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL not set — cannot back up');
  }

  const start = Date.now();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });

  try {
    const { tables, skipped } = await dumpTables(pool);
    const dump = {
      version: 1,
      timestamp: new Date().toISOString(),
      tables,
      skipped,
    };

    // Ensure backup directory exists
    fs.mkdirSync(BACKUP_DIR, { recursive: true });

    const encKey = process.env.BACKUP_ENCRYPTION_KEY;
    if (!encKey) {
      console.warn('[Backup] WARNING: BACKUP_ENCRYPTION_KEY not set — backup will be unencrypted. Set a 64-char hex key to enable encryption.');
    }

    // Filename: cornhole249_2026-06-01T03-00-00.json.gz[.enc]
    const ts = new Date().toISOString().replace(/:/g, '-').replace(/\..+$/, '');
    const ext = encKey ? '.json.gz.enc' : '.json.gz';
    const filename = `cornhole249_${ts}${ext}`;
    const filepath = path.join(BACKUP_DIR, filename);

    const compressed = await gzip(JSON.stringify(dump));
    const output = encKey ? encryptBuffer(compressed, encKey) : compressed;
    fs.writeFileSync(filepath, output);

    // Rotate: keep only MAX_BACKUPS most-recent files
    const existing = fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => f.startsWith('cornhole249_') && (f.endsWith('.json.gz') || f.endsWith('.json.gz.enc')))
      .map((f) => ({ name: f, mtime: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);

    for (const old of existing.slice(MAX_BACKUPS)) {
      fs.unlinkSync(path.join(BACKUP_DIR, old.name));
      console.log(`[Backup] Rotated out: ${old.name}`);
    }

    const totalRows = Object.values(dump.tables).reduce((n, rows) => n + rows.length, 0);
    const sizeKb = Math.round(compressed.length / 1024);
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    const skippedNote = skipped.length ? ` (${skipped.length} table(s) skipped: ${skipped.map((s) => s.table).join(', ')})` : '';
    console.log(`[Backup] ✓ ${filename} — ${totalRows} rows, ${sizeKb} KB, ${elapsed}s${skippedNote}`);

    return { ok: true, filename, rows: totalRows, sizeKb, skipped: skipped.map((s) => s.table) };
  } finally {
    await pool.end();
  }
}

module.exports = { runBackup, dumpTables, TABLES, EXCLUDED_TABLES, BACKUP_DIR };
