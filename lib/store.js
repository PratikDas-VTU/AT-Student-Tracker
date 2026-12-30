'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');
const { rankTopPerformers } = require('./performance');
const calendar = require('./calendar');

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', 'data');

const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const ROSTER_PATH = path.join(DATA_DIR, 'roster.json');
const SNAPSHOT_PATH = path.join(DATA_DIR, 'snapshot.json');
const HISTORY_PATH = path.join(DATA_DIR, 'history.json');
const SESSIONS_PATH = path.join(DATA_DIR, 'sessions.json');
const ATTENDANCE_PATH = path.join(DATA_DIR, 'attendance.json');

const MAX_ACTIVITY_EVENTS = 300;
const MAX_SCORE_HISTORY = 120;

// In-memory write-through cache when Postgres (DATABASE_URL) is enabled
let dbActive = false;
let memConfig = null;
let memRoster = null;
let memSnapshot = null;
let memHistory = null;
let memSessions = null;
let memAttendance = null;
let writeChain = Promise.resolve();

function queueDbWrite(fn) {
  if (!dbActive) return;
  writeChain = writeChain.then(fn).catch((err) => {
    console.error('[db write error]', err.message || err);
  });
}

function getStorageMode() {
  return dbActive ? 'postgres' : 'local-json';
}

async function init() {
  const connected = await db.init();
  if (!connected) {
    dbActive = false;
    return { mode: 'local-json' };
  }

  dbActive = true;
  const loaded = await db.loadAll();
  memConfig = loaded?.state?.config || null;
  memRoster = Array.isArray(loaded?.roster) ? loaded.roster : [];
  memSnapshot = loaded?.state?.snapshot || null;
  memHistory = loaded?.state?.history || null;
  memSessions = loaded?.sessions && typeof loaded.sessions === 'object' ? loaded.sessions : {};
  memAttendance = loaded?.attendance && typeof loaded.attendance === 'object' ? loaded.attendance : {};

  // One-time seed from INITIAL_ROSTER if database roster is empty
  if (memRoster.length === 0) {
    const seed = String(process.env.INITIAL_ROSTER || '').trim();
    if (seed) {
      const entries = seed.split(/[\s,;]+/).map((s) => cleanHackerRankId(s)).filter(Boolean).map((username) => ({ username }));
      if (entries.length > 0) {
        saveRoster(entries);
      }
    }
  }

  // Ensure config row is persisted immediately
  loadConfig();
  await flush();
  return { mode: 'postgres', rosterCount: memRoster.length };
}

async function flush() {
  await writeChain;
}

async function close() {
  await flush();
  await db.close();
  dbActive = false;
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  ensureDataDir();
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function generateToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Still perform a dummy comparison against itself to avoid early return bias on equal length
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function normalizeUsername(value) {
  return String(value || '').trim().toLowerCase();
}

function sanitizeString(value, maxLen = 200) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

function sanitizeNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function sanitizeNullableNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function sanitizeAvatarUrl(url) {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (trimmed.startsWith('https://www.hackerrank.com/') || trimmed.startsWith('https://hrcdn.net/') || trimmed.startsWith('https://d1ce3iv5vajdy.cloudfront.net/')) {
    return trimmed.slice(0, 400);
  }
  return '';
}

function sanitizeContestSlug(slug) {
  const cleaned = String(slug || '').trim().toLowerCase();
  if (/^[a-z0-9][a-z0-9_-]{1,100}$/.test(cleaned)) {
    return cleaned;
  }
  return 'iii-dsa-avel-tech';
}

function extractTopic(challengeName) {
  const name = sanitizeString(challengeName, 200);
  const sepIndex = name.indexOf(' - ');
  if (sepIndex > 0 && sepIndex <= 40) {
    return name.slice(0, sepIndex).trim();
  }
  const colonIndex = name.indexOf(':');
  if (colonIndex > 0 && colonIndex <= 40) {
    return name.slice(0, colonIndex).trim();
  }
  return 'General';
}

function extractShortTitle(challengeName) {
  const name = sanitizeString(challengeName, 200);
  const sepIndex = name.indexOf(' - ');
  if (sepIndex > 0 && sepIndex <= 40) {
    return name.slice(sepIndex + 3).trim();
  }
  return name;
}

function normalizeTimestampMs(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw <= 0) return null;
    // HackerRank epoch timestamps are seconds (~1.79e9)
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  }
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : null;
}

function loadConfig() {
  if (!dbActive) ensureDataDir();
  const existing = dbActive ? memConfig : readJsonSafe(CONFIG_PATH, null);
  let dirty = false;

  const config = {
    contestSlug: sanitizeContestSlug(process.env.CONTEST_SLUG || existing?.contestSlug || 'iii-dsa-avel-tech'),
    adminKey: process.env.ADMIN_KEY || existing?.adminKey || '',
    ingestKey: process.env.INGEST_KEY || existing?.ingestKey || '',
    viewPin: process.env.VIEW_PIN !== undefined ? String(process.env.VIEW_PIN) : (existing?.viewPin || ''),
    activeWindowMinutes: sanitizeNumber(existing?.activeWindowMinutes, 15),
    idleWindowMinutes: sanitizeNumber(existing?.idleWindowMinutes, 30),
    requiredAttendancePct: sanitizeNumber(existing?.requiredAttendancePct, 75),
    publicUrl: sanitizeString(process.env.PUBLIC_URL || existing?.publicUrl || '', 300),
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAt: existing?.updatedAt || new Date().toISOString(),
  };

  if (!config.adminKey) {
    config.adminKey = generateToken(20);
    dirty = true;
  }
  if (!config.ingestKey) {
    config.ingestKey = generateToken(20);
    dirty = true;
  }
  if (!existing) {
    dirty = true;
  }

  config.activeWindowMinutes = Math.max(1, Math.min(180, Math.round(config.activeWindowMinutes)));
  config.idleWindowMinutes = Math.max(config.activeWindowMinutes, Math.min(1440, Math.round(config.idleWindowMinutes)));
  config.requiredAttendancePct = Math.max(1, Math.min(100, Math.round(config.requiredAttendancePct)));

  if (dirty) {
    const toSave = { ...config };
    if (process.env.VIEW_PIN !== undefined) {
      toSave.viewPin = existing?.viewPin || '';
    }
    if (process.env.ADMIN_KEY) {
      toSave.adminKey = existing?.adminKey || config.adminKey;
    }
    if (process.env.INGEST_KEY) {
      toSave.ingestKey = existing?.ingestKey || config.ingestKey;
    }
    if (dbActive) {
      memConfig = toSave;
      queueDbWrite(() => db.setState('config', toSave));
    } else {
      writeJsonAtomic(CONFIG_PATH, toSave);
    }
  }

  return config;
}

