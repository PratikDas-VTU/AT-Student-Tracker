'use strict';

/**
 * Optional server-side direct poller.
 * ONLY active when HACKERRANK_COOKIE is explicitly configured in the server environment.
 * The cookie is never logged, persisted to disk, or exposed via any API endpoint.
 */
function createDirectPoller({ getConfig, onIngest }) {
  const cookie = (process.env.HACKERRANK_COOKIE || '').trim();
  const intervalSec = Math.max(20, Math.min(600, Number(process.env.POLL_INTERVAL_SECONDS) || 45));
  const matrixEvery = Math.max(1, Math.min(20, Number(process.env.CHALLENGE_POLL_EVERY) || 3));

  const state = {
    enabled: Boolean(cookie),
    intervalSec,
    running: false,
    cycle: 0,
    lastAttemptAt: null,
    lastSuccessAt: null,
    lastError: '',
    authExpired: false,
  };

  let timer = null;
  let stopped = false;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function hrGet(apiPath) {
    const res = await fetch(`https://www.hackerrank.com${apiPath}`, {
      headers: {
        Cookie: cookie,
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (ATStudentTracker local authorized sync)',
      },
    });
    if (res.status === 401 || res.status === 403) {
      const err = new Error(`HackerRank auth rejected (HTTP ${res.status}). Refresh HACKERRANK_COOKIE.`);
      err.authExpired = true;
      throw err;
    }
    if (res.status === 429) {
      const err = new Error('HackerRank rate limit hit (HTTP 429). Backing off.');
      err.backoffMs = 120_000;
      throw err;
    }
    if (!res.ok) {
      throw new Error(`HackerRank HTTP ${res.status} on ${apiPath}`);
    }
    return res.json();
  }

  async function fetchPaginated(basePath, limit = 100) {
    const models = [];
    let offset = 0;
    let total = 0;
    while (offset < 2000) {
      const data = await hrGet(`${basePath}?offset=${offset}&limit=${limit}`);
      const batch = Array.isArray(data.models) ? data.models : [];
      if (offset === 0) total = Number(data.total || batch.length);
      models.push(...batch);
      offset += batch.length;
      if (batch.length === 0 || offset >= total) break;
      await sleep(250);
    }
    return { models, total };
  }

  async function pollOnce(forceMatrix = false) {
    if (!state.enabled || state.running || state.authExpired) return;
    state.running = true;
    state.lastAttemptAt = new Date().toISOString();
    let nextDelayMs = intervalSec * 1000;

    try {
      const cfg = getConfig();
      const slug = encodeURIComponent(cfg.contestSlug);
      const includeMatrix = Boolean(forceMatrix || state.cycle % matrixEvery === 0);

      const contestWrap = await hrGet(`/rest/contests/${slug}`);
      const lb = await fetchPaginated(`/rest/contests/${slug}/leaderboard`, 100);

      const payload = {
        source: 'server-poller',
        contest: contestWrap.model || {},
        leaderboard: lb.models,
        totalLeaderboard: lb.total,
      };

      if (includeMatrix) {
        const ch = await fetchPaginated(`/rest/contests/${slug}/challenges`, 50);
        payload.challenges = ch.models;
        const challengeScores = {};
        const active = ch.models.filter((c) => Number(c.total_count || 0) > 0);
        for (const item of active) {
          const chLb = await fetchPaginated(`/rest/contests/${slug}/challenges/${encodeURIComponent(item.slug)}/leaderboard`, 100);
          challengeScores[item.slug] = chLb.models;
          await sleep(350);
        }
        payload.challengeScores = challengeScores;
      }

      onIngest(payload);
      state.cycle++;
      state.lastSuccessAt = new Date().toISOString();
      state.lastError = '';
    } catch (err) {
      state.lastError = err.message || 'Poll failed';
      if (err.authExpired) {
        state.authExpired = true;
      } else if (err.backoffMs) {
        nextDelayMs = err.backoffMs;
      }
    } finally {
      state.running = false;
      if (!stopped && !state.authExpired) {
        timer = setTimeout(() => pollOnce(false), nextDelayMs);
      }
    }
  }

  function start() {
    if (!state.enabled) return;
    stopped = false;
    pollOnce(true);
  }

  function stop() {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = null;
  }

  function getStatus() {
    return {
      enabled: state.enabled,
      intervalSec: state.intervalSec,
      running: state.running,
      lastAttemptAt: state.lastAttemptAt,
      lastSuccessAt: state.lastSuccessAt,
      lastError: state.lastError,
      authExpired: state.authExpired,
    };
  }

  return { start, stop, pollOnce, getStatus };
}

module.exports = { createDirectPoller };
