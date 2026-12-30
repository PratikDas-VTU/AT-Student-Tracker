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

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS class_sessions (
      session_key TEXT PRIMARY KEY,
      session_date TEXT NOT NULL,
      wd_no TEXT NOT NULL DEFAULT '',
      slot_label TEXT NOT NULL DEFAULT '',
      in_class_slugs JSONB NOT NULL DEFAULT '[]'::jsonb,
      homework_slugs JSONB NOT NULL DEFAULT '[]'::jsonb,
      notes TEXT NOT NULL DEFAULT '',
      cancelled BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS attendance_records (
      session_key TEXT NOT NULL,
      username_key TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('P', 'A', 'OD')),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (session_key, username_key)
    );
  `);

  // Enable RLS so tables in Supabase's public schema are locked down from Data API access
  // while our backend server Postgres role continues operating normally.
  await pgPool.query(`ALTER TABLE app_state ENABLE ROW LEVEL SECURITY;`);
  await pgPool.query(`ALTER TABLE roster ENABLE ROW LEVEL SECURITY;`);
  await pgPool.query(`ALTER TABLE class_sessions ENABLE ROW LEVEL SECURITY;`);
  await pgPool.query(`ALTER TABLE attendance_records ENABLE ROW LEVEL SECURITY;`);
  await pgPool.query(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        REVOKE ALL ON TABLE app_state, roster, class_sessions, attendance_records FROM anon;
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        REVOKE ALL ON TABLE app_state, roster, class_sessions, attendance_records FROM authenticated;
      END IF;
    END $$;
  `);

  enabled = true;
  return true;
}

async function loadAll() {
  if (!enabled || !pgPool) return null;

  const [stateRes, rosterRes, sessRes, attRes] = await Promise.all([
    pgPool.query('SELECT key, value FROM app_state'),
    pgPool.query('SELECT username_key, username, name, roll_no, section, notes FROM roster'),
    pgPool.query('SELECT session_key, session_date, wd_no, slot_label, in_class_slugs, homework_slugs, notes, cancelled FROM class_sessions'),
    pgPool.query('SELECT session_key, username_key, status FROM attendance_records'),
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

  const sessions = {};
  for (const s of sessRes.rows) {
    sessions[s.session_key] = {
      sessionKey: s.session_key,
      date: s.session_date,
      wdNo: s.wd_no || '',
      slotLabel: s.slot_label || '',
      inClassSlugs: Array.isArray(s.in_class_slugs) ? s.in_class_slugs : [],
      homeworkSlugs: Array.isArray(s.homework_slugs) ? s.homework_slugs : [],
      notes: s.notes || '',
      cancelled: Boolean(s.cancelled),
    };
  }

  const attendance = {};
  for (const a of attRes.rows) {
    if (!attendance[a.session_key]) attendance[a.session_key] = {};
    attendance[a.session_key][a.username_key] = a.status;
  }

  return { state, roster, sessions, attendance };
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

async function upsertSession(sess) {
  if (!enabled || !pgPool) return;
  await pgPool.query(
    `INSERT INTO class_sessions (session_key, session_date, wd_no, slot_label, in_class_slugs, homework_slugs, notes, cancelled, updated_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, NOW())
     ON CONFLICT (session_key)
     DO UPDATE SET
       session_date = EXCLUDED.session_date,
       wd_no = EXCLUDED.wd_no,
       slot_label = EXCLUDED.slot_label,
       in_class_slugs = EXCLUDED.in_class_slugs,
       homework_slugs = EXCLUDED.homework_slugs,
       notes = EXCLUDED.notes,
       cancelled = EXCLUDED.cancelled,
       updated_at = NOW()`,
    [
      sess.sessionKey,
      sess.date,
      sess.wdNo || '',
      sess.slotLabel || '',
      JSON.stringify(sess.inClassSlugs || []),
      JSON.stringify(sess.homeworkSlugs || []),
      sess.notes || '',
      Boolean(sess.cancelled),
    ]
  );
}

async function saveSessionAttendance(sessionKey, recordsMap) {
  if (!enabled || !pgPool) return;
  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM attendance_records WHERE session_key = $1', [sessionKey]);
    for (const [usernameKey, status] of Object.entries(recordsMap || {})) {
      if (!['P', 'A', 'OD'].includes(status)) continue;
      await client.query(
        `INSERT INTO attendance_records (session_key, username_key, status, updated_at)
         VALUES ($1, $2, $3, NOW())`,
        [sessionKey, usernameKey, status]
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
  upsertSession,
  saveSessionAttendance,
  close,
};