function updateConfig(patch) {
  const current = (dbActive ? memConfig : readJsonSafe(CONFIG_PATH, null)) || loadConfig();
  const next = { ...current };

  if (patch.contestSlug !== undefined) {
    next.contestSlug = sanitizeContestSlug(patch.contestSlug);
  }
  if (patch.viewPin !== undefined) {
    next.viewPin = sanitizeString(patch.viewPin, 64);
  }
  if (patch.publicUrl !== undefined) {
    const raw = sanitizeString(patch.publicUrl, 300).replace(/\/+$/, '');
    if (raw === '' || /^https?:\/\/[^/\s]+/i.test(raw)) {
      next.publicUrl = raw;
    }
  }
  if (patch.activeWindowMinutes !== undefined) {
    next.activeWindowMinutes = Math.max(1, Math.min(180, Math.round(sanitizeNumber(patch.activeWindowMinutes, 15))));
  }
  if (patch.idleWindowMinutes !== undefined) {
    next.idleWindowMinutes = Math.max(next.activeWindowMinutes || 1, Math.min(1440, Math.round(sanitizeNumber(patch.idleWindowMinutes, 30))));
  }
  if (patch.requiredAttendancePct !== undefined) {
    next.requiredAttendancePct = Math.max(1, Math.min(100, Math.round(sanitizeNumber(patch.requiredAttendancePct, 75))));
  }
  if (patch.rotateIngestKey === true) {
    next.ingestKey = generateToken(20);
  }

  next.updatedAt = new Date().toISOString();
  if (dbActive) {
    memConfig = next;
    queueDbWrite(() => db.setState('config', next));
  } else {
    writeJsonAtomic(CONFIG_PATH, next);
  }
  return loadConfig();
}

function loadRoster() {
  if (dbActive) return Array.isArray(memRoster) ? memRoster : [];
  const raw = readJsonSafe(ROSTER_PATH, []);
  if (Array.isArray(raw) && raw.length > 0) return raw;
  const seed = String(process.env.INITIAL_ROSTER || '').trim();
  if (seed) {
    const entries = seed.split(/[\s,;]+/).map((s) => cleanHackerRankId(s)).filter(Boolean).map((username) => ({ username }));
    if (entries.length > 0) {
      return saveRoster(entries);
    }
  }
  return [];
}

function cleanHackerRankId(raw) {
  return sanitizeString(raw, 200)
    .replace(/^https?:\/\/(www\.)?hackerrank\.com\/(profile\/)?/i, '')
    .replace(/^@/, '')
    .replace(/[/?#].*$/, '')
    .trim();
}

function normalizeRosterEntry(item) {
  const username = cleanHackerRankId(item?.username || item?.hacker || item?.handle || '');
  if (!username) return null;
  const rawName = sanitizeString(item?.name || item?.fullName || '', 120);
  return {
    username,
    usernameKey: normalizeUsername(username),
    name: rawName || username,
    rollNo: sanitizeString(item?.rollNo || item?.roll || item?.usn || item?.regNo || item?.vtu || '', 60),
    section: sanitizeString(item?.section || item?.batch || item?.group || '', 40),
    notes: sanitizeString(item?.notes || '', 200),
  };
}

function saveRoster(entries) {
  const byKey = new Map();
  for (const item of Array.isArray(entries) ? entries : []) {
    const normalized = normalizeRosterEntry(item);
    if (normalized) {
      byKey.set(normalized.usernameKey, normalized);
    }
  }
  const clean = Array.from(byKey.values()).sort((a, b) => {
    const rollCmp = (a.rollNo || '').localeCompare(b.rollNo || '', undefined, { numeric: true });
    if (a.rollNo && b.rollNo && rollCmp !== 0) return rollCmp;
    return a.name.localeCompare(b.name);
  });
  if (dbActive) {
    memRoster = clean;
    queueDbWrite(() => db.replaceRoster(clean));
  } else {
    writeJsonAtomic(ROSTER_PATH, clean);
  }
  return clean;
}

function upsertRosterEntries(entries, mode = 'merge') {
  if (mode === 'replace') {
    return saveRoster(entries);
  }
  const existing = loadRoster();
  const byKey = new Map(existing.map((e) => [e.usernameKey, e]));
  for (const item of Array.isArray(entries) ? entries : []) {
    const normalized = normalizeRosterEntry(item);
    if (!normalized) continue;
    const prev = byKey.get(normalized.usernameKey);
    if (prev) {
      byKey.set(normalized.usernameKey, {
        ...prev,
        username: normalized.username || prev.username,
        name: normalized.name && normalized.name !== normalized.username ? normalized.name : (prev.name || normalized.name),
        rollNo: normalized.rollNo || prev.rollNo,
        section: normalized.section || prev.section,
        notes: normalized.notes || prev.notes,
      });
    } else {
      byKey.set(normalized.usernameKey, normalized);
    }
  }
  return saveRoster(Array.from(byKey.values()));
}

function deleteRosterEntry(username) {
  const key = normalizeUsername(username);
  const next = loadRoster().filter((e) => e.usernameKey !== key);
  return saveRoster(next);
}

function parseCsvLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        result.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
  }
  result.push(current.trim());
  return result;
}

