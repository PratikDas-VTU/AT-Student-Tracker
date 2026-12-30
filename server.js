'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const store = require('./lib/store');
const { buildUserscript, buildConsoleSnippet } = require('./lib/userscript');
const { createDirectPoller } = require('./lib/poller');

// Lightweight .env loader (no external dependency)
function loadDotEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    const content = fs.readFileSync(envPath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch {
    // Ignore malformed .env
  }
}

loadDotEnv();

const PORT = Math.max(1, Math.min(65535, Number(process.env.PORT) || 3000));
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY_BYTES = 8 * 1024 * 1024; // 8 MB max ingest payload

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.csv': 'text/csv; charset=utf-8',
};

let config = store.loadConfig();
const sseClients = new Set();

function broadcastEvent(eventName, data) {
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

const poller = createDirectPoller({
  getConfig: () => config,
  onIngest: (payload) => {
    const result = store.ingestSnapshot(payload, config);
    broadcastEvent('update', { syncedAt: result.syncedAt, newEvents: result.newEvents });
  },
});

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'self';"
  );
}

function sendJson(res, statusCode, body) {
  const json = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(json);
}

function sendText(res, statusCode, content, contentType, extraHeaders = {}) {
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(content);
}

function readBody(req, limitBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        req.destroy();
        const err = new Error('Payload too large');
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJsonBody(req, limitBytes = MAX_BODY_BYTES) {
  const raw = await readBody(req, limitBytes);
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('Invalid JSON body');
    err.statusCode = 400;
    throw err;
  }
}

function getHeader(req, name) {
  const val = req.headers[name.toLowerCase()];
  return Array.isArray(val) ? val[0] : (val || '');
}

function isAuthorizedAdmin(req, urlObj) {
  const candidate = getHeader(req, 'x-admin-key') || urlObj.searchParams.get('adminKey') || '';
  return store.safeEqual(candidate, config.adminKey);
}

function isAuthorizedIngest(req) {
  const candidate = getHeader(req, 'x-ingest-key') || '';
  return store.safeEqual(candidate, config.ingestKey) || store.safeEqual(candidate, config.adminKey);
}

function isAuthorizedView(req, urlObj) {
  if (!config.viewPin) return true;
  if (isAuthorizedAdmin(req, urlObj)) return true;
  const candidate = getHeader(req, 'x-view-pin') || urlObj.searchParams.get('pin') || '';
  return store.safeEqual(candidate, config.viewPin);
}

function getBaseUrl(req) {
  if (config.publicUrl) return config.publicUrl;
  const proto = getHeader(req, 'x-forwarded-proto').split(',')[0].trim() || 'http';
  const host = getHeader(req, 'x-forwarded-host').split(',')[0].trim() || getHeader(req, 'host') || `localhost:${PORT}`;
  const cleanHost = host.replace(/[^a-zA-Z0-9.:[\]-]/g, '');
  const cleanProto = proto === 'https' ? 'https' : 'http';
  return `${cleanProto}://${cleanHost}`;
}

function setIngestCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', 'https://www.hackerrank.com');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Ingest-Key');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function serveStatic(res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  let decoded;
  try {
    decoded = decodeURIComponent(safePath);
  } catch {
    return sendText(res, 400, 'Bad Request', 'text/plain; charset=utf-8');
  }
  const normalized = path.normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, '');
  const filePath = path.join(PUBLIC_DIR, normalized);

  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== path.join(PUBLIC_DIR, 'index.html')) {
    return sendText(res, 403, 'Forbidden', 'text/plain; charset=utf-8');
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      return sendText(res, 404, 'Not Found', 'text/plain; charset=utf-8');
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  setSecurityHeaders(res);

  let urlObj;
  try {
    urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    return sendJson(res, 400, { error: 'Invalid URL' });
  }

  const pathname = urlObj.pathname;
  const method = (req.method || 'GET').toUpperCase();

  try {
    // Health check
    if (pathname === '/api/health' && method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        contestSlug: config.contestSlug,
        storageMode: store.getStorageMode(),
        pinRequired: Boolean(config.viewPin),
        serverTime: new Date().toISOString(),
      });
    }

    // CORS preflight for browser ingest
    if (pathname === '/api/ingest' && method === 'OPTIONS') {
      setIngestCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    // Push live snapshot from Tampermonkey userscript / console snippet
    if (pathname === '/api/ingest' && method === 'POST') {
      setIngestCorsHeaders(res);
      if (!isAuthorizedIngest(req)) {
        return sendJson(res, 401, { error: 'Invalid or missing X-Ingest-Key' });
      }
      const payload = await readJsonBody(req);
      const result = store.ingestSnapshot(payload, config);
      broadcastEvent('update', { syncedAt: result.syncedAt, newEvents: result.newEvents });
      return sendJson(res, 200, result);
    }

    // Check view PIN status / unlock check
    if (pathname === '/api/auth-status' && method === 'GET') {
      return sendJson(res, 200, {
        pinRequired: Boolean(config.viewPin),
        viewAuthorized: isAuthorizedView(req, urlObj),
        adminAuthorized: isAuthorizedAdmin(req, urlObj),
      });
    }

    // Public read-only live dashboard payload (roster students only — never leaks other contest participants)
    if (pathname === '/api/dashboard' && method === 'GET') {
      if (!isAuthorizedView(req, urlObj)) {
        return sendJson(res, 401, { error: 'Teacher view PIN required', pinRequired: true });
      }
      const view = store.buildDashboardView(config, poller.getStatus(), { includeAllParticipants: false });
      return sendJson(res, 200, view);
    }

    // Server-Sent Events for instant live updates on teacher page
    if (pathname === '/api/events' && method === 'GET') {
      if (!isAuthorizedView(req, urlObj)) {
        return sendJson(res, 401, { error: 'Teacher view PIN required', pinRequired: true });
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, serverTime: new Date().toISOString() })}\n\n`);
      sseClients.add(res);
      const heartbeat = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(heartbeat);
          sseClients.delete(res);
        }
      }, 25_000);
      req.on('close', () => {
        clearInterval(heartbeat);
        sseClients.delete(res);
      });
      return;
    }

    // CSV export of current progress table (read-only)
    if (pathname === '/api/export.csv' && method === 'GET') {
      if (!isAuthorizedView(req, urlObj)) {
        return sendJson(res, 401, { error: 'Teacher view PIN required', pinRequired: true });
      }
      const includeMatrix = urlObj.searchParams.get('matrix') === '1';
      const section = urlObj.searchParams.get('section') || '';
      const view = store.buildDashboardView(config, poller.getStatus(), { includeAllParticipants: false });
      const csv = store.buildCsvExport(view, { includeMatrix, section });
      const dateStr = new Date().toISOString().slice(0, 10);
      return sendText(res, 200, csv, 'text/csv; charset=utf-8', {
        'Content-Disposition': `attachment; filename="${config.contestSlug}-progress-${dateStr}.csv"`,
      });
    }

    // Admin APIs (require ADMIN_KEY)
    if (pathname.startsWith('/api/admin/')) {
      if (!isAuthorizedAdmin(req, urlObj)) {
        return sendJson(res, 401, { error: 'Valid Admin Key required' });
      }

      if (pathname === '/api/admin/setup' && method === 'GET') {
        const baseUrl = getBaseUrl(req);
        return sendJson(res, 200, {
          contestSlug: config.contestSlug,
          publicUrl: config.publicUrl,
          detectedBaseUrl: baseUrl,
          ingestKey: config.ingestKey,
          viewPinSet: Boolean(config.viewPin),
          activeWindowMinutes: config.activeWindowMinutes,
          idleWindowMinutes: config.idleWindowMinutes,
          requiredAttendancePct: config.requiredAttendancePct || 75,
          storageMode: store.getStorageMode(),
          rosterCount: store.loadRoster().length,
          directPoller: poller.getStatus(),
          consoleSnippet: buildConsoleSnippet({
            baseUrl,
            contestSlug: config.contestSlug,
            ingestKey: config.ingestKey,
          }),
          userscriptUrl: `/api/admin/sync-script.user.js`,
        });
      }

      if (pathname === '/api/admin/sync-script.user.js' && method === 'GET') {
        const baseUrl = getBaseUrl(req);
        const script = buildUserscript({
          baseUrl,
          contestSlug: config.contestSlug,
          ingestKey: config.ingestKey,
        });
        return sendText(res, 200, script, 'application/javascript; charset=utf-8', {
          'Content-Disposition': `attachment; filename="at-student-tracker-${config.contestSlug}.user.js"`,
        });
      }

      if (pathname === '/api/admin/config' && method === 'POST') {
        const body = await readJsonBody(req, 100_000);
        config = store.updateConfig(body);
        broadcastEvent('update', { configChanged: true, serverTime: new Date().toISOString() });
        return sendJson(res, 200, {
          ok: true,
          contestSlug: config.contestSlug,
          publicUrl: config.publicUrl,
          ingestKey: config.ingestKey,
          viewPinSet: Boolean(config.viewPin),
          activeWindowMinutes: config.activeWindowMinutes,
          idleWindowMinutes: config.idleWindowMinutes,
          requiredAttendancePct: config.requiredAttendancePct || 75,
        });
      }

      // Save classwork (2) + homework (2) problem assignments or notes for a scheduled AT session
      if (pathname === '/api/admin/session' && method === 'POST') {
        const body = await readJsonBody(req, 100_000);
        const saved = store.saveSession(body);
        broadcastEvent('update', { sessionUpdated: saved.sessionKey });
        return sendJson(res, 200, { ok: true, session: saved });
      }

      // Save student attendance (P / A / OD) for a scheduled AT session
      if (pathname === '/api/admin/attendance' && method === 'POST') {
        const body = await readJsonBody(req, 200_000);
        const saved = store.saveAttendance(body.sessionKey, body.records);
        broadcastEvent('update', { attendanceUpdated: saved.sessionKey });
        return sendJson(res, 200, { ok: true, ...saved });
      }

      if (pathname === '/api/admin/roster' && method === 'GET') {
        return sendJson(res, 200, { roster: store.loadRoster() });
      }

      if (pathname === '/api/admin/roster/export.csv' && method === 'GET') {
        const csv = store.buildRosterCsvExport();
        return sendText(res, 200, csv, 'text/csv; charset=utf-8', {
          'Content-Disposition': `attachment; filename="class-roster-${config.contestSlug}.csv"`,
        });
      }

      if (pathname === '/api/admin/roster' && method === 'POST') {
        const body = await readJsonBody(req, 2 * 1024 * 1024);
        const mode = body.mode === 'replace' ? 'replace' : 'merge';
        let entries = [];
        if (typeof body.csv === 'string') {
          entries = store.parseRosterCsv(body.csv);
        } else if (Array.isArray(body.entries)) {
          entries = body.entries;
        } else if (body.entry && typeof body.entry === 'object') {
          entries = [body.entry];
        } else {
          return sendJson(res, 400, { error: 'Provide csv string, entries array, or entry object' });
        }
        if (entries.length === 0) {
          return sendJson(res, 400, { error: 'No valid student rows found (make sure HackerRank usernames are present)' });
        }
        const saved = store.upsertRosterEntries(entries, mode);
        if (poller.getStatus().enabled && !store.loadSnapshot()) {
          poller.pollOnce(true);
        }
        broadcastEvent('update', { rosterUpdated: true, rosterCount: saved.length });
        return sendJson(res, 200, { ok: true, imported: entries.length, rosterCount: saved.length, roster: saved });
      }

      if (pathname === '/api/admin/roster' && method === 'DELETE') {
        const username = urlObj.searchParams.get('username') || '';
        if (!username) {
          return sendJson(res, 400, { error: 'username query parameter required' });
        }
        const saved = store.deleteRosterEntry(username);
        broadcastEvent('update', { rosterUpdated: true, rosterCount: saved.length });
        return sendJson(res, 200, { ok: true, rosterCount: saved.length, roster: saved });
      }

      if (pathname === '/api/admin/ingest-manual' && method === 'POST') {
        const payload = await readJsonBody(req);
        const result = store.ingestSnapshot({ ...payload, source: payload.source || 'manual-json' }, config);
        broadcastEvent('update', { syncedAt: result.syncedAt, newEvents: result.newEvents });
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/admin/poll-now' && method === 'POST') {
        if (!poller.getStatus().enabled) {
          return sendJson(res, 400, { error: 'Direct polling is not enabled (HACKERRANK_COOKIE not set)' });
        }
        poller.pollOnce(true);
        return sendJson(res, 200, { ok: true, started: true });
      }

      if (pathname === '/api/admin/clear' && method === 'POST') {
        const body = await readJsonBody(req, 20_000);
        const target = ['snapshot', 'roster', 'all'].includes(body.target) ? body.target : 'snapshot';
        store.clearData(target);
        broadcastEvent('update', { cleared: target });
        return sendJson(res, 200, { ok: true, cleared: target });
      }

      return sendJson(res, 404, { error: 'Admin endpoint not found' });
    }

    if (method !== 'GET' && method !== 'HEAD') {
      return sendJson(res, 405, { error: 'Method Not Allowed' });
    }

    return serveStatic(res, pathname);
  } catch (err) {
    const status = err.statusCode || 500;
    return sendJson(res, status, { error: status === 500 ? 'Internal server error' : err.message });
  }
});

// Keep references clean when used in tests or CLI
if (require.main === module) {
  (async () => {
    const initInfo = await store.init();
    config = store.loadConfig();

    server.listen(PORT, HOST, () => {
      const localUrl = `http://localhost:${PORT}`;
      console.log('');
      console.log('====================================================');
      console.log('  AT Student Tracker — Live Contest Dashboard');
      console.log('====================================================');
      console.log(`  Teacher View : ${localUrl}`);
      console.log(`  Contest Slug : ${config.contestSlug}`);
      console.log(`  Storage      : ${initInfo.mode === 'postgres' ? 'PostgreSQL (persistent)' : 'local JSON (data/)'}`);
      console.log(`  Admin Key    : ${process.env.ADMIN_KEY ? '(set via ADMIN_KEY env var)' : config.adminKey}`);
      console.log(`  View PIN     : ${config.viewPin ? '(enabled)' : '(none — open read-only)'}`);
      console.log(`  Direct Poll  : ${poller.getStatus().enabled ? `enabled (every ${poller.getStatus().intervalSec}s)` : 'off (use Tampermonkey sync script)'}`);
      console.log('====================================================');
      console.log('');
      poller.start();
    });
  })().catch((err) => {
    console.error('Startup failed:', err);
    process.exit(1);
  });

  const shutdown = async () => {
    poller.stop();
    for (const client of sseClients) {
      try { client.end(); } catch {}
    }
    server.close(async () => {
      await store.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { server, poller };
