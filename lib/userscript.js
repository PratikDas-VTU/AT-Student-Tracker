'use strict';

function extractHostname(baseUrl) {
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return 'localhost';
  }
}

function buildUserscript({ baseUrl, contestSlug, ingestKey }) {
  const cleanBase = String(baseUrl || 'http://localhost:3000').replace(/\/+$/, '');
  const slug = String(contestSlug || 'iii-dsa-avel-tech');
  const host = extractHostname(cleanBase);
  const connects = Array.from(new Set([host, 'localhost', '127.0.0.1']));
  const connectLines = connects.map((c) => `// @connect      ${c}`).join('\n');

  const safeCfg = JSON.stringify({
    dashboardUrl: cleanBase,
    ingestEndpoint: `${cleanBase}/api/ingest`,
    contestSlug: slug,
    ingestKey: String(ingestKey || ''),
    fastIntervalSec: 45,
    matrixEveryNCycles: 3,
    challengePauseMs: 320,
  });

  return `// ==UserScript==
// @name         AT Student Tracker — Live HackerRank Sync (${slug})
// @namespace    https://github.com/at-student-tracker
// @version      1.0.0
// @description  Read-only sync of your authorized HackerRank contest leaderboard to the teacher dashboard. Never sends cookies, tokens, or emails.
// @match        https://www.hackerrank.com/contests/${slug}*
// @grant        GM_xmlhttpRequest
${connectLines}
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const CONFIG = ${safeCfg};
  const PAUSE_KEY = 'at_tracker_paused_' + CONFIG.contestSlug;
  let paused = localStorage.getItem(PAUSE_KEY) === '1';
  let cycle = 0;
  let syncing = false;
  let timerId = null;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function hrGet(path) {
    const res = await fetch('https://www.hackerrank.com' + path, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
    if (res.status === 401 || res.status === 403) {
      throw new Error('HackerRank auth required (HTTP ' + res.status + '). Please sign in.');
    }
    if (res.status === 429) {
      throw new Error('Rate limited by HackerRank (HTTP 429). Waiting for next cycle.');
    }
    if (!res.ok) {
      throw new Error('HackerRank returned HTTP ' + res.status + ' for ' + path);
    }
    return res.json();
  }

  async function fetchAllChallenges() {
    const all = [];
    let offset = 0;
    const limit = 50;
    while (offset < 500) {
      const data = await hrGet('/rest/contests/' + encodeURIComponent(CONFIG.contestSlug) + '/challenges?offset=' + offset + '&limit=' + limit);
      const batch = Array.isArray(data.models) ? data.models : [];
      batch.forEach((ch, idx) => {
        all.push({
          slug: ch.slug,
          name: ch.name,
          difficulty_name: ch.difficulty_name || '',
          max_score: ch.max_score,
          solved_count: ch.solved_count || 0,
          total_count: ch.total_count || 0,
          success_ratio: ch.success_ratio ?? null,
          order: offset + idx,
        });
      });
      const total = Number(data.total || all.length);
      offset += batch.length;
      if (batch.length === 0 || offset >= total) break;
      await sleep(220);
    }
    return all;
  }

  async function fetchAllLeaderboard(basePath) {
    const rows = [];
    let offset = 0;
    const limit = 100;
    let totalReported = 0;
    while (offset < 2000) {
      const data = await hrGet(basePath + '?offset=' + offset + '&limit=' + limit);
      const batch = Array.isArray(data.models) ? data.models : [];
      if (offset === 0) totalReported = Number(data.total || batch.length);
      for (const r of batch) {
        rows.push({
          hacker_id: r.hacker_id ?? null,
          hacker: r.hacker,
          rank: r.rank,
          index: r.index,
          score: r.score,
          time_taken: r.time_taken ?? null,
          timestamp: r.timestamp ?? null,
          submitted_at: r.submitted_at || '',
          country: r.country || '',
          level: r.level ?? null,
          language: r.language || '',
          worst_testcase_time: r.worst_testcase_time || '',
        });
      }
      offset += batch.length;
      if (batch.length === 0 || offset >= totalReported) break;
      await sleep(250);
    }
    return { rows, totalReported };
  }

  function postSnapshot(payload) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'POST',
        url: CONFIG.ingestEndpoint,
        headers: {
          'Content-Type': 'application/json',
          'X-Ingest-Key': CONFIG.ingestKey,
        },
        data: JSON.stringify(payload),
        timeout: 25000,
        onload: (resp) => {
          if (resp.status >= 200 && resp.status < 300) {
            try {
              resolve(JSON.parse(resp.responseText || '{}'));
            } catch {
              resolve({ ok: true });
            }
          } else {
            reject(new Error('Dashboard HTTP ' + resp.status + ': ' + (resp.responseText || '').slice(0, 160)));
          }
        },
        onerror: () => reject(new Error('Could not reach dashboard at ' + CONFIG.ingestEndpoint)),
        ontimeout: () => reject(new Error('Dashboard upload timed out')),
      });
    });
  }

  // Minimal floating status badge (strictly safe DOM creation)
  const box = document.createElement('div');
  box.id = 'at-tracker-sync-pill';
  box.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:99999;font-family:system-ui,-apple-system,sans-serif;font-size:12px;color:#0f172a;background:#ffffff;border:1px solid #cbd5e1;border-radius:12px;padding:10px 12px;box-shadow:0 10px 30px rgba(15,23,42,.14);display:flex;align-items:center;gap:10px;max-width:340px;';

  const dot = document.createElement('span');
  dot.style.cssText = 'width:8px;height:8px;border-radius:999px;background:#94a3b8;flex:none;';

  const infoWrap = document.createElement('div');
  infoWrap.style.cssText = 'display:flex;flex-direction:column;gap:1px;min-width:120px;';
  const titleEl = document.createElement('strong');
  titleEl.textContent = 'AT Student Tracker';
  titleEl.style.cssText = 'font-size:12px;line-height:1.2;';
  const statusEl = document.createElement('span');
  statusEl.textContent = paused ? 'Paused' : 'Starting sync...';
  statusEl.style.cssText = 'font-size:11px;color:#475569;line-height:1.2;';
  infoWrap.append(titleEl, statusEl);

  const btnSync = document.createElement('button');
  btnSync.type = 'button';
  btnSync.textContent = 'Sync';
  btnSync.style.cssText = 'border:1px solid #4f46e5;background:#4f46e5;color:#fff;border-radius:7px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;';

  const btnPause = document.createElement('button');
  btnPause.type = 'button';
  btnPause.textContent = paused ? 'Resume' : 'Pause';
  btnPause.style.cssText = 'border:1px solid #cbd5e1;background:#f8fafc;color:#334155;border-radius:7px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;';

  const openLink = document.createElement('a');
  openLink.href = CONFIG.dashboardUrl;
  openLink.target = '_blank';
  openLink.rel = 'noopener';
  openLink.textContent = 'Open';
  openLink.style.cssText = 'color:#4f46e5;font-weight:600;text-decoration:none;font-size:11px;';

  box.append(dot, infoWrap, btnSync, btnPause, openLink);
  document.body.appendChild(box);

  function setStatus(text, color) {
    statusEl.textContent = text;
    dot.style.background = color;
  }

  async function runSync(forceMatrix) {
    if (syncing) return;
    syncing = true;
    btnSync.disabled = true;
    const includeMatrix = Boolean(forceMatrix || cycle % CONFIG.matrixEveryNCycles === 0);
    setStatus(includeMatrix ? 'Full sync running...' : 'Syncing leaderboard...', '#f59e0b');

    try {
      const slugEnc = encodeURIComponent(CONFIG.contestSlug);
      const contestWrap = await hrGet('/rest/contests/' + slugEnc);
      const cm = contestWrap.model || {};
      const contest = {
        slug: cm.slug || CONFIG.contestSlug,
        name: cm.name || CONFIG.contestSlug,
        started: Boolean(cm.started),
        ended: Boolean(cm.ended),
        epoch_starttime: cm.epoch_starttime ?? null,
        epoch_endtime: cm.epoch_endtime ?? null,
        get_starttimeiso: cm.get_starttimeiso || '',
        get_endtimeiso: cm.get_endtimeiso || '',
        challenges_count: cm.challenges_count || 0,
      };

      const lb = await fetchAllLeaderboard('/rest/contests/' + slugEnc + '/leaderboard');
      const payload = {
        source: 'userscript',
        contest,
        leaderboard: lb.rows,
        totalLeaderboard: lb.totalReported,
      };

      if (includeMatrix) {
        const challenges = await fetchAllChallenges();
        payload.challenges = challenges;
        const active = challenges.filter((c) => c.total_count > 0);
        const challengeScores = {};
        let idx = 0;
        for (const ch of active) {
          idx++;
          setStatus('Problem ' + idx + '/' + active.length + '...', '#f59e0b');
          const chLb = await fetchAllLeaderboard('/rest/contests/' + slugEnc + '/challenges/' + encodeURIComponent(ch.slug) + '/leaderboard');
          challengeScores[ch.slug] = chLb.rows;
          await sleep(CONFIG.challengePauseMs);
        }
        payload.challengeScores = challengeScores;
      }

      const result = await postSnapshot(payload);
      cycle++;
      const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const extra = includeMatrix ? ' + ' + (result.matrixChallenges || 0) + ' probs' : '';
      setStatus('Synced ' + result.participants + ' users' + extra + ' @ ' + t, '#059669');
    } catch (err) {
      setStatus(err.message || 'Sync failed', '#e11d48');
      console.error('[AT Tracker]', err);
    } finally {
      syncing = false;
      btnSync.disabled = false;
    }
  }

  function scheduleNext() {
    if (timerId) clearTimeout(timerId);
    if (paused) return;
    timerId = setTimeout(async () => {
      if (!paused) await runSync(false);
      scheduleNext();
    }, CONFIG.fastIntervalSec * 1000);
  }

  btnSync.addEventListener('click', () => runSync(true));
  btnPause.addEventListener('click', () => {
    paused = !paused;
    localStorage.setItem(PAUSE_KEY, paused ? '1' : '0');
    btnPause.textContent = paused ? 'Resume' : 'Pause';
    if (paused) {
      if (timerId) clearTimeout(timerId);
      setStatus('Paused', '#94a3b8');
    } else {
      runSync(false).then(scheduleNext);
    }
  });

  if (!paused) {
    runSync(true).then(scheduleNext);
  }
})();
`;
}