function parseRosterCsv(csvText) {
  const text = String(csvText || '').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return [];

  const firstCells = parseCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const hasHeader = firstCells.some((c) =>
    ['username', 'hackerrank', 'hackerrankusername', 'hrusername', 'handle', 'hacker', 'roll', 'rollno', 'vtu', 'usn', 'regno', 'name', 'fullname', 'studentname'].includes(c)
  );

  let colMap = { rollNo: 0, name: 1, username: 2, section: 3, notes: 4 };
  let startIdx = 0;

  if (hasHeader) {
    startIdx = 1;
    colMap = { rollNo: -1, name: -1, username: -1, section: -1, notes: -1 };
    firstCells.forEach((h, i) => {
      if (colMap.username === -1 && ['username', 'hackerrank', 'hackerrankusername', 'hrusername', 'hrid', 'handle', 'hacker', 'hackerrankid', 'hackerrankhandle'].includes(h)) {
        colMap.username = i;
      } else if (colMap.rollNo === -1 && ['rollno', 'roll', 'rollnumber', 'regno', 'regnumber', 'registrationno', 'vtu', 'vtuno', 'usn', 'id', 'studentid'].includes(h)) {
        colMap.rollNo = i;
      } else if (colMap.name === -1 && ['name', 'fullname', 'studentname', 'student'].includes(h)) {
        colMap.name = i;
      } else if (colMap.section === -1 && ['section', 'sec', 'batch', 'group', 'class', 'div', 'division'].includes(h)) {
        colMap.section = i;
      } else if (colMap.notes === -1 && ['notes', 'note', 'remarks', 'remark'].includes(h)) {
        colMap.notes = i;
      }
    });
    // Fallback if only "username" wasn't matched verbatim
    if (colMap.username === -1) {
      firstCells.forEach((h, i) => {
        if (colMap.username === -1 && (h.includes('hackerrank') || h.includes('username') || h.includes('handle'))) {
          colMap.username = i;
        }
      });
    }
  }

  const parsed = [];
  for (let i = startIdx; i < lines.length; i++) {
    const cells = parseCsvLine(lines[i]);
    // Support plain list of HackerRank IDs (one per line, or space-separated on one line)
    if (!hasHeader && cells.length === 1 && cells[0]) {
      const tokens = cells[0].split(/[\s;]+/).filter(Boolean);
      for (const tok of tokens) {
        const cleanId = cleanHackerRankId(tok);
        if (cleanId) parsed.push({ username: cleanId, name: cleanId, rollNo: '', section: '', notes: '' });
      }
      continue;
    }
    const username = colMap.username >= 0 ? cells[colMap.username] : '';
    if (!username) continue;
    const cleanUsername = cleanHackerRankId(username);
    if (!cleanUsername) continue;

    parsed.push({
      username: cleanUsername,
      name: (colMap.name >= 0 && cells[colMap.name]) ? cells[colMap.name] : cleanUsername,
      rollNo: (colMap.rollNo >= 0 && cells[colMap.rollNo]) ? cells[colMap.rollNo] : '',
      section: (colMap.section >= 0 && cells[colMap.section]) ? cells[colMap.section] : '',
      notes: (colMap.notes >= 0 && cells[colMap.notes]) ? cells[colMap.notes] : '',
    });
  }
  return parsed;
}

function loadSessions() {
  if (dbActive) return memSessions && typeof memSessions === 'object' ? memSessions : {};
  const raw = readJsonSafe(SESSIONS_PATH, {});
  return raw && typeof raw === 'object' ? raw : {};
}

function loadAttendance() {
  if (dbActive) return memAttendance && typeof memAttendance === 'object' ? memAttendance : {};
  const raw = readJsonSafe(ATTENDANCE_PATH, {});
  return raw && typeof raw === 'object' ? raw : {};
}

function sanitizeSlugList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const slug = sanitizeString(raw, 160);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push(slug);
    if (out.length >= 10) break;
  }
  return out;
}

function saveSession(input) {
  const sessionKey = sanitizeString(input?.sessionKey, 40);
  if (!/^\d{4}-\d{2}-\d{2}_[A-Z]+$/.test(sessionKey)) {
    throw new Error('Invalid sessionKey');
  }
  const scheduled = calendar.generateScheduledSessions().find((s) => s.sessionKey === sessionKey);
  const all = { ...loadSessions() };
  const record = {
    sessionKey,
    date: sanitizeString(input?.date || scheduled?.date || sessionKey.slice(0, 10), 16),
    wdNo: sanitizeString(input?.wdNo || scheduled?.wdNo || '', 16),
    slotLabel: sanitizeString(input?.slotLabel || scheduled?.slotLabel || '', 40),
    inClassSlugs: sanitizeSlugList(input?.inClassSlugs),
    homeworkSlugs: sanitizeSlugList(input?.homeworkSlugs),
    notes: sanitizeString(input?.notes || '', 300),
    cancelled: Boolean(input?.cancelled),
    updatedAt: new Date().toISOString(),
  };
  all[sessionKey] = record;
  if (dbActive) {
    memSessions = all;
    queueDbWrite(() => db.upsertSession(record));
  } else {
    writeJsonAtomic(SESSIONS_PATH, all);
  }
  return record;
}

function saveAttendance(sessionKeyInput, recordsInput) {
  const sessionKey = sanitizeString(sessionKeyInput, 40);
  if (!/^\d{4}-\d{2}-\d{2}_[A-Z]+$/.test(sessionKey)) {
    throw new Error('Invalid sessionKey');
  }
  const validRecords = {};
  for (const [rawUser, rawStatus] of Object.entries(recordsInput || {})) {
    const key = normalizeUsername(rawUser);
    const status = String(rawStatus || '').trim().toUpperCase();
    if (!key || !['P', 'A', 'OD'].includes(status)) continue;
    validRecords[key] = status;
  }
  const all = { ...loadAttendance() };
  all[sessionKey] = validRecords;
  if (dbActive) {
    memAttendance = all;
    queueDbWrite(() => db.saveSessionAttendance(sessionKey, validRecords));
  } else {
    writeJsonAtomic(ATTENDANCE_PATH, all);
  }
  return { sessionKey, count: Object.keys(validRecords).length, records: validRecords };
}

function loadSnapshot() {
  return dbActive ? memSnapshot : readJsonSafe(SNAPSHOT_PATH, null);
}

function loadHistory() {
  const raw = dbActive ? memHistory : readJsonSafe(HISTORY_PATH, null);
  return {
    events: Array.isArray(raw?.events) ? raw.events : [],
    trends: Array.isArray(raw?.trends) ? raw.trends : [],
    scoreDeltas: raw?.scoreDeltas && typeof raw.scoreDeltas === 'object' ? raw.scoreDeltas : {},
  };
}

