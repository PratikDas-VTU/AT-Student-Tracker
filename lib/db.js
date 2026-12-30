'use strict';

/**
 * Optional PostgreSQL persistence layer.
 * Active whenever DATABASE_URL is configured (e.g. Neon, Supabase, Render Postgres).
 * Keeps roster, config, snapshots, and history safe across cloud redeploys and restarts.
 */

let pgPool = null;
let enabled = false;

function isEnabled() {
  return enabled;
}

function shouldUseSsl(connectionString) {
  const lower = String(connectionString || '').toLowerCase();
  if (lower.includes('sslmode=disable')) return false;
  if (lower.includes('localhost') || lower.includes('127.0.0.1')) return false;
  return true;
}

async function init() {
  const connectionString = (process.env.DATABASE_URL || '').trim();
  if (!connectionString) {
    enabled = false;
    return false;
  }

  let Pool;
  try {
    ({ Pool } = require('pg'));
  } catch {
    throw new Error('DATABASE_URL is set, but package "pg" is not installed. Run npm install.');
  }

  pgPool = new Pool({
    connectionString,
    ssl: shouldUseSsl(connectionString) ? { rejectUnauthorized: false } : false,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
  });

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS app_state (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS roster (
      username_key TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      name TEXT NOT NULL,
      roll_no TEXT NOT NULL DEFAULT '',
      section TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Enable RLS so tables in Supabase's public schema are locked down from Data API access
  // while our backend server Postgres role continues operating normally.
  await pgPool.query(`ALTER TABLE app_state ENABLE ROW LEVEL SECURITY;`);
  await pgPool.query(`ALTER TABLE roster ENABLE ROW LEVEL SECURITY;`);
  await pgPool.query(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        REVOKE ALL ON TABLE app_state, roster FROM anon;
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        REVOKE ALL ON TABLE app_state, roster FROM authenticated;
      END IF;
    END $$;
  `);

  enabled = true;
  return true;
}

async function loadAll() {
  if (!enabled || !pgPool) return null;

  const [stateRes, rosterRes] = await Promise.all([
    pgPool.query('SELECT key, value FROM app_state'),
    pgPool.query('SELECT username_key, username, name, roll_no, section, notes FROM roster'),
  ]);

  const state = {};
  for (const row of stateRes.rows) {
    state[row.key] = row.value;
  }

  const roster = rosterRes.rows.map((r) => ({
    usernameKey: r.username_key,
    username: r.username,
    name: r.name,
    rollNo: r.roll_no || '',
    section: r.section || '',
    notes: r.notes || '',
  }));

  return { state, roster };
}

async function setState(key, value) {
  if (!enabled || !pgPool) return;
  await pgPool.query(
    `INSERT INTO app_state (key, value, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key)
     DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(value)]
  );
}

async function deleteState(key) {
  if (!enabled || !pgPool) return;
  await pgPool.query('DELETE FROM app_state WHERE key = $1', [key]);
}

async function replaceRoster(entries) {
  if (!enabled || !pgPool) return;
  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM roster');
    for (const r of entries) {
      await client.query(
        `INSERT INTO roster (username_key, username, name, roll_no, section, notes, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
        [r.usernameKey, r.username, r.name, r.rollNo || '', r.section || '', r.notes || '']
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function close() {
  if (pgPool) {
    await pgPool.end().catch(() => {});
    pgPool = null;
    enabled = false;
  }
}

module.exports = {
  isEnabled,
  init,
  loadAll,
  setState,
  deleteState,
  replaceRoster,
  close,
};