function buildConsoleSnippet({ baseUrl, contestSlug, ingestKey }) {
  const cleanBase = String(baseUrl || 'http://localhost:3000').replace(/\/+$/, '');
  const slug = String(contestSlug || 'iii-dsa-avel-tech');
  return `(async () => {
  const SLUG = ${JSON.stringify(slug)};
  const ENDPOINT = ${JSON.stringify(`${cleanBase}/api/ingest`)};
  const KEY = ${JSON.stringify(String(ingestKey || ''))};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const j = async (p) => { const r = await fetch('https://www.hackerrank.com' + p, { credentials: 'include' }); if (!r.ok) throw new Error(r.status + ' ' + p); return r.json(); };
  const all = async (p, lim = 100) => { let out = [], off = 0, tot = 0; while (off < 2000) { const d = await j(p + '?offset=' + off + '&limit=' + lim); const m = d.models || []; if (off === 0) tot = d.total || m.length; out.push(...m); off += m.length; if (!m.length || off >= tot) break; await sleep(200); } return { out, tot }; };
  const c = (await j('/rest/contests/' + SLUG)).model || {};
  const lb = await all('/rest/contests/' + SLUG + '/leaderboard', 100);
  const chs = await all('/rest/contests/' + SLUG + '/challenges', 50);
  const challengeScores = {};
  for (const ch of chs.out.filter((x) => x.total_count > 0)) {
    const cl = await all('/rest/contests/' + SLUG + '/challenges/' + ch.slug + '/leaderboard', 100);
    challengeScores[ch.slug] = cl.out;
    await sleep(300);
  }
  const resp = await fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ingest-Key': KEY }, body: JSON.stringify({ source: 'console', contest: c, leaderboard: lb.out, totalLeaderboard: lb.tot, challenges: chs.out, challengeScores }) });
  console.log('AT Tracker upload:', resp.status, await resp.json());
})();`;
}

module.exports = { buildUserscript, buildConsoleSnippet };