function sanitizeIncomingPayload(payload, fallbackSlug) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Invalid JSON payload');
  }

  const rawContest = payload.contest && typeof payload.contest === 'object' ? payload.contest : {};
  const contestSlug = sanitizeContestSlug(rawContest.slug || payload.contestSlug || fallbackSlug);

  const contest = {
    slug: contestSlug,
    name: sanitizeString(rawContest.name || contestSlug, 160),
    started: Boolean(rawContest.started ?? true),
    ended: Boolean(rawContest.ended ?? false),
    epochStartTime: sanitizeNullableNumber(rawContest.epoch_starttime ?? rawContest.epochStartTime),
    epochEndTime: sanitizeNullableNumber(rawContest.epoch_endtime ?? rawContest.epochEndTime),
    startTimeIso: sanitizeString(rawContest.get_starttimeiso || rawContest.startTimeIso || '', 64),
    endTimeIso: sanitizeString(rawContest.get_endtimeiso || rawContest.endTimeIso || '', 64),
    challengesCount: Math.max(0, Math.round(sanitizeNumber(rawContest.challenges_count ?? rawContest.challengesCount, 0))),
  };

  // Sanitize challenges
  const challengesRaw = Array.isArray(payload.challenges) ? payload.challenges : [];
  const challengeMap = new Map();
  challengesRaw.forEach((ch, idx) => {
    if (!ch || typeof ch !== 'object') return;
    const slug = sanitizeString(ch.slug, 140);
    if (!slug) return;
    const name = sanitizeString(ch.name || slug, 200);
    const maxScore = Math.max(0, sanitizeNumber(ch.max_score ?? ch.maxScore, 10));
    const solvedCount = Math.max(0, Math.round(sanitizeNumber(ch.solved_count ?? ch.solvedCount, 0)));
    const totalCount = Math.max(0, Math.round(sanitizeNumber(ch.total_count ?? ch.totalCount, 0)));
    challengeMap.set(slug, {
      slug,
      name,
      shortTitle: extractShortTitle(name),
      topic: extractTopic(name),
      difficulty: sanitizeString(ch.difficulty_name || ch.difficulty || '', 40),
      maxScore,
      solvedCount,
      totalCount,
      successRatio: sanitizeNullableNumber(ch.success_ratio ?? ch.successRatio),
      order: Number.isFinite(Number(ch.order)) ? Number(ch.order) : idx,
    });
  });
  const challenges = Array.from(challengeMap.values()).sort((a, b) => a.order - b.order);
  if (contest.challengesCount === 0 && challenges.length > 0) {
    contest.challengesCount = challenges.length;
  }

  // Sanitize leaderboard entries
  const lbRaw = Array.isArray(payload.leaderboard) ? payload.leaderboard : [];
  const lbMap = new Map();
  for (const row of lbRaw) {
    if (!row || typeof row !== 'object') continue;
    const username = sanitizeString(row.hacker || row.username || '', 100);
    if (!username) continue;
    const key = normalizeUsername(username);
    const submittedMs = normalizeTimestampMs(row.timestamp) ?? normalizeTimestampMs(row.submittedAt) ?? normalizeTimestampMs(row.submitted_at);
    lbMap.set(key, {
      hackerId: sanitizeNullableNumber(row.hacker_id ?? row.hackerId),
      username,
      usernameKey: key,
      rank: Math.max(0, Math.round(sanitizeNumber(row.rank, 0))),
      index: Math.max(0, Math.round(sanitizeNumber(row.index, 0))),
      score: Math.round(sanitizeNumber(row.score, 0) * 100) / 100,
      timeTaken: sanitizeNullableNumber(row.time_taken ?? row.timeTaken),
      submittedAtMs: submittedMs,
      submittedAt: submittedMs ? new Date(submittedMs).toISOString() : '',
      country: sanitizeString(row.country || '', 80),
      level: sanitizeNullableNumber(row.level),
      avatar: sanitizeAvatarUrl(row.avatar),
    });
  }
  const leaderboard = Array.from(lbMap.values()).sort((a, b) => {
    if (a.rank && b.rank && a.rank !== b.rank) return a.rank - b.rank;
    if (b.score !== a.score) return b.score - a.score;
    return (a.timeTaken ?? Infinity) - (b.timeTaken ?? Infinity);
  });

  // Sanitize optional per-challenge leaderboard breakdowns
  // Shape: { [challengeSlug]: Array<{ hacker/username, score, language, worst_testcase_time, submitted_at/timestamp, rank }> }
  let challengeScores = null;
  if (payload.challengeScores && typeof payload.challengeScores === 'object' && !Array.isArray(payload.challengeScores)) {
    challengeScores = {};
    for (const [rawSlug, rows] of Object.entries(payload.challengeScores)) {
      const slug = sanitizeString(rawSlug, 140);
      if (!slug || !Array.isArray(rows)) continue;
      const byUser = {};
      for (const r of rows) {
        if (!r || typeof r !== 'object') continue;
        const username = sanitizeString(r.hacker || r.username || '', 100);
        if (!username) continue;
        const key = normalizeUsername(username);
        const submittedMs = normalizeTimestampMs(r.timestamp) ?? normalizeTimestampMs(r.submittedAt) ?? normalizeTimestampMs(r.submitted_at);
        byUser[key] = {
          score: Math.round(sanitizeNumber(r.score, 0) * 100) / 100,
          language: sanitizeString(r.language || '', 40),
          worstTestcaseTime: sanitizeString(r.worst_testcase_time || r.worstTestcaseTime || '', 40),
          submittedAtMs: submittedMs,
          submittedAt: submittedMs ? new Date(submittedMs).toISOString() : '',
          rank: sanitizeNullableNumber(r.rank),
        };
      }
      challengeScores[slug] = byUser;
    }
  }

  return {
    contest,
    challenges,
    leaderboard,
    challengeScores,
    totalLeaderboardReported: Math.max(leaderboard.length, Math.round(sanitizeNumber(payload.totalLeaderboard, leaderboard.length))),
    source: sanitizeString(payload.source || 'userscript', 40),
    syncedAt: new Date().toISOString(),
    syncedAtMs: Date.now(),
    includesChallengeMatrix: challengeScores !== null,
  };
}

function ingestSnapshot(payload, config) {
  const incoming = sanitizeIncomingPayload(payload, config.contestSlug);
  const previous = loadSnapshot();
  const history = loadHistory();

  // Preserve previous challengeScores/challenges if this is a lightweight fast sync
  if (!incoming.includesChallengeMatrix && previous?.challengeScores) {
    incoming.challengeScores = previous.challengeScores;
    incoming.challengeMatrixSyncedAt = previous.challengeMatrixSyncedAt || previous.syncedAt;
  } else if (incoming.includesChallengeMatrix) {
    incoming.challengeMatrixSyncedAt = incoming.syncedAt;
    // Merge any challenges that weren't in the partial update if same slug
    if (previous?.challengeScores && previous.contest?.slug === incoming.contest.slug) {
      for (const [slug, map] of Object.entries(previous.challengeScores)) {
        if (!incoming.challengeScores[slug]) {
          // Only preserve if the challenge is still marked as having submissions or not in new challenge list
          const chMeta = incoming.challenges.find((c) => c.slug === slug);
          if (!chMeta || chMeta.totalCount > 0) {
            incoming.challengeScores[slug] = map;
          }
        }
      }
    }
  }

  if (incoming.challenges.length === 0 && previous?.challenges?.length > 0 && previous.contest?.slug === incoming.contest.slug) {
    incoming.challenges = previous.challenges;
  }

  // Diff against previous snapshot to create live activity events and score deltas
  const roster = loadRoster();
  const rosterMap = new Map(roster.map((r) => [r.usernameKey, r]));
  const challengeBySlug = new Map(incoming.challenges.map((c) => [c.slug, c]));
  const newEvents = [];
  const nowIso = incoming.syncedAt;

  if (previous && previous.contest?.slug === incoming.contest.slug) {
    const prevByUser = new Map((previous.leaderboard || []).map((u) => [u.usernameKey, u]));
    const prevCh = previous.challengeScores || {};
    const currCh = incoming.challengeScores || {};

    // Per-challenge events (only when incoming actually includes fresh challenge matrix)
    const usersWithChallengeEvent = new Set();
    if (incoming.includesChallengeMatrix) {
      for (const [slug, usersObj] of Object.entries(currCh)) {
        const prevUsersObj = prevCh[slug] || {};
        const chMeta = challengeBySlug.get(slug);
        const maxScore = chMeta?.maxScore || 10;
        const chName = chMeta?.name || slug;

        for (const [userKey, info] of Object.entries(usersObj)) {
          const prevInfo = prevUsersObj[userKey];
          const prevScore = prevInfo ? prevInfo.score : -1;
          if (info.score > prevScore && info.score > 0) {
            const lbRow = incoming.leaderboard.find((r) => r.usernameKey === userKey);
            const rosterEntry = rosterMap.get(userKey);
            const delta = prevInfo ? Math.round((info.score - prevInfo.score) * 100) / 100 : info.score;
            const solved = info.score >= maxScore;
            usersWithChallengeEvent.add(userKey);
            newEvents.push({
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              type: solved ? 'solved' : 'partial',
              username: rosterEntry?.username || lbRow?.username || userKey,
              usernameKey: userKey,
              name: rosterEntry?.name || lbRow?.username || userKey,
              rollNo: rosterEntry?.rollNo || '',
              challengeSlug: slug,
              challengeName: chName,
              topic: chMeta?.topic || 'General',
              delta,
              score: info.score,
              maxScore,
              language: info.language || '',
              at: info.submittedAt || nowIso,
              detectedAt: nowIso,
            });
          }
        }
      }
    }

    // Aggregate leaderboard score changes / new participants
    for (const row of incoming.leaderboard) {
      const prevRow = prevByUser.get(row.usernameKey);
      const rosterEntry = rosterMap.get(row.usernameKey);
      if (!prevRow) {
        if (!usersWithChallengeEvent.has(row.usernameKey)) {
          newEvents.push({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            type: 'joined',
            username: rosterEntry?.username || row.username,
            usernameKey: row.usernameKey,
            name: rosterEntry?.name || row.username,
            rollNo: rosterEntry?.rollNo || '',
            challengeSlug: '',
            challengeName: '',
            topic: '',
            delta: row.score,
            score: row.score,
            maxScore: null,
            language: '',
            at: row.submittedAt || nowIso,
            detectedAt: nowIso,
          });
        }
        if (row.score > 0) {
          history.scoreDeltas[row.usernameKey] = {
            delta: row.score,
            at: nowIso,
          };
        }
      } else if (row.score > prevRow.score) {
        const delta = Math.round((row.score - prevRow.score) * 100) / 100;
        history.scoreDeltas[row.usernameKey] = {
          delta,
          at: nowIso,
        };
        if (!usersWithChallengeEvent.has(row.usernameKey)) {
          newEvents.push({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            type: 'score_up',
            username: rosterEntry?.username || row.username,
            usernameKey: row.usernameKey,
            name: rosterEntry?.name || row.username,
            rollNo: rosterEntry?.rollNo || '',
            challengeSlug: '',
            challengeName: '',
            topic: '',
            delta,
            score: row.score,
            maxScore: null,
            language: '',
            at: row.submittedAt || nowIso,
            detectedAt: nowIso,
          });
        }
      }
    }
  }

  // Record trend point (throttle to at most once every 60s unless score total changed)
  const totalScoreSum = Math.round(incoming.leaderboard.reduce((acc, r) => acc + r.score, 0) * 100) / 100;
  const avgScore = incoming.leaderboard.length ? Math.round((totalScoreSum / incoming.leaderboard.length) * 100) / 100 : 0;
  const lastTrend = history.trends[history.trends.length - 1];
  if (!lastTrend || incoming.syncedAtMs - lastTrend.t >= 60_000 || lastTrend.totalScore !== totalScoreSum || lastTrend.participants !== incoming.leaderboard.length) {
    history.trends.push({
      t: incoming.syncedAtMs,
      iso: nowIso,
      participants: incoming.leaderboard.length,
      totalScore: totalScoreSum,
      avgScore,
    });
    if (history.trends.length > MAX_SCORE_HISTORY) {
      history.trends = history.trends.slice(-MAX_SCORE_HISTORY);
    }
  }

  if (newEvents.length > 0) {
    newEvents.sort((a, b) => Date.parse(b.at || b.detectedAt) - Date.parse(a.at || a.detectedAt));
    history.events = [...newEvents, ...history.events].slice(0, MAX_ACTIVITY_EVENTS);
  }

  if (dbActive) {
    memSnapshot = incoming;
    memHistory = history;
    queueDbWrite(() => db.setState('snapshot', incoming));
    queueDbWrite(() => db.setState('history', history));
  } else {
    writeJsonAtomic(SNAPSHOT_PATH, incoming);
    writeJsonAtomic(HISTORY_PATH, history);
  }

  return {
    ok: true,
    contest: incoming.contest.slug,
    participants: incoming.leaderboard.length,
    challenges: incoming.challenges.length,
    activeChallenges: incoming.challenges.filter((c) => c.totalCount > 0).length,
    matrixChallenges: incoming.challengeScores ? Object.keys(incoming.challengeScores).length : 0,
    newEvents: newEvents.length,
    syncedAt: incoming.syncedAt,
  };
}

function clearData(target = 'snapshot') {
  if (target === 'snapshot' || target === 'all') {
    if (dbActive) {
      memSnapshot = null;
      memHistory = null;
      queueDbWrite(() => db.deleteState('snapshot'));
      queueDbWrite(() => db.deleteState('history'));
    } else {
      if (fs.existsSync(SNAPSHOT_PATH)) fs.unlinkSync(SNAPSHOT_PATH);
      if (fs.existsSync(HISTORY_PATH)) fs.unlinkSync(HISTORY_PATH);
    }
  }
  if (target === 'roster' || target === 'all') {
    if (dbActive) {
      memRoster = [];
      queueDbWrite(() => db.replaceRoster([]));
    } else {
      if (fs.existsSync(ROSTER_PATH)) fs.unlinkSync(ROSTER_PATH);
    }
  }
}

function buildDashboardView(config, pollerStatus = null, { includeAllParticipants = false } = {}) {
  const snapshot = loadSnapshot();
  const roster = loadRoster();
  const history = loadHistory();
  const nowMs = Date.now();
  const activeMs = config.activeWindowMinutes * 60_000;
  const idleMs = config.idleWindowMinutes * 60_000;
  const deltaExpiryMs = 6 * 3600_000; // Highlight score delta for 6 hours

  const challenges = snapshot?.challenges || [];
  const challengeScores = snapshot?.challengeScores || {};
  const leaderboard = snapshot?.leaderboard || [];
  const lbByUser = new Map(leaderboard.map((r) => [r.usernameKey, r]));
  const rosterByUser = new Map(roster.map((r) => [r.usernameKey, r]));

  // Build per-user challenge progress map from challengeScores
  const userChallengesMap = new Map();
  const activeChallengeSlugSet = new Set();

  for (const ch of challenges) {
    if (ch.totalCount > 0) activeChallengeSlugSet.add(ch.slug);
  }
  for (const [slug, usersObj] of Object.entries(challengeScores)) {
    if (usersObj && Object.keys(usersObj).length > 0) activeChallengeSlugSet.add(slug);
    const chMeta = challenges.find((c) => c.slug === slug);
    const maxScore = chMeta?.maxScore || 10;
    for (const [userKey, info] of Object.entries(usersObj || {})) {
      if (!userChallengesMap.has(userKey)) userChallengesMap.set(userKey, {});
      userChallengesMap.get(userKey)[slug] = {
        score: info.score,
        maxScore,
        solved: info.score >= maxScore && maxScore > 0,
        partial: info.score > 0 && info.score < maxScore,
        language: info.language || '',
        worstTestcaseTime: info.worstTestcaseTime || '',
        submittedAt: info.submittedAt || '',
        submittedAtMs: info.submittedAtMs || null,
      };
    }
  }

  const isPartialSnapshot = Boolean(snapshot && (snapshot.totalLeaderboardReported || leaderboard.length) > leaderboard.length);

  function composeStudent(usernameKey, rosterEntry, lbRow) {
    const chMap = userChallengesMap.get(usernameKey) || {};
    const solvedSlugs = [];
    const partialSlugs = [];
    const langSet = new Set();
    let latestChMs = null;

    for (const [slug, entry] of Object.entries(chMap)) {
      if (entry.solved) solvedSlugs.push(slug);
      else if (entry.partial) partialSlugs.push(slug);
      if (entry.language) langSet.add(entry.language);
      if (entry.submittedAtMs && (!latestChMs || entry.submittedAtMs > latestChMs)) {
        latestChMs = entry.submittedAtMs;
      }
    }

    const lastActiveMs = Math.max(lbRow?.submittedAtMs || 0, latestChMs || 0) || null;
    const score = lbRow?.score ?? 0;
    const onLeaderboard = Boolean(lbRow);

    let status = isPartialSnapshot ? 'not_synced' : 'not_started';
    if (onLeaderboard && score > 0) {
      if (lastActiveMs && nowMs - lastActiveMs <= activeMs) status = 'active';
      else if (lastActiveMs && nowMs - lastActiveMs <= idleMs) status = 'recent';
      else status = 'idle';
    } else if (onLeaderboard) {
      status = 'started_zero';
    }

    const deltaObj = history.scoreDeltas[usernameKey];
    const recentDelta = deltaObj && (nowMs - Date.parse(deltaObj.at) <= deltaExpiryMs) ? deltaObj.delta : 0;

    return {
      username: rosterEntry?.username || lbRow?.username || usernameKey,
      usernameKey,
      name: rosterEntry?.name || lbRow?.username || usernameKey,
      rollNo: rosterEntry?.rollNo || '',
      section: rosterEntry?.section || '',
      notes: rosterEntry?.notes || '',
      inRoster: Boolean(rosterEntry),
      onLeaderboard,
      rank: lbRow?.rank || null,
      score,
      recentDelta,
      recentDeltaAt: recentDelta ? deltaObj.at : '',
      timeTaken: lbRow?.timeTaken ?? null,
      country: lbRow?.country || '',
      lastActiveMs,
      lastActiveAt: lastActiveMs ? new Date(lastActiveMs).toISOString() : '',
      solvedCount: solvedSlugs.length,
      partialCount: partialSlugs.length,
      languages: Array.from(langSet).sort(),
      status,
      challengeBreakdown: chMap,
    };
  }

  const allUserKeys = new Set([...rosterByUser.keys(), ...lbByUser.keys()]);
  const students = [];
  for (const key of allUserKeys) {
    students.push(composeStudent(key, rosterByUser.get(key) || null, lbByUser.get(key) || null));
  }

  students.sort((a, b) => {
    if (a.rank && b.rank && a.rank !== b.rank) return a.rank - b.rank;
    if (b.score !== a.score) return b.score - a.score;
    if (a.onLeaderboard !== b.onLeaderboard) return a.onLeaderboard ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const hasRoster = roster.length > 0;
  const rosterStudents = students.filter((s) => s.inRoster);
  const scoped = includeAllParticipants ? students : rosterStudents;
  const visibleStudents = includeAllParticipants ? students : rosterStudents;

  // Merge WS2627 Algorithmic Techniques sessions, homework assignments, and attendance
  const savedSessions = loadSessions();
  const savedAttendance = loadAttendance();
  const requiredPct = config.requiredAttendancePct || 75;
  const todayIst = calendar.getTodayIstDate();
  const challengeBySlug = new Map(challenges.map((c) => [c.slug, c]));

  const scheduled = calendar.generateScheduledSessions();
  const sessions = [];
  const heldSessionKeys = [];
  let totalCwAssigned = 0;
  let totalHwAssigned = 0;
  let assignedSessionsCount = 0;

  for (const base of scheduled) {
    const ov = savedSessions[base.sessionKey] || {};
    const inClassSlugs = Array.isArray(ov.inClassSlugs) ? ov.inClassSlugs : [];
    const homeworkSlugs = Array.isArray(ov.homeworkSlugs) ? ov.homeworkSlugs : [];
    const cancelled = Boolean(ov.cancelled);
    const attMap = savedAttendance[base.sessionKey] || {};

    // Filter attendance strictly to roster students for public dashboard
    let presentCount = 0;
    let absentCount = 0;
    let odCount = 0;
    for (const s of visibleStudents) {
      const st = attMap[s.usernameKey];
      if (st === 'P') presentCount++;
      else if (st === 'A') absentCount++;
      else if (st === 'OD') odCount++;
    }
    const markedCount = presentCount + absentCount + odCount;
    if (markedCount > 0 && !cancelled) heldSessionKeys.push(base.sessionKey);

    if (inClassSlugs.length > 0 || homeworkSlugs.length > 0) {
      assignedSessionsCount++;
      totalCwAssigned += inClassSlugs.length;
      totalHwAssigned += homeworkSlugs.length;
    }

    const enrichSlugs = (slugs) => slugs.map((slug) => {
      const ch = challengeBySlug.get(slug);
      const maxScore = ch?.maxScore || 10;
      let solvedBy = 0;
      for (const s of visibleStudents) {
        if (s.challengeBreakdown?.[slug]?.solved) solvedBy++;
      }
      return {
        slug,
        name: ch?.name || slug,
        shortTitle: ch?.shortTitle || slug,
        topic: ch?.topic || extractTopic(ch?.name || ''),
        maxScore,
        solvedBy,
        totalStudents: visibleStudents.length,
      };
    });

    sessions.push({
      sessionKey: base.sessionKey,
      date: base.date,
      day: base.day,
      wdNo: base.wdNo,
      slot: base.slot,
      slotLabel: base.slotLabel,
      periods: base.periods,
      calendarNote: base.calendarNote || '',
      notes: ov.notes || '',
      cancelled,
      isToday: base.date === todayIst,
      inClassSlugs,
      homeworkSlugs,
      inClassChallenges: enrichSlugs(inClassSlugs),
      homeworkChallenges: enrichSlugs(homeworkSlugs),
      attendance: { markedCount, presentCount, absentCount, odCount },
    });
  }

  // Enrich each student with attendance % + classwork/homework completion counts
  const filteredAttendance = {};
  for (const key of heldSessionKeys) {
    filteredAttendance[key] = {};
    const m = savedAttendance[key] || {};
    for (const s of visibleStudents) {
      if (m[s.usernameKey]) filteredAttendance[key][s.usernameKey] = m[s.usernameKey];
    }
  }

  for (const s of visibleStudents) {
    let present = 0;
    let absent = 0;
    let onDuty = 0;
    const bySession = {};
    for (const key of heldSessionKeys) {
      const st = savedAttendance[key]?.[s.usernameKey];
      if (!st) continue;
      bySession[key] = st;
      if (st === 'P') present++;
      else if (st === 'A') absent++;
      else if (st === 'OD') onDuty++;
    }
    const held = present + absent + onDuty;
    const attended = present + onDuty;
    const attMath = calendar.computeAttendanceNeed(attended, held, requiredPct);
    s.attendance = {
      present,
      absent,
      onDuty,
      attended,
      held,
      pct: attMath.pct,
      status: attMath.status,
      needed: attMath.needed,
      canSkip: attMath.canSkip,
      bySession,
    };
    // Only set student.attendancePct when attendance has actually been marked
    s.attendancePct = held > 0 ? attMath.pct : null;

    let cwSolved = 0;
    let hwSolved = 0;
    for (const sess of sessions) {
      for (const slug of sess.inClassSlugs) {
        if (s.challengeBreakdown?.[slug]?.solved) cwSolved++;
      }
      for (const slug of sess.homeworkSlugs) {
        if (s.challengeBreakdown?.[slug]?.solved) hwSolved++;
      }
    }
    s.cwSolved = cwSolved;
    s.cwTotal = totalCwAssigned;
    s.hwSolved = hwSolved;
    s.hwTotal = totalHwAssigned;
  }

  const { topPerformers, performanceWeights } = rankTopPerformers(visibleStudents, {
    activeChallengesRef: activeChallengeSlugSet.size,
    nowMs,
  }, 5);

  // Per-challenge counts scoped specifically to the class roster (separate from college-wide totals)
  const classChStats = new Map();
  for (const s of scoped) {
    for (const [slug, entry] of Object.entries(s.challengeBreakdown || {})) {
      if (!classChStats.has(slug)) classChStats.set(slug, { solved: 0, attempted: 0 });
      const st = classChStats.get(slug);
      st.attempted++;
      if (entry.solved) st.solved++;
    }
  }
  const classActiveChallengesCount = classChStats.size;

  // Topic summary (includes both class-scoped and college-wide totals)
  const topicMap = new Map();
  for (const ch of challenges) {
    const t = ch.topic || 'General';
    if (!topicMap.has(t)) {
      topicMap.set(t, {
        topic: t,
        totalChallenges: 0,
        activeChallenges: 0,
        classActiveChallenges: 0,
        totalSolves: 0,
        classSolves: 0,
        slugs: [],
      });
    }
    const entry = topicMap.get(t);
    const cStat = classChStats.get(ch.slug) || { solved: 0, attempted: 0 };
    entry.totalChallenges++;
    if (activeChallengeSlugSet.has(ch.slug)) entry.activeChallenges++;
    if (cStat.attempted > 0) entry.classActiveChallenges++;
    entry.totalSolves += ch.solvedCount || 0;
    entry.classSolves += cStat.solved;
    entry.slugs.push(ch.slug);
  }
  const topics = Array.from(topicMap.values());

  const startedCount = scoped.filter((s) => s.onLeaderboard && s.score > 0).length;
  const notStartedCount = scoped.filter((s) => !s.onLeaderboard || s.score === 0).length;
  const activeNowCount = scoped.filter((s) => s.status === 'active').length;
  const scores = scoped.filter((s) => s.onLeaderboard).map((s) => s.score).sort((a, b) => a - b);
  const avgScore = scoped.length ? Math.round((scoped.reduce((a, b) => a + b.score, 0) / scoped.length) * 100) / 100 : 0;
  const topScore = scores.length ? scores[scores.length - 1] : 0;
  const medianScore = scores.length
    ? (scores.length % 2 === 1 ? scores[(scores.length - 1) / 2] : Math.round(((scores[scores.length / 2 - 1] + scores[scores.length / 2]) / 2) * 100) / 100)
    : 0;

  const sections = Array.from(new Set(roster.map((r) => r.section).filter(Boolean))).sort();
  const unmappedCount = hasRoster ? students.filter((s) => !s.inRoster && s.onLeaderboard).length : 0;

  return {
    serverTime: new Date(nowMs).toISOString(),
    contestSlug: snapshot?.contest?.slug || config.contestSlug,
    contest: snapshot?.contest || {
      slug: config.contestSlug,
      name: config.contestSlug,
      started: false,
      ended: false,
      challengesCount: 0,
    },
    sync: {
      hasData: Boolean(snapshot),
      isPartialSnapshot,
      syncedLeaderboardCount: leaderboard.length,
      syncedAt: snapshot?.syncedAt || null,
      challengeMatrixSyncedAt: snapshot?.challengeMatrixSyncedAt || null,
      source: snapshot?.source || null,
      totalLeaderboardReported: snapshot?.totalLeaderboardReported || leaderboard.length,
      matrixChallengesCount: Object.keys(challengeScores).length,
      activeWindowMinutes: config.activeWindowMinutes,
      idleWindowMinutes: config.idleWindowMinutes,
      directPoller: pollerStatus,
    },
    hasRoster,
    sections,
    summary: {
      trackedTotal: scoped.length,
      rosterTotal: roster.length,
      leaderboardTotal: leaderboard.length,
      startedCount,
      notStartedCount,
      activeNowCount,
      unmappedCount,
      avgScore,
      medianScore,
      topScore,
      totalChallenges: challenges.length || snapshot?.contest?.challengesCount || 0,
      activeChallenges: activeChallengeSlugSet.size,
      classActiveChallenges: classActiveChallengesCount,
    },
    challenges: challenges.map((ch) => {
      const cStat = classChStats.get(ch.slug) || { solved: 0, attempted: 0 };
      return {
        ...ch,
        isActive: activeChallengeSlugSet.has(ch.slug),
        classSolvedCount: cStat.solved,
        classAttemptedCount: cStat.attempted,
      };
    }),
    topics,
    topPerformers,
    performanceWeights,
    academic: {
      meta: calendar.CALENDAR_META,
      today: todayIst,
      requiredAttendancePct: requiredPct,
      holidays: calendar.HOLIDAYS,
      summary: {
        totalSessions: scheduled.length,
        heldSessions: heldSessionKeys.length,
        remainingSessions: sessions.filter((s) => !s.cancelled && s.date >= todayIst && s.attendance.markedCount === 0).length,
        assignedSessions: assignedSessionsCount,
        totalCwAssigned,
        totalHwAssigned,
      },
      sessions,
      attendanceRecords: filteredAttendance,
    },
    students: visibleStudents,
    activity: history.events
      .filter((ev) => includeAllParticipants || rosterByUser.has((ev.usernameKey || normalizeUsername(ev.username || ''))))
      .slice(0, 80),
    trends: history.trends.slice(-60),
  };
}

function csvCell(val) {
  let str = val === null || val === undefined ? '' : String(val);
  // Protect spreadsheets against formula injection
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    str = `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildCsvExport(dashboard, { includeMatrix = false, section = '' } = {}) {
  let rows = (dashboard.students || []).filter((s) => s.inRoster);
  if (section) {
    rows = rows.filter((s) => s.section === section);
  }

  const activeChallenges = includeMatrix
    ? (dashboard.challenges || []).filter((c) => c.isActive)
    : [];

  const header = [
    'Rank',
    'Roll No',
    'Name',
    'Section',
    'HackerRank Username',
    'Status',
    'Score',
    'Solved (Tracked)',
    'Languages',
    'Time Taken (s)',
    'Last Active',
    ...activeChallenges.map((c) => c.name),
  ];

  const lines = [header.map(csvCell).join(',')];
  for (const s of rows) {
    const line = [
      s.rank ?? '',
      s.rollNo,
      s.name,
      s.section,
      s.username,
      s.status,
      s.score,
      s.solvedCount,
      s.languages.join(' / '),
      s.timeTaken ?? '',
      s.lastActiveAt,
      ...activeChallenges.map((c) => {
        const entry = s.challengeBreakdown?.[c.slug];
        return entry ? entry.score : '';
      }),
    ];
    lines.push(line.map(csvCell).join(','));
  }

  return '\uFEFF' + lines.join('\r\n');
}

function buildRosterCsvExport() {
  const roster = loadRoster();
  const header = ['Roll No', 'Name', 'HackerRank Username', 'Section', 'Notes'];
  const lines = [header.map(csvCell).join(',')];
  for (const r of roster) {
    lines.push([r.rollNo, r.name, r.username, r.section, r.notes].map(csvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

module.exports = {
  DATA_DIR,
  init,
  flush,
  close,
  getStorageMode,
  safeEqual,
  normalizeUsername,
  sanitizeContestSlug,
  extractTopic,
  loadConfig,
  updateConfig,
  loadRoster,
  saveRoster,
  upsertRosterEntries,
  deleteRosterEntry,
  parseRosterCsv,
  loadSnapshot,
  loadHistory,
  loadSessions,
  saveSession,
  loadAttendance,
  saveAttendance,
  ingestSnapshot,
  clearData,
  buildDashboardView,
  buildCsvExport,
  buildRosterCsvExport,
  csvCell,
};
