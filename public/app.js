'use strict';

(() => {
  const THEME_KEY = 'at_tracker_theme';
  const VIEW_PIN_KEY = 'at_tracker_view_pin';
  const ADMIN_KEY_STORAGE = 'at_tracker_admin_key';

  const state = {
    data: null,
    demoMode: false,
    view: 'table', // 'table' | 'matrix' | 'activity'
    statusFilter: 'all', // 'all' | 'active' | 'idle' | 'not_started' | 'unmapped'
    topicFilter: '',
    scope: 'roster', // 'roster' | 'all'
    section: '',
    search: '',
    sort: 'rank',
    matrixMode: 'class', // 'class' | 'active' | 'all'
    showEmptyTopics: false,
    sessionFilter: 'active',
    selectedSessionKey: null,
    editingSession: false,
    attSessionKey: null,
    attDraft: {},
    viewPin: sessionStorage.getItem(VIEW_PIN_KEY) || '',
    adminKey: sessionStorage.getItem(ADMIN_KEY_STORAGE) || '',
    adminSetup: null,
    roster: [],
    sse: null,
    pollTimer: null,
    selectedStudentKey: null,
    highlightChallengeSlug: null,
  };

  // ---------- Safe DOM Helpers ----------
  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = String(v);
      else if (k === 'title') node.title = String(v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (k === 'dataset' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = dv;
      } else {
        node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
      if (child === null || child === undefined || child === false) continue;
      if (typeof child === 'string' || typeof child === 'number') {
        node.appendChild(document.createTextNode(String(child)));
      } else {
        node.appendChild(child);
      }
    }
    return node;
  }

  function $(id) {
    return document.getElementById(id);
  }

  let toastTimer = null;
  function showToast(msg) {
    const node = $('toast');
    node.textContent = msg;
    node.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.add('hidden'), 3200);
  }

  // ---------- Formatting ----------
  function formatRelative(isoOrMs) {
    if (!isoOrMs) return '—';
    const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
    if (!Number.isFinite(ms)) return '—';
    const diffSec = Math.round((Date.now() - ms) / 1000);
    if (diffSec < 10) return 'just now';
    if (diffSec < 60) return `${diffSec}s ago`;
    const min = Math.floor(diffSec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 48) return `${hr}h ${min % 60}m ago`;
    const days = Math.floor(hr / 24);
    return `${days}d ago`;
  }

  function formatTestcaseTime(val) {
    if (!val) return '';
    const n = Number(val);
    if (!Number.isFinite(n)) return String(val);
    return n < 1 ? `${Math.round(n * 1000)} ms` : `${n.toFixed(2)}s`;
  }

  function formatDuration(seconds) {
    if (seconds === null || seconds === undefined || !Number.isFinite(Number(seconds)) || seconds < 0) return '—';
    const s = Math.round(Number(seconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
    if (m > 0) return `${m}m ${String(rem).padStart(2, '0')}s`;
    return `${rem}s`;
  }

  function formatScore(val) {
    const n = Number(val || 0);
    return Number.isInteger(n) ? String(n) : n.toFixed(1);
  }

  function statusMeta(status) {
    switch (status) {
      case 'active': return { label: 'Active', cls: 'badge-emerald' };
      case 'recent': return { label: 'Recent', cls: 'badge-indigo' };
      case 'idle': return { label: 'Idle', cls: 'badge-amber' };
      case 'started_zero': return { label: '0 pts', cls: 'badge-amber' };
      case 'not_synced': return { label: 'Not synced', cls: 'badge-neutral' };
      default: return { label: 'Not Started', cls: 'badge-rose' };
    }
  }

  function langDisplay(lang) {
    const map = {
      cpp: 'C++', cpp14: 'C++14', cpp20: 'C++20', c: 'C',
      python: 'Py2', python3: 'Python', pypy3: 'PyPy3',
      java: 'Java', java8: 'Java 8', java15: 'Java 15',
      javascript: 'JS', typescript: 'TS', csharp: 'C#', go: 'Go',
    };
    return map[String(lang || '').toLowerCase()] || String(lang || '');
  }

  // ---------- Theme (strictly Light by default) ----------
  function syncThemeLabel() {
    const isDark = document.documentElement.dataset.theme === 'dark';
    const lbl = $('nav-theme-label');
    if (lbl) lbl.textContent = isDark ? 'Light Mode' : 'Dark Mode';
  }

  function toggleTheme() {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem(THEME_KEY, next);
    syncThemeLabel();
  }

  function initTheme() {
    const saved = localStorage.getItem(THEME_KEY);
    document.documentElement.dataset.theme = saved === 'dark' ? 'dark' : 'light';
    syncThemeLabel();
    $('btn-theme').addEventListener('click', toggleTheme);
  }

  // ---------- API Helpers ----------
  function viewHeaders() {
    const h = {};
    if (state.viewPin) h['X-View-Pin'] = state.viewPin;
    return h;
  }

  function adminHeaders(extra = {}) {
    return { 'X-Admin-Key': state.adminKey, ...extra };
  }

  async function fetchDashboard() {
    if (state.demoMode) return;
    try {
      const res = await fetch('/api/dashboard', { headers: viewHeaders(), cache: 'no-store' });
      if (res.status === 401) {
        showPinGate(true);
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      showPinGate(false);
      state.data = await res.json();
      if (!state.data.hasRoster) {
        state.scope = 'all';
      }
      renderAll();
      if (!state.sse) connectSSE();
    } catch (err) {
      updateSyncStatusError(err.message || 'Connection error');
    }
  }

  function showPinGate(visible, errorMsg = '') {
    $('pin-gate').classList.toggle('hidden', !visible);
    const errEl = $('pin-error');
    if (errorMsg) {
      errEl.textContent = errorMsg;
      errEl.classList.remove('hidden');
    } else {
      errEl.classList.add('hidden');
    }
  }

  function connectSSE() {
    if (state.sse) {
      state.sse.close();
      state.sse = null;
    }
    if (state.demoMode) return;
    const qs = state.viewPin ? `?pin=${encodeURIComponent(state.viewPin)}` : '';
    const es = new EventSource(`/api/events${qs}`);
    es.addEventListener('update', () => {
      fetchDashboard();
    });
    es.onerror = () => {
      // EventSource automatically retries; keep polling fallback active
    };
    state.sse = es;
  }

  function disconnectSSE() {
    if (state.sse) {
      state.sse.close();
      state.sse = null;
    }
  }

  async function triggerDownload(url, headers, fallbackName) {
    const res = await fetch(url, { headers });
    if (!res.ok) {
      const msg = await res.text().catch(() => '');
      throw new Error(msg || `HTTP ${res.status}`);
    }
    const blob = await res.blob();
    const disp = res.headers.get('Content-Disposition') || '';
    const match = disp.match(/filename="([^"]+)"/i);
    const filename = match ? match[1] : fallbackName;
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
  }

  // ---------- Fictional Demo Data (purely client-side) ----------
  function buildDemoData() {
    const now = Date.now();
    const challenges = [
      { slug: 'll-insert', name: 'Linked List - Product ID Insertion in Inventory', shortTitle: 'Product ID Insertion', topic: 'Linked List', maxScore: 10, solvedCount: 8, totalCount: 9, isActive: true, difficulty: 'Medium' },
      { slug: 'll-task', name: 'Linked List - Task ID Management System', shortTitle: 'Task ID Management', topic: 'Linked List', maxScore: 10, solvedCount: 7, totalCount: 8, isActive: true, difficulty: 'Medium' },
      { slug: 'll-pos', name: 'Linked List - Adding a Task at a Specific Position', shortTitle: 'Insert at Position', topic: 'Linked List', maxScore: 10, solvedCount: 5, totalCount: 6, isActive: true, difficulty: 'Medium' },
      { slug: 'll-del', name: 'Linked List - Deleting Tasks in a Task Management System', shortTitle: 'Deleting Tasks', topic: 'Linked List', maxScore: 10, solvedCount: 4, totalCount: 5, isActive: true, difficulty: 'Medium' },
      { slug: 'll-rev', name: 'Linked List - Reversing a Playlist', shortTitle: 'Reversing a Playlist', topic: 'Linked List', maxScore: 10, solvedCount: 3, totalCount: 3, isActive: true, difficulty: 'Medium' },
      { slug: 'st-bag', name: 'Stack - Airport Baggage Handling System', shortTitle: 'Airport Baggage', topic: 'Stack', maxScore: 10, solvedCount: 2, totalCount: 3, isActive: true, difficulty: 'Medium' },
      { slug: 'st-undo', name: 'Stack - Undo Operation in a Text Editor', shortTitle: 'Undo Operation', topic: 'Stack', maxScore: 10, solvedCount: 1, totalCount: 1, isActive: true, difficulty: 'Medium' },
      { slug: 'q-ticket', name: 'Queue - Ticket Booking System', shortTitle: 'Ticket Booking', topic: 'Queue', maxScore: 10, solvedCount: 0, totalCount: 0, isActive: false, difficulty: 'Medium' },
    ];

    const raw = [
      { rollNo: 'DEMO-01', name: 'Ananya Sharma (Demo)', username: 'ananya_demo', section: 'CSE-A', rank: 1, score: 70, minsAgo: 2, timeTaken: 2450, delta: 10, lang: 'cpp', solved: 7, partial: 0 },
      { rollNo: 'DEMO-02', name: 'Rohan Iyer (Demo)', username: 'rohan_demo', section: 'CSE-A', rank: 2, score: 60, minsAgo: 5, timeTaken: 2890, delta: 10, lang: 'python3', solved: 6, partial: 0 },
      { rollNo: 'DEMO-03', name: 'Meera Nair (Demo)', username: 'meera_demo', section: 'CSE-B', rank: 3, score: 50, minsAgo: 9, timeTaken: 3120, delta: 0, lang: 'java', solved: 5, partial: 0 },
      { rollNo: 'DEMO-04', name: 'Karthik Reddy (Demo)', username: 'karthik_demo', section: 'CSE-A', rank: 4, score: 45, minsAgo: 18, timeTaken: 3410, delta: 5, lang: 'cpp', solved: 4, partial: 1 },
      { rollNo: 'DEMO-05', name: 'Divya Menon (Demo)', username: 'divya_demo', section: 'CSE-B', rank: 5, score: 40, minsAgo: 42, timeTaken: 2100, delta: 0, lang: 'python3', solved: 4, partial: 0 },
      { rollNo: 'DEMO-06', name: 'Arjun Patel (Demo)', username: 'arjun_demo', section: 'CSE-B', rank: 6, score: 30, minsAgo: 65, timeTaken: 1980, delta: 0, lang: 'c', solved: 3, partial: 0 },
      { rollNo: 'DEMO-07', name: 'Sneha Verma (Demo)', username: 'sneha_demo', section: 'CSE-A', rank: 7, score: 20, minsAgo: 120, timeTaken: 1540, delta: 0, lang: 'java', solved: 2, partial: 0 },
      { rollNo: 'DEMO-08', name: 'Vikram Rao (Demo)', username: 'vikram_demo', section: 'CSE-B', rank: 8, score: 10, minsAgo: 8, timeTaken: 820, delta: 10, lang: 'cpp', solved: 1, partial: 0 },
      { rollNo: 'DEMO-09', name: 'Nisha Gupta (Demo)', username: 'nisha_demo', section: 'CSE-A', rank: null, score: 0, minsAgo: null, timeTaken: null, delta: 0, lang: '', solved: 0, partial: 0 },
      { rollNo: 'DEMO-10', name: 'Siddharth Das (Demo)', username: 'sid_demo', section: 'CSE-B', rank: null, score: 0, minsAgo: null, timeTaken: null, delta: 0, lang: '', solved: 0, partial: 0 },
    ];

    const students = raw.map((r) => {
      const chMap = {};
      for (let i = 0; i < r.solved; i++) {
        const ch = challenges[i];
        chMap[ch.slug] = {
          score: 10, maxScore: 10, solved: true, partial: false,
          language: r.lang, worstTestcaseTime: '0.02s',
          submittedAt: new Date(now - (r.minsAgo + i * 6) * 60_000).toISOString(),
          submittedAtMs: now - (r.minsAgo + i * 6) * 60_000,
        };
      }
      if (r.partial > 0) {
        const ch = challenges[r.solved];
        chMap[ch.slug] = {
          score: 5, maxScore: 10, solved: false, partial: true,
          language: r.lang, worstTestcaseTime: '0.08s',
          submittedAt: new Date(now - r.minsAgo * 60_000).toISOString(),
          submittedAtMs: now - r.minsAgo * 60_000,
        };
      }
      const status = r.score === 0 ? 'not_started' : r.minsAgo <= 15 ? 'active' : r.minsAgo <= 30 ? 'recent' : 'idle';
      return {
        username: r.username,
        usernameKey: r.username,
        name: r.name,
        rollNo: r.rollNo,
        section: r.section,
        inRoster: true,
        onLeaderboard: r.score > 0,
        rank: r.rank,
        score: r.score,
        recentDelta: r.delta,
        timeTaken: r.timeTaken,
        lastActiveMs: r.minsAgo !== null ? now - r.minsAgo * 60_000 : null,
        lastActiveAt: r.minsAgo !== null ? new Date(now - r.minsAgo * 60_000).toISOString() : '',
        solvedCount: r.solved,
        partialCount: r.partial,
        languages: r.lang ? [r.lang] : [],
        status,
        challengeBreakdown: chMap,
      };
    });

    return {
      serverTime: new Date(now).toISOString(),
      contestSlug: 'iii-dsa-avel-tech',
      contest: { slug: 'iii-dsa-avel-tech', name: 'III DSA | Vel Tech', started: true, ended: false, challengesCount: 112 },
      sync: {
        hasData: true, syncedAt: new Date(now - 14_000).toISOString(),
        challengeMatrixSyncedAt: new Date(now - 14_000).toISOString(),
        source: 'demo', totalLeaderboardReported: 8, matrixChallengesCount: 7,
        activeWindowMinutes: 15, idleWindowMinutes: 30, directPoller: null,
      },
      hasRoster: true,
      sections: ['CSE-A', 'CSE-B'],
      summary: {
        trackedTotal: 10, rosterTotal: 10, leaderboardTotal: 8,
        startedCount: 8, notStartedCount: 2, activeNowCount: 4, unmappedCount: 0,
        avgScore: 32.5, medianScore: 35, topScore: 70, totalChallenges: 112, activeChallenges: 7,
      },
      challenges,
      topics: [
        { topic: 'Linked List', totalChallenges: 5, activeChallenges: 5, totalSolves: 27, slugs: challenges.slice(0, 5).map((c) => c.slug) },
        { topic: 'Stack', totalChallenges: 2, activeChallenges: 2, totalSolves: 3, slugs: challenges.slice(5, 7).map((c) => c.slug) },
        { topic: 'Queue', totalChallenges: 1, activeChallenges: 0, totalSolves: 0, slugs: ['q-ticket'] },
      ],
      students,
      activity: [
        { id: '1', type: 'solved', name: 'Ananya Sharma (Demo)', rollNo: 'DEMO-01', challengeName: 'Stack - Undo Operation in a Text Editor', delta: 10, language: 'cpp', at: new Date(now - 2 * 60_000).toISOString() },
        { id: '2', type: 'solved', name: 'Rohan Iyer (Demo)', rollNo: 'DEMO-02', challengeName: 'Stack - Airport Baggage Handling System', delta: 10, language: 'python3', at: new Date(now - 5 * 60_000).toISOString() },
        { id: '3', type: 'solved', name: 'Vikram Rao (Demo)', rollNo: 'DEMO-08', challengeName: 'Linked List - Product ID Insertion in Inventory', delta: 10, language: 'cpp', at: new Date(now - 8 * 60_000).toISOString() },
        { id: '4', type: 'partial', name: 'Karthik Reddy (Demo)', rollNo: 'DEMO-04', challengeName: 'Linked List - Reversing a Playlist', delta: 5, language: 'cpp', at: new Date(now - 18 * 60_000).toISOString() },
      ],
      trends: [
        { t: now - 30 * 60_000, avgScore: 14 },
        { t: now - 25 * 60_000, avgScore: 18 },
        { t: now - 20 * 60_000, avgScore: 22 },
        { t: now - 15 * 60_000, avgScore: 24 },
        { t: now - 10 * 60_000, avgScore: 28 },
        { t: now - 5 * 60_000, avgScore: 30.5 },
        { t: now, avgScore: 32.5 },
      ],
    };
  }

  // ---------- Filtering & Sorting ----------
  function getFilteredStudents() {
    const d = state.data;
    if (!d) return [];
    let list = [...(d.students || [])];

    if (state.statusFilter === 'unmapped') {
      list = list.filter((s) => !s.inRoster && s.onLeaderboard);
    } else if (state.scope === 'roster' && d.hasRoster) {
      list = list.filter((s) => s.inRoster);
    }

    if (state.section) {
      list = list.filter((s) => s.section === state.section);
    }

    if (state.statusFilter === 'active') {
      list = list.filter((s) => s.status === 'active');
    } else if (state.statusFilter === 'idle') {
      list = list.filter((s) => s.status === 'idle' || s.status === 'recent');
    } else if (state.statusFilter === 'not_started') {
      list = list.filter((s) => s.status === 'not_started' || s.status === 'not_synced' || s.status === 'started_zero');
    }

    if (state.topicFilter) {
      const topicObj = (d.topics || []).find((t) => t.topic === state.topicFilter);
      const slugs = new Set(topicObj ? topicObj.slugs : []);
      list = list.filter((s) => Object.keys(s.challengeBreakdown || {}).some((sl) => slugs.has(sl)));
    }

    const q = state.search.trim().toLowerCase();
    if (q) {
      list = list.filter((s) =>
        (s.name || '').toLowerCase().includes(q) ||
        (s.rollNo || '').toLowerCase().includes(q) ||
        (s.username || '').toLowerCase().includes(q) ||
        (s.section || '').toLowerCase().includes(q)
      );
    }

    list.sort((a, b) => {
      switch (state.sort) {
        case 'overall_desc':
          if ((b.overallScore || 0) !== (a.overallScore || 0)) return (b.overallScore || 0) - (a.overallScore || 0);
          return b.score - a.score;
        case 'score_desc':
          if (b.score !== a.score) return b.score - a.score;
          return (a.timeTaken ?? Infinity) - (b.timeTaken ?? Infinity);
        case 'solved_desc':
          if (b.solvedCount !== a.solvedCount) return b.solvedCount - a.solvedCount;
          return b.score - a.score;
        case 'active_desc':
          return (b.lastActiveMs || 0) - (a.lastActiveMs || 0);
        case 'name_asc':
          return a.name.localeCompare(b.name);
        case 'roll_asc':
          return (a.rollNo || 'ZZZ').localeCompare(b.rollNo || 'ZZZ', undefined, { numeric: true });
        default: // rank
          if (a.rank && b.rank && a.rank !== b.rank) return a.rank - b.rank;
          if (a.rank && !b.rank) return -1;
          if (!a.rank && b.rank) return 1;
          if (b.score !== a.score) return b.score - a.score;
          return a.name.localeCompare(b.name);
      }
    });

    return list;
  }

  // ---------- Rendering ----------
  function updateSyncStatusError(msg) {
    $('sync-dot').className = 'pulse-dot error';
    $('sync-text').textContent = `Offline: ${msg}`;
  }

  function renderHeader() {
    const d = state.data;
    const slug = d?.contestSlug || 'iii-dsa-avel-tech';
    const hrUrl = `https://www.hackerrank.com/contests/${encodeURIComponent(slug)}/challenges`;
    $('contest-title').textContent = d?.contest?.name || slug;
    $('contest-link').href = hrUrl;
    const navHr = $('nav-hackerrank');
    if (navHr) navHr.href = hrUrl;

    const badge = $('contest-status-badge');
    if (!d?.sync?.hasData) {
      badge.className = 'badge badge-neutral';
      badge.textContent = 'Waiting for Sync';
      $('sync-dot').className = 'pulse-dot';
      $('sync-text').textContent = 'No snapshot yet';
      return;
    }

    if (d.contest?.ended) {
      badge.className = 'badge badge-neutral';
      badge.textContent = 'Ended';
    } else if (d.contest?.started) {
      badge.className = 'badge badge-emerald';
      badge.textContent = 'Live Contest';
    } else {
      badge.className = 'badge badge-amber';
      badge.textContent = 'Upcoming';
    }

    const ageMs = d.sync.syncedAt ? Date.now() - Date.parse(d.sync.syncedAt) : Infinity;
    if (d.sync.directPoller?.authExpired) {
      $('sync-dot').className = 'pulse-dot error';
      $('sync-text').textContent = 'HackerRank cookie expired';
    } else if (ageMs < 120_000) {
      $('sync-dot').className = 'pulse-dot live';
      $('sync-text').textContent = `Synced ${formatRelative(d.sync.syncedAt)}`;
    } else {
      $('sync-dot').className = 'pulse-dot stale';
      $('sync-text').textContent = `Last sync ${formatRelative(d.sync.syncedAt)}`;
    }
  }

  function getScopedStudents() {
    const d = state.data;
    if (!d) return [];
    let list = (d.students || []).filter((s) => s.inRoster);
    if (state.section) {
      list = list.filter((s) => s.section === state.section);
    }
    return list;
  }

  function isClassScoped() {
    return true;
  }

  function computeScopedChallengeStats(scopedStudents) {
    const map = new Map();
    for (const s of scopedStudents) {
      for (const [slug, entry] of Object.entries(s.challengeBreakdown || {})) {
        if (!map.has(slug)) map.set(slug, { solved: 0, attempted: 0 });
        const st = map.get(slug);
        st.attempted++;
        if (entry.solved) st.solved++;
      }
    }
    return map;
  }

  function getFilteredActivity() {
    const d = state.data;
    if (!d) return [];
    const events = d.activity || [];
    if (!isClassScoped() && !state.section) return events;
    const allowedKeys = new Set(getScopedStudents().map((s) => s.usernameKey));
    return events.filter((ev) => allowedKeys.has((ev.usernameKey || ev.username || '').toLowerCase()));
  }

  function renderKPIs() {
    const d = state.data;
    const classMode = isClassScoped();
    const scoped = getScopedStudents();
    const chStats = computeScopedChallengeStats(scoped);
    const startedCount = scoped.filter((s) => s.onLeaderboard && s.score > 0).length;
    const notStartedCount = scoped.filter((s) => !s.onLeaderboard || s.score === 0).length;
    const activeNowCount = scoped.filter((s) => s.status === 'active').length;
    const scores = scoped.filter((s) => s.onLeaderboard).map((s) => s.score).sort((a, b) => a - b);
    const avgScore = scoped.length ? Math.round((scoped.reduce((a, b) => a + b.score, 0) / scoped.length) * 100) / 100 : 0;
    const topScore = scores.length ? scores[scores.length - 1] : 0;
    const medianScore = scores.length
      ? (scores.length % 2 === 1 ? scores[(scores.length - 1) / 2] : Math.round(((scores[scores.length / 2 - 1] + scores[scores.length / 2]) / 2) * 100) / 100)
      : 0;
    const s = d.summary;
    const sync = d.sync;

    $('kpi-tracked-label').textContent = classMode
      ? (state.section ? state.section : 'Tracked')
      : 'Participants';
    $('kpi-tracked').textContent = `${startedCount} / ${scoped.length}`;
    $('kpi-tracked-sub').textContent = classMode
      ? `${sync.totalLeaderboardReported || s.leaderboardTotal} total`
      : (d.hasRoster ? `${s.rosterTotal} in roster` : 'Add IDs in Roster');
    $('kpi-active').textContent = String(activeNowCount);
    $('kpi-active-sub').textContent = `Last ${sync.activeWindowMinutes || 15} min`;
    $('kpi-not-started').textContent = String(notStartedCount);
    $('kpi-not-started-sub').textContent = notStartedCount === 0 ? 'Everyone started!' : 'Score 0 or missing';
    $('kpi-avg').textContent = formatScore(avgScore);
    $('kpi-avg-sub').textContent = `Top: ${formatScore(topScore)} · Median: ${formatScore(medianScore)}`;
    if (classMode) {
      $('kpi-problems-label').textContent = 'Problems';
      $('kpi-problems').textContent = String(chStats.size);
      $('kpi-problems-sub').textContent = `of ${s.totalChallenges} total`;
    } else {
      $('kpi-problems-label').textContent = 'Problems';
      $('kpi-problems').textContent = String(s.activeChallenges);
      $('kpi-problems-sub').textContent = `of ${s.totalChallenges} total`;
    }
  }

  function renderTopics() {
    const d = state.data;
    const topics = (d.topics || []).filter((t) => t.totalChallenges > 0);
    const strip = $('topic-strip');
    if (topics.length === 0) {
      strip.classList.add('hidden');
      return;
    }
    strip.classList.remove('hidden');
    $('btn-clear-topic').classList.toggle('hidden', !state.topicFilter);

    const classMode = isClassScoped();
    const scoped = getScopedStudents();
    const chStats = computeScopedChallengeStats(scoped);
    const scopeBadge = $('topic-scope-badge');
    if (classMode) {
      scopeBadge.className = 'badge badge-indigo';
      scopeBadge.textContent = state.section
        ? `${state.section} (${scoped.length})`
        : `Your Class (${scoped.length} student${scoped.length === 1 ? '' : 's'})`;
    } else {
      scopeBadge.className = 'badge badge-neutral';
      scopeBadge.textContent = `Whole Contest (${d.sync.totalLeaderboardReported || d.summary.leaderboardTotal})`;
    }

    const enriched = topics.map((t) => {
      if (!classMode) {
        return {
          ...t,
          displayNum: t.activeChallenges,
          displaySolves: t.totalSolves,
          solveLabel: `${t.totalSolves} college solve${t.totalSolves === 1 ? '' : 's'}`,
          tip: `${t.topic}: ${t.activeChallenges}/${t.totalChallenges} problems attempted college-wide (${t.totalSolves} total solves)`,
        };
      }
      let classAttempted = 0;
      let classSolves = 0;
      for (const slug of t.slugs || []) {
        const st = chStats.get(slug);
        if (st && st.attempted > 0) classAttempted++;
        if (st) classSolves += st.solved;
      }
      const possible = scoped.length * t.totalChallenges;
      return {
        ...t,
        displayNum: classAttempted,
        displaySolves: classSolves,
        solveLabel: `${classSolves} class solve${classSolves === 1 ? '' : 's'}`,
        tip: `${t.topic}: ${classAttempted}/${t.totalChallenges} problems attempted by your class · ${classSolves}/${possible} class solves (college-wide: ${t.totalSolves} solves)`,
      };
    });

    const emptyTopicsCount = enriched.filter((t) => t.displaySolves === 0).length;
    const toggleEmptyBtn = $('btn-toggle-empty-topics');
    if (emptyTopicsCount > 0 && emptyTopicsCount < enriched.length) {
      toggleEmptyBtn.classList.remove('hidden');
      toggleEmptyBtn.textContent = state.showEmptyTopics ? 'Hide empty' : `Show all (${enriched.length})`;
    } else {
      toggleEmptyBtn.classList.add('hidden');
    }
    const visibleTopics = (state.showEmptyTopics || emptyTopicsCount === enriched.length)
      ? enriched
      : enriched.filter((t) => t.displaySolves > 0 || state.topicFilter === t.topic);

    const maxSolves = Math.max(1, ...enriched.map((t) => t.displaySolves));
    const list = $('topic-list');
    list.textContent = '';

    for (const t of visibleTopics) {
      const pct = Math.min(100, Math.round((t.displaySolves / maxSolves) * 100));
      const pill = el('button', {
        type: 'button',
        class: `topic-pill${state.topicFilter === t.topic ? ' active' : ''}`,
        title: t.tip,
        onclick: () => {
          state.topicFilter = state.topicFilter === t.topic ? '' : t.topic;
          renderAll();
        },
      }, [
        el('div', { class: 'topic-name' }, [
          el('span', { text: t.topic }),
          el('span', { class: 'mono', text: `${t.displayNum}/${t.totalChallenges}` }),
        ]),
        el('div', { class: 'topic-meta', text: t.solveLabel }),
        el('div', { class: 'mini-bar' }, [el('span', { style: `width:${pct}%` })]),
      ]);
      list.appendChild(pill);
    }
  }

  function renderTrend() {
    const trends = state.data.trends || [];
    const card = $('trend-banner');
    if (trends.length < 2) {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');
    const first = trends[0];
    const last = trends[trends.length - 1];
    const diff = Math.round((last.avgScore - first.avgScore) * 100) / 100;
    $('trend-meta').textContent = `Avg ${formatScore(first.avgScore)} → ${formatScore(last.avgScore)} (${diff >= 0 ? '+' : ''}${formatScore(diff)}) across ${trends.length} syncs`;

    const w = 520;
    const h = 44;
    const pad = 5;
    const vals = trends.map((p) => Number(p.avgScore || 0));
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = Math.max(1, maxV - minV);

    const coords = vals.map((v, i) => {
      const x = pad + (i / (vals.length - 1)) * (w - pad * 2);
      const y = h - pad - ((v - minV) / span) * (h - pad * 2);
      return [x, y];
    });
    const linePath = coords.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
    const areaPath = `${linePath} L${coords[coords.length - 1][0].toFixed(1)},${h} L${coords[0][0].toFixed(1)},${h} Z`;

    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('preserveAspectRatio', 'none');

    const area = document.createElementNS(ns, 'path');
    area.setAttribute('d', areaPath);
    area.setAttribute('fill', 'currentColor');
    area.setAttribute('opacity', '0.07');
    area.style.color = 'var(--primary)';

    const line = document.createElementNS(ns, 'path');
    line.setAttribute('d', linePath);
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', 'currentColor');
    line.setAttribute('stroke-width', '1.8');
    line.setAttribute('stroke-linecap', 'round');
    line.setAttribute('stroke-linejoin', 'round');
    line.style.color = 'var(--primary)';

    const dot = document.createElementNS(ns, 'circle');
    const lastPt = coords[coords.length - 1];
    dot.setAttribute('cx', lastPt[0].toFixed(1));
    dot.setAttribute('cy', lastPt[1].toFixed(1));
    dot.setAttribute('r', '3');
    dot.setAttribute('fill', 'var(--primary)');

    svg.append(area, line, dot);
    const wrap = $('trend-chart');
    wrap.textContent = '';
    wrap.appendChild(svg);
  }

  function renderControls() {
    const d = state.data;
    const secSelect = $('section-select');
    const sections = d.sections || [];
    secSelect.classList.toggle('hidden', sections.length === 0);
    const prevSec = state.section;
    secSelect.textContent = '';
    secSelect.appendChild(el('option', { value: '', text: 'All Sections' }));
    for (const sec of sections) {
      secSelect.appendChild(el('option', { value: sec, text: sec }));
    }
    secSelect.value = sections.includes(prevSec) ? prevSec : '';
    state.section = secSelect.value;

    document.querySelectorAll('.chip[data-status]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.status === state.statusFilter);
    });
    document.querySelectorAll('.seg-btn[data-view]').forEach((btn) => {
      const active = btn.dataset.view === state.view;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    $('view-table').classList.toggle('hidden', state.view !== 'table');
    $('view-matrix').classList.toggle('hidden', state.view !== 'matrix');
    $('view-sessions').classList.toggle('hidden', state.view !== 'sessions');
    $('view-attendance').classList.toggle('hidden', state.view !== 'attendance');
    $('view-activity').classList.toggle('hidden', state.view !== 'activity');
    const toolbarEl = document.querySelector('.toolbar');
    if (toolbarEl) toolbarEl.classList.toggle('hidden', state.view === 'sessions' || state.view === 'attendance');
    const actCount = String(getFilteredActivity().length);
    $('activity-count').textContent = actCount;
    const sideAct = $('sidebar-activity-count');
    if (sideAct) sideAct.textContent = actCount;

    document.querySelectorAll('.nav-item[data-nav-view]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.navView === state.view);
    });

    const matrixSelect = $('matrix-mode-select');
    if (matrixSelect) {
      matrixSelect.value = state.matrixMode;
      matrixSelect.options[0].disabled = false;
    }
  }

  function renderTable(students) {
    const tbody = $('students-tbody');
    tbody.textContent = '';
    const d = state.data;
    const maxObserved = Math.max(10, d.summary.topScore || 0);
    const activeTotal = d.summary.activeChallenges || 0;

    if (students.length === 0) {
      tbody.appendChild(el('tr', {}, [
        el('td', { colspan: '8', class: 'empty-inline', text: 'No students match.' }),
      ]));
      $('table-count').textContent = '0 students';
      return;
    }

    for (const s of students) {
      const syncedCount = d.sync?.syncedLeaderboardCount ?? d.summary?.leaderboardTotal ?? 0;
      const totalReported = d.sync?.totalLeaderboardReported ?? syncedCount;
      const isPartial = Boolean(d.sync?.isPartialSnapshot || totalReported > syncedCount);
      const effectiveStatus = (!s.onLeaderboard && isPartial) ? 'not_synced' : s.status;
      const st = statusMeta(effectiveStatus);
      const pct = Math.min(100, Math.round((s.score / maxObserved) * 100));

      let rankNode;
      if (s.rank && s.rank <= 3) {
        rankNode = el('span', { class: `rank-top rank-${s.rank}`, text: s.rank });
      } else {
        rankNode = el('span', { class: 'rank-num', text: s.rank ? `#${s.rank}` : '—' });
      }

      const hasDistinctName = s.name && s.name.toLowerCase() !== s.username.toLowerCase();
      const hasDistinctRoll = s.rollNo && s.rollNo.toLowerCase() !== s.username.toLowerCase();
      const subMetaParts = [];
      if (hasDistinctName) subMetaParts.push(el('span', { text: s.username }));
      if (hasDistinctRoll) subMetaParts.push(el('span', { text: s.rollNo }));
      if (s.section) subMetaParts.push(el('span', { text: s.section }));
      if (!s.inRoster && d.hasRoster) subMetaParts.push(el('span', { class: 'badge badge-amber', text: 'Unmapped' }));

      const langNode = s.languages && s.languages.length > 0
        ? el('div', { class: 'lang-list' }, s.languages.map((l) => el('span', { class: 'lang-tag', text: langDisplay(l) })))
        : el('span', { class: 'muted', text: '—' });

      const solvedText = activeTotal > 0 ? `${s.solvedCount} / ${activeTotal}` : String(s.solvedCount);
      const statusTitle = effectiveStatus === 'not_synced'
        ? `Not included in last snapshot (${syncedCount}/${totalReported}). Run Sync to fetch latest leaderboard.`
        : '';

      const tr = el('tr', { onclick: () => openStudentDrawer(s.usernameKey) }, [
        el('td', { class: 'col-rank' }, [rankNode]),
        el('td', { class: 'col-student' }, [
          el('div', { class: 'student-cell' }, [
            el('div', { class: 'student-name', text: hasDistinctName ? s.name : s.username }),
            subMetaParts.length ? el('div', { class: 'student-meta' }, subMetaParts) : null,
          ]),
        ]),
        el('td', { class: 'score-cell' }, [
          el('div', { class: 'score-top' }, [
            el('span', { text: formatScore(s.score) }),
            s.recentDelta > 0 ? el('span', { class: 'delta-badge', text: `+${formatScore(s.recentDelta)}` }) : null,
          ]),
          el('div', { class: 'mini-bar' }, [el('span', { style: `width:${pct}%` })]),
        ]),
        el('td', { class: 'mono num', title: `${s.solvedCount} solved of ${activeTotal} contest-active (${d.summary.totalChallenges} total)`, text: solvedText }),
        el('td', {}, [langNode]),
        el('td', { class: 'mono muted num', title: s.lastActiveAt ? new Date(s.lastActiveAt).toLocaleString() : '' }, [
          s.lastActiveAt ? formatRelative(s.lastActiveAt) : '—',
        ]),
        el('td', { class: 'mono muted num', text: formatDuration(s.timeTaken) }),
        el('td', {}, [
          el('span', { class: `status-label st-${effectiveStatus}`, title: statusTitle }, [
            el('span', { class: 'status-dot' }),
            el('span', { text: st.label }),
          ]),
        ]),
      ]);
      tbody.appendChild(tr);
    }

    $('table-count').textContent = `${students.length} student${students.length === 1 ? '' : 's'}`;
  }

  function renderMatrix(students) {
    const d = state.data;
    const table = $('matrix-table');
    table.textContent = '';

    const classMode = isClassScoped();
    const chStats = computeScopedChallengeStats(getScopedStudents());
    const effectiveMode = (!classMode && state.matrixMode === 'class') ? 'active' : state.matrixMode;

    let challenges = (d.challenges || []).filter((c) => {
      if (effectiveMode === 'all') return true;
      if (effectiveMode === 'active') return c.isActive;
      // 'class': only problems at least one student in our class attempted
      return chStats.has(c.slug);
    });
    if (state.topicFilter) {
      challenges = challenges.filter((c) => c.topic === state.topicFilter);
    }

    $('matrix-meta').textContent = `${students.length} students × ${challenges.length} problems`;

    if (challenges.length === 0) {
      table.appendChild(el('tbody', {}, [
        el('tr', {}, [el('td', { class: 'empty-inline', text: effectiveMode === 'class' ? 'No problems attempted by your class yet. Switch the dropdown to "Active in contest" or "All challenges".' : 'No problem breakdown synced yet. Click Sync in the HackerRank userscript to populate problem-by-problem scores.' })]),
      ]));
      return;
    }

    // Group contiguous topics for header row
    const topicGroups = [];
    for (const ch of challenges) {
      const last = topicGroups[topicGroups.length - 1];
      if (last && last.topic === ch.topic) last.span++;
      else topicGroups.push({ topic: ch.topic || 'General', span: 1 });
    }

    const thead = el('thead', {}, [
      el('tr', { class: 'topic-row' }, [
        el('th', { class: 'sticky-col', rowspan: '2', text: 'Student' }),
        ...topicGroups.map((g) => el('th', { colspan: String(g.span), text: g.topic })),
      ]),
      el('tr', { class: 'prob-row' }, challenges.map((ch) =>
        el('th', { title: `${ch.name} (Max ${ch.maxScore}) — ${ch.solvedCount}/${ch.totalCount} solved` }, [
          el('span', { class: 'prob-label', text: ch.shortTitle || ch.name }),
        ])
      )),
    ]);

    const tbody = el('tbody');
    if (students.length === 0) {
      tbody.appendChild(el('tr', {}, [
        el('td', { colspan: String(challenges.length + 1), class: 'empty-inline', text: 'No students match the current filters.' }),
      ]));
    } else {
      for (const s of students) {
        const tr = el('tr', {}, [
          el('td', { class: 'sticky-col', style: 'cursor:pointer', onclick: () => openStudentDrawer(s.usernameKey) }, [
            el('strong', { text: s.name }),
            el('small', { text: `${s.rollNo ? s.rollNo + ' · ' : ''}${formatScore(s.score)} pts` }),
          ]),
          ...challenges.map((ch) => {
            const entry = s.challengeBreakdown?.[ch.slug];
            if (!entry) {
              return el('td', {
                class: 'm-cell m-cell-none',
                title: `${s.name} · ${ch.name}: Not attempted`,
                text: '·',
                onclick: () => openStudentDrawer(s.usernameKey, ch.slug),
              });
            }
            const cls = entry.solved ? 'm-cell m-cell-solved' : 'm-cell m-cell-partial';
            const tip = `${s.name} · ${ch.name}\nScore: ${entry.score}/${entry.maxScore}${entry.language ? ' · ' + langDisplay(entry.language) : ''}${entry.submittedAt ? '\n' + new Date(entry.submittedAt).toLocaleString() : ''}`;
            return el('td', {
              class: cls,
              title: tip,
              text: formatScore(entry.score),
              onclick: () => openStudentDrawer(s.usernameKey, ch.slug),
            });
          }),
        ]);
        tbody.appendChild(tr);
      }
    }

    table.append(thead, tbody);
  }

  function renderActivity() {
    const list = $('activity-list');
    list.textContent = '';
    const events = getFilteredActivity();
    if (events.length === 0) {
      list.appendChild(el('li', { class: 'empty-inline', text: isClassScoped() ? 'No live changes for your class yet. Activity events appear automatically as your roster students solve problems between syncs.' : 'No live changes detected yet. Activity events appear automatically as students solve new challenges between syncs.' }));
      return;
    }

    for (const ev of events) {
      let icon = '★';
      let headline = `${ev.name} updated score (+${formatScore(ev.delta)})`;
      if (ev.type === 'solved') {
        icon = '✓';
        headline = `${ev.name} solved ${ev.challengeName}`;
      } else if (ev.type === 'partial') {
        icon = '◐';
        headline = `${ev.name} scored +${formatScore(ev.delta)} on ${ev.challengeName}`;
      } else if (ev.type === 'joined') {
        icon = '+';
        headline = `${ev.name} appeared on the leaderboard (${formatScore(ev.score)} pts)`;
      }

      const subParts = [];
      if (ev.rollNo) subParts.push(ev.rollNo);
      if (ev.topic) subParts.push(ev.topic);
      if (ev.language) subParts.push(langDisplay(ev.language));
      if (ev.delta > 0 && ev.type === 'solved') subParts.push(`+${formatScore(ev.delta)} pts`);

      list.appendChild(el('li', { class: 'activity-item' }, [
        el('div', { class: 'activity-main' }, [
          el('div', { class: `activity-dot act-${ev.type}`, text: icon }),
          el('div', { class: 'activity-text' }, [
            el('div', { text: headline }),
            subParts.length ? el('small', { text: subParts.join(' · ') }) : null,
          ]),
        ]),
        el('div', { class: 'activity-time', title: ev.at ? new Date(ev.at).toLocaleString() : '', text: formatRelative(ev.at || ev.detectedAt) }),
      ]));
    }
  }

  function computeClientTop5(d) {
    if (Array.isArray(d.topPerformers)) {
      return { list: d.topPerformers, weights: d.performanceWeights || { score: 60, solved: 25, recency: 15 } };
    }
    const now = Date.now();
    const students = (d.students || []).filter((s) => s.inRoster);
    const maxScore = Math.max(10, ...students.map((s) => Number(s.score || 0)), Number(d.summary?.activeChallenges || 0) * 10);
    const maxSolved = Math.max(1, Number(d.summary?.activeChallenges || 0), ...students.map((s) => Number(s.solvedCount || 0)));
    const scored = students.filter((s) => s.score > 0).map((s) => {
      const sRatio = Math.min(1, s.score / maxScore);
      const pRatio = Math.min(1, (s.solvedCount || 0) / maxSolved);
      const ageH = s.lastActiveMs ? Math.max(0, (now - s.lastActiveMs) / 3_600_000) : 9999;
      const rRatio = ageH <= 24 ? 1 : ageH <= 72 ? 0.7 : ageH <= 168 ? 0.4 : 0.15;
      const overall = Math.round(((0.6 * sRatio + 0.25 * pRatio + 0.15 * rRatio) * 1000)) / 10;
      return { ...s, overallScore: overall };
    }).sort((a, b) => b.overallScore - a.overallScore).slice(0, 5);
    return { list: scored, weights: { score: 60, solved: 25, recency: 15 } };
  }

  function renderTop5() {
    const d = state.data;
    const listEl = $('top5-list');
    if (!listEl) return;
    listEl.textContent = '';

    const { list, weights } = computeClientTop5(d);
    const badge = $('top5-weights-badge');
    if (badge) {
      const parts = [];
      if (weights.score) parts.push(`${weights.score}% score`);
      if (weights.solved) parts.push(`${weights.solved}% solved`);
      if (weights.recency) parts.push(`${weights.recency}% recency`);
      if (weights.attendance) parts.push(`${weights.attendance}% attendance`);
      badge.title = `Composite: ${parts.join(' · ')} (extensible for future metrics)`;
    }

    if (list.length === 0) {
      listEl.appendChild(el('li', { class: 'top5-empty', text: 'No ranked students yet.' }));
      return;
    }

    list.forEach((p, idx) => {
      const pos = p.position || idx + 1;
      const displayName = (p.name && p.name.toLowerCase() !== p.username.toLowerCase()) ? p.name : p.username;
      const subParts = [`${formatScore(p.score)} pts`, `${p.solvedCount || 0} solved`];
      if (p.lastActiveAt) subParts.push(formatRelative(p.lastActiveAt));
      const pct = Math.max(4, Math.min(100, Math.round(p.overallScore || 0)));

      const posCls = pos <= 3 ? `top5-pos top5-pos-${pos}` : 'top5-pos';
      listEl.appendChild(el('li', {}, [
        el('button', {
          type: 'button',
          class: 'top5-row',
          onclick: () => openStudentDrawer(p.usernameKey),
        }, [
          el('span', { class: posCls, text: String(pos) }),
          el('div', { class: 'top5-info' }, [
            el('div', { class: 'top5-name', text: displayName }),
            el('div', { class: 'top5-sub', text: subParts.join(' · ') }),
          ]),
          el('div', { class: 'top5-metric' }, [
            el('div', { class: 'top5-overall', text: formatScore(p.overallScore || 0) }),
            el('div', { class: 'mini-bar' }, [el('span', { style: `width:${pct}%` })]),
          ]),
        ]),
      ]));
    });
  }

  function renderAll() {
    const d = state.data;
    if (!d) return;
    renderHeader();

    const hasData = Boolean(d.sync?.hasData);
    const hasRoster = Boolean(d.hasRoster && (d.students || []).length > 0);
    const showDashboard = state.demoMode ? hasData : (hasData && hasRoster);
    $('empty-state').classList.toggle('hidden', showDashboard);
    $('dashboard-content').classList.toggle('hidden', !showDashboard);
    if (!showDashboard) {
      if (!hasRoster) {
        $('empty-title').textContent = 'No students added yet';
        $('empty-desc').textContent = hasData
          ? `Contest synced (${d.sync.totalLeaderboardReported || d.summary?.leaderboardTotal || 0} participants ready). Add your students' HackerRank IDs in Roster & Sync — only your added students will be shown.`
          : 'Add your students\' HackerRank IDs in Roster & Sync to start tracking only your class.';
      } else {
        $('empty-title').textContent = 'No contest snapshot yet';
        $('empty-desc').textContent = 'Your class roster is saved. Waiting for the first HackerRank sync.';
      }
      return;
    }

    const syncedCount = d.sync?.syncedLeaderboardCount ?? d.summary?.leaderboardTotal ?? 0;
    const totalReported = d.sync?.totalLeaderboardReported ?? syncedCount;
    const isPartial = Boolean(d.sync?.isPartialSnapshot || totalReported > syncedCount);
    const partialBar = $('partial-notice');
    if (isPartial && !state.demoMode) {
      partialBar.classList.remove('hidden');
      $('partial-notice-text').textContent = `Partial snapshot (${syncedCount} of ${totalReported} leaderboard rows synced). Newly added students may be missing until you run Sync.`;
    } else {
      partialBar.classList.add('hidden');
    }

    renderKPIs();
    renderTopics();
    renderTrend();
    renderTop5();
    renderControls();

    const students = getFilteredStudents();
    if (state.view === 'table') renderTable(students);
    else if (state.view === 'matrix') renderMatrix(students);
    else if (state.view === 'sessions') renderSessions();
    else if (state.view === 'attendance') renderAttendance();
    else renderActivity();

    if (state.selectedStudentKey) {
      renderStudentDrawerContent(state.selectedStudentKey, state.highlightChallengeSlug);
    }
  }

  // ---------- Sessions & Homework View ----------
  function getAcademicSessions() {
    return state.data?.academic?.sessions || [];
  }

  function pickDefaultSessionKey(sessions, today) {
    if (state.selectedSessionKey && sessions.some((s) => s.sessionKey === state.selectedSessionKey)) {
      return state.selectedSessionKey;
    }
    const todaySess = sessions.find((s) => s.date === today);
    if (todaySess) return todaySess.sessionKey;
    const assigned = sessions.filter((s) => s.inClassSlugs.length || s.homeworkSlugs.length);
    if (assigned.length > 0) return assigned[assigned.length - 1].sessionKey;
    return sessions[0]?.sessionKey || null;
  }

  function populateChallengeSelect(sel, challenges, selectedSlug, placeholder) {
    sel.textContent = '';
    sel.appendChild(el('option', { value: '', text: placeholder }));
    for (const ch of challenges) {
      sel.appendChild(el('option', { value: ch.slug, text: `#${(ch.order ?? 0) + 1} ${ch.name}` }));
    }
    sel.value = selectedSlug || '';
  }

  function renderSessions() {
    const ac = state.data?.academic;
    if (!ac) return;
    const sessions = ac.sessions || [];
    const summary = ac.summary || {};
    $('cal-summary-text').textContent = `${ac.meta?.totalInstructionalDays || 85} instructional days · ${summary.totalSessions || sessions.length} AT sessions · ${summary.assignedSessions || 0} with CW/HW assigned`;

    const selKey = pickDefaultSessionKey(sessions, ac.today);
    state.selectedSessionKey = selKey;
    const selected = sessions.find((s) => s.sessionKey === selKey);

    const detailCard = $('session-detail-card');
    if (selected) {
      detailCard.classList.remove('hidden');
      $('sess-title').textContent = `${selected.date} (${selected.day}) · ${selected.wdNo} · ${selected.slotLabel}`;
      $('sess-today-badge').classList.toggle('hidden', !selected.isToday);
      const noteBadge = $('sess-note-badge');
      const noteText = selected.cancelled ? 'Cancelled' : (selected.notes || selected.calendarNote || '');
      if (noteText) {
        noteBadge.textContent = noteText;
        noteBadge.classList.remove('hidden');
      } else {
        noteBadge.classList.add('hidden');
      }

      $('sess-view-area').classList.toggle('hidden', state.editingSession);
      $('sess-edit-form').classList.toggle('hidden', !state.editingSession);
      $('btn-edit-session').textContent = state.editingSession ? 'Close Editor' : 'Assign CW / HW';

      const renderProbList = (container, items, emptyText) => {
        container.textContent = '';
        if (!items || items.length === 0) {
          container.appendChild(el('div', { class: 'muted', text: emptyText }));
          return;
        }
        for (const item of items) {
          container.appendChild(el('div', { class: 'prob-item' }, [
            el('span', { class: 'prob-item-name', title: item.name, text: item.name }),
            el('span', { class: 'prob-item-stat', text: `${item.solvedBy}/${item.totalStudents}` }),
          ]));
        }
      };

      renderProbList($('sess-cw-list'), selected.inClassChallenges, 'No in-class problems assigned yet.');
      renderProbList($('sess-hw-list'), selected.homeworkChallenges, 'No homework problems assigned yet.');

      // Per-student CW/HW completion table for this session
      const allAssigned = [
        ...(selected.inClassChallenges || []).map((c) => ({ ...c, kind: 'CW' })),
        ...(selected.homeworkChallenges || []).map((c) => ({ ...c, kind: 'HW' })),
      ];
      const wrap = $('sess-student-wrap');
      const tbl = $('sess-student-table');
      const students = getScopedStudents();
      if (allAssigned.length > 0 && students.length > 0) {
        wrap.classList.remove('hidden');
        tbl.textContent = '';
        tbl.appendChild(el('thead', {}, [
          el('tr', {}, [
            el('th', { text: 'Student' }),
            ...allAssigned.map((p, idx) => el('th', { title: p.name, text: `${p.kind} ${idx + 1}` })),
          ]),
        ]));
        const tb = el('tbody');
        for (const s of students) {
          tb.appendChild(el('tr', { onclick: () => openStudentDrawer(s.usernameKey) }, [
            el('td', { class: 'mono', text: (s.name && s.name.toLowerCase() !== s.username.toLowerCase()) ? s.name : s.username }),
            ...allAssigned.map((p) => {
              const entry = s.challengeBreakdown?.[p.slug];
              const lbl = entry?.solved ? 'Done' : entry?.partial ? `${formatScore(entry.score)}` : 'Pending';
              const cls = entry?.solved ? 'st-active' : entry?.partial ? 'st-idle' : 'st-not_synced';
              return el('td', {}, [
                el('span', { class: `status-label ${cls}` }, [el('span', { class: 'status-dot' }), el('span', { text: lbl })]),
              ]);
            }),
          ]));
        }
        tbl.appendChild(tb);
      } else {
        wrap.classList.add('hidden');
      }

      if (state.editingSession) {
        const chs = state.data.challenges || [];
        populateChallengeSelect($('edit-cw-1'), chs, selected.inClassSlugs[0] || '', '— In-class 1 —');
        populateChallengeSelect($('edit-cw-2'), chs, selected.inClassSlugs[1] || '', '— In-class 2 —');
        populateChallengeSelect($('edit-hw-1'), chs, selected.homeworkSlugs[0] || '', '— Homework 1 —');
        populateChallengeSelect($('edit-hw-2'), chs, selected.homeworkSlugs[1] || '', '— Homework 2 —');
        $('edit-sess-notes').value = selected.notes || '';
        $('edit-sess-cancelled').checked = Boolean(selected.cancelled);
      }
    } else {
      detailCard.classList.add('hidden');
    }

    // Filtered session list
    const filter = state.sessionFilter;
    const filtered = sessions.filter((s) => {
      if (filter === 'all') return true;
      if (filter === 'active') {
        return s.isToday || s.inClassSlugs.length > 0 || s.homeworkSlugs.length > 0 || s.attendance.markedCount > 0 || (s.date >= ac.today && sessions.indexOf(s) < sessions.findIndex((x) => x.date >= ac.today) + 12);
      }
      return s.date.startsWith(filter);
    });

    const tbody = $('sessions-tbody');
    tbody.textContent = '';
    for (const s of filtered) {
      const cwTxt = s.inClassSlugs.length ? `${s.inClassSlugs.length} CW` : '—';
      const hwTxt = s.homeworkSlugs.length ? `${s.homeworkSlugs.length} HW` : '—';
      const attTxt = s.attendance.markedCount > 0 ? `${s.attendance.presentCount + s.attendance.odCount}/${s.attendance.markedCount}` : '—';
      const noteTxt = s.cancelled ? 'Cancelled' : (s.notes || s.calendarNote || '');
      tbody.appendChild(el('tr', {
        class: s.sessionKey === selKey ? 'session-row-active' : '',
        onclick: () => {
          state.selectedSessionKey = s.sessionKey;
          state.editingSession = false;
          renderSessions();
        },
      }, [
        el('td', { class: 'mono' }, [
          el('span', { text: `${s.date} (${s.day})` }),
          s.isToday ? el('span', { class: 'badge badge-emerald', style: 'margin-left:8px;', text: 'Today' }) : null,
        ]),
        el('td', { class: 'mono muted', text: s.wdNo }),
        el('td', { class: 'muted', text: s.slotLabel }),
        el('td', { class: 'mono', text: cwTxt }),
        el('td', { class: 'mono', text: hwTxt }),
        el('td', { class: 'mono', text: attTxt }),
        el('td', { class: 'muted', text: noteTxt || '—' }),
      ]));
    }
    $('sessions-count').textContent = `${filtered.length} session${filtered.length === 1 ? '' : 's'}`;
  }

  // ---------- Attendance View ----------
  function renderAttendance() {
    const ac = state.data?.academic;
    if (!ac) return;
    const sessions = ac.sessions || [];
    const reqPct = ac.requiredAttendancePct || 75;
    const students = getScopedStudents();

    $('att-kpi-held').textContent = String(ac.summary?.heldSessions || 0);
    $('att-kpi-rem').textContent = String(ac.summary?.remainingSessions || 0);
    $('att-kpi-req').textContent = `${reqPct}%`;
    const shortCount = students.filter((s) => s.attendance?.status === 'shortage').length;
    $('att-kpi-short').textContent = String(shortCount);

    // Populate session picker
    const sel = $('att-session-select');
    if (!state.attSessionKey || !sessions.some((s) => s.sessionKey === state.attSessionKey)) {
      const todaySess = sessions.find((s) => s.date === ac.today);
      state.attSessionKey = todaySess ? todaySess.sessionKey : (sessions[0]?.sessionKey || '');
    }
    sel.textContent = '';
    for (const s of sessions) {
      const tag = s.attendance.markedCount > 0 ? ' ✓' : (s.isToday ? ' (Today)' : '');
      sel.appendChild(el('option', { value: s.sessionKey, text: `${s.date} ${s.day} · ${s.wdNo} ${s.slotLabel}${tag}` }));
    }
    sel.value = state.attSessionKey;

    const existingForSession = ac.attendanceRecords?.[state.attSessionKey] || {};
    if (state.attDraft._sessionKey !== state.attSessionKey) {
      state.attDraft = { _sessionKey: state.attSessionKey, map: { ...existingForSession } };
    }

    const markList = $('att-mark-list');
    markList.textContent = '';
    if (students.length === 0) {
      markList.appendChild(el('div', { class: 'empty-inline', text: 'Add students in Roster & Sync to mark attendance.' }));
    } else {
      for (const s of students) {
        const current = state.attDraft.map[s.usernameKey] || '';
        const nameDisplay = (s.name && s.name.toLowerCase() !== s.username.toLowerCase()) ? s.name : s.username;
        const makeBtn = (code, label) => el('button', {
          type: 'button',
          class: `att-btn${current === code ? ` active-${code}` : ''}`,
          text: label,
          onclick: () => {
            state.attDraft.map[s.usernameKey] = code;
            renderAttendance();
          },
        });
        markList.appendChild(el('div', { class: 'att-mark-row' }, [
          el('div', { class: 'att-student-info' }, [
            el('span', { class: 'student-name', text: nameDisplay }),
            s.rollNo && s.rollNo.toLowerCase() !== s.username.toLowerCase()
              ? el('span', { class: 'muted mono', text: s.rollNo })
              : null,
          ]),
          el('div', { class: 'att-toggle-group' }, [
            makeBtn('P', 'P'),
            makeBtn('A', 'A'),
            makeBtn('OD', 'OD'),
          ]),
        ]));
      }
    }

    // Attendance summary table
    const tbody = $('att-summary-tbody');
    tbody.textContent = '';
    for (const s of students) {
      const a = s.attendance || { attended: 0, held: 0, absent: 0, onDuty: 0, pct: null, status: 'none', needed: 0, canSkip: 0 };
      const pctText = a.pct !== null ? `${formatScore(a.pct)}%` : '—';
      const pctWidth = a.pct !== null ? Math.min(100, Math.round(a.pct)) : 0;
      let guideText = 'No classes marked';
      let stCls = 'st-not_synced';
      let stLabel = 'Not marked';
      if (a.held > 0) {
        if (a.status === 'shortage') {
          guideText = a.needed === Infinity ? 'Cannot reach 100%' : `Need next ${a.needed} for ${reqPct}%`;
          stCls = 'st-not_started';
          stLabel = 'Shortage';
        } else if (a.status === 'borderline') {
          guideText = a.canSkip > 0 ? `Can miss ${a.canSkip}` : 'Attend next class';
          stCls = 'st-idle';
          stLabel = 'Borderline';
        } else {
          guideText = a.canSkip > 0 ? `Can miss ${a.canSkip}` : 'On target';
          stCls = 'st-active';
          stLabel = 'Safe';
        }
      }
      tbody.appendChild(el('tr', { onclick: () => openStudentDrawer(s.usernameKey) }, [
        el('td', { class: 'student-name', text: (s.name && s.name.toLowerCase() !== s.username.toLowerCase()) ? s.name : s.username }),
        el('td', { class: 'mono num', text: `${a.attended} / ${a.held}` }),
        el('td', { class: 'mono num muted', text: String(a.absent) }),
        el('td', { class: 'mono num muted', text: String(a.onDuty) }),
        el('td', { class: 'score-cell' }, [
          el('div', { class: 'score-top', text: pctText }),
          el('div', { class: 'mini-bar' }, [el('span', { style: `width:${pctWidth}%` })]),
        ]),
        el('td', { class: 'muted', text: guideText }),
        el('td', {}, [
          el('span', { class: `status-label ${stCls}` }, [el('span', { class: 'status-dot' }), el('span', { text: stLabel })]),
        ]),
      ]));
    }
  }

  function ensureAdminUnlocked() {
    if (state.adminKey) return true;
    openAdminDrawer();
    showToast('Unlock with Admin Key to save changes');
    return false;
  }

  // ---------- Left Sidebar Menu ----------
  function openSidebar() {
    $('sidebar').classList.remove('hidden');
    $('sidebar-backdrop').classList.remove('hidden');
    $('btn-menu').setAttribute('aria-expanded', 'true');
    document.body.classList.add('drawer-open');
  }

  function closeSidebar() {
    $('sidebar').classList.add('hidden');
    $('sidebar-backdrop').classList.add('hidden');
    $('btn-menu').setAttribute('aria-expanded', 'false');
    if ($('student-drawer').classList.contains('hidden') && $('admin-drawer').classList.contains('hidden')) {
      document.body.classList.remove('drawer-open');
    }
  }

  // ---------- Student Detail Drawer ----------
  function openStudentDrawer(usernameKey, highlightSlug = null) {
    state.selectedStudentKey = usernameKey;
    state.highlightChallengeSlug = highlightSlug;
    $('student-backdrop').classList.remove('hidden');
    $('student-drawer').classList.remove('hidden');
    document.body.classList.add('drawer-open');
    renderStudentDrawerContent(usernameKey, highlightSlug);
  }

  function closeStudentDrawer() {
    state.selectedStudentKey = null;
    state.highlightChallengeSlug = null;
    $('student-backdrop').classList.add('hidden');
    $('student-drawer').classList.add('hidden');
    if ($('admin-drawer').classList.contains('hidden') && $('sidebar').classList.contains('hidden')) document.body.classList.remove('drawer-open');
  }

  function renderStudentDrawerContent(usernameKey, highlightSlug) {
    const d = state.data;
    const s = (d?.students || []).find((x) => x.usernameKey === usernameKey);
    if (!s) return;

    $('sd-roll').textContent = s.rollNo || (s.inRoster ? 'No Roll No' : 'Unmapped Participant');
    $('sd-name').textContent = s.name;
    $('sd-username').textContent = `@${s.username}`;
    const secBadge = $('sd-section-badge');
    if (s.section) {
      secBadge.textContent = s.section;
      secBadge.classList.remove('hidden');
    } else {
      secBadge.classList.add('hidden');
    }
    $('sd-profile-link').href = `https://www.hackerrank.com/profile/${encodeURIComponent(s.username)}`;

    const body = $('student-drawer-body');
    body.textContent = '';

    body.appendChild(el('div', { class: 'sd-stats' }, [
      el('div', { class: 'sd-stat' }, [el('span', { text: 'Rank' }), el('strong', { text: s.rank ? `#${s.rank}` : '—' })]),
      el('div', { class: 'sd-stat' }, [el('span', { text: 'Score' }), el('strong', { text: formatScore(s.score) })]),
      el('div', { class: 'sd-stat' }, [el('span', { text: 'Solved' }), el('strong', { text: String(s.solvedCount) })]),
      el('div', { class: 'sd-stat' }, [el('span', { text: 'Time Taken' }), el('strong', { text: formatDuration(s.timeTaken) })]),
    ]));

    const classMode = isClassScoped();
    const chStats = computeScopedChallengeStats(getScopedStudents());
    const activeChallenges = (d.challenges || []).filter((c) => c.isActive);
    const solvedOrPartial = activeChallenges.filter((c) => s.challengeBreakdown?.[c.slug]);
    const remaining = activeChallenges.filter((c) => !s.challengeBreakdown?.[c.slug]);

    body.appendChild(el('div', { class: 'sd-section-title', text: `Attempted / Solved (${solvedOrPartial.length})` }));
    if (solvedOrPartial.length === 0) {
      body.appendChild(el('div', { class: 'muted', text: 'No active problems solved yet.' }));
    } else {
      const list = el('div', { class: 'sd-ch-list' });
      for (const ch of solvedOrPartial) {
        const entry = s.challengeBreakdown[ch.slug];
        const row = el('div', { class: `sd-ch-row${highlightSlug === ch.slug ? ' highlight' : ''}` }, [
          el('div', {}, [
            el('div', { class: 'sd-ch-name', text: ch.name }),
            el('div', { class: 'sd-ch-meta' }, [
              el('span', { text: ch.topic }),
              entry.language ? el('span', { text: langDisplay(entry.language) }) : null,
              entry.worstTestcaseTime ? el('span', { text: `Max TC: ${formatTestcaseTime(entry.worstTestcaseTime)}` }) : null,
              entry.submittedAt ? el('span', { text: formatRelative(entry.submittedAt) }) : null,
            ]),
          ]),
          el('div', {
            class: 'sd-ch-score',
            style: `color: var(${entry.solved ? '--green' : '--amber'})`,
            text: `${formatScore(entry.score)}/${ch.maxScore}`,
          }),
        ]);
        list.appendChild(row);
      }
      body.appendChild(list);
    }

    if (remaining.length > 0) {
      body.appendChild(el('div', { class: 'sd-section-title', text: `Remaining Active Problems (${remaining.length})` }));
      const list = el('div', { class: 'sd-ch-list' });
      for (const ch of remaining) {
        const cSolved = chStats.get(ch.slug)?.solved || 0;
        const solveTxt = classMode
          ? `${cSolved} class solve${cSolved === 1 ? '' : 's'} · ${ch.solvedCount} college`
          : `${ch.solvedCount} college solves`;
        list.appendChild(el('div', { class: `sd-ch-row${highlightSlug === ch.slug ? ' highlight' : ''}` }, [
          el('div', {}, [
            el('div', { class: 'sd-ch-name', text: ch.name }),
            el('div', { class: 'sd-ch-meta' }, [
              el('span', { text: ch.topic }),
              el('span', { text: solveTxt }),
            ]),
          ]),
          el('span', { class: 'badge badge-neutral', text: 'Not yet' }),
        ]));
      }
      body.appendChild(list);
    }
  }

  // ---------- Admin Drawer ----------
  function openAdminDrawer() {
    $('admin-backdrop').classList.remove('hidden');
    $('admin-drawer').classList.remove('hidden');
    document.body.classList.add('drawer-open');
    if (state.adminKey) {
      loadAdminData();
    } else {
      $('admin-auth-box').classList.remove('hidden');
      $('admin-panels').classList.add('hidden');
    }
  }

  function closeAdminDrawer() {
    $('admin-backdrop').classList.add('hidden');
    $('admin-drawer').classList.add('hidden');
    if ($('student-drawer').classList.contains('hidden') && $('sidebar').classList.contains('hidden')) document.body.classList.remove('drawer-open');
  }

  async function loadAdminData() {
    const errEl = $('admin-auth-error');
    errEl.classList.add('hidden');
    try {
      const [setupRes, rosterRes] = await Promise.all([
        fetch('/api/admin/setup', { headers: adminHeaders(), cache: 'no-store' }),
        fetch('/api/admin/roster', { headers: adminHeaders(), cache: 'no-store' }),
      ]);
      if (setupRes.status === 401 || rosterRes.status === 401) {
        state.adminKey = '';
        sessionStorage.removeItem(ADMIN_KEY_STORAGE);
        $('admin-auth-box').classList.remove('hidden');
        $('admin-panels').classList.add('hidden');
        errEl.textContent = 'Invalid Admin Key. Check your server terminal output.';
        errEl.classList.remove('hidden');
        return;
      }
      if (!setupRes.ok || !rosterRes.ok) throw new Error('Failed to load admin settings');
      state.adminSetup = await setupRes.json();
      const rJson = await rosterRes.json();
      state.roster = rJson.roster || [];

      $('admin-auth-box').classList.add('hidden');
      $('admin-panels').classList.remove('hidden');
      renderAdminPanels();
    } catch (err) {
      errEl.textContent = err.message || 'Could not unlock admin panel';
      errEl.classList.remove('hidden');
    }
  }

  function renderAdminPanels() {
    const s = state.adminSetup;
    if (!s) return;

    $('setup-contest-url').href = `https://www.hackerrank.com/contests/${encodeURIComponent(s.contestSlug)}/leaderboard`;
    $('cfg-slug').value = s.contestSlug;
    $('cfg-public-url').value = s.publicUrl || '';
    $('cfg-active-min').value = s.activeWindowMinutes;
    $('cfg-idle-min').value = s.idleWindowMinutes;
    if ($('cfg-req-att')) $('cfg-req-att').value = s.requiredAttendancePct || 75;
    $('cfg-ingest-key').textContent = s.ingestKey;
    $('cfg-view-pin').placeholder = s.viewPinSet ? 'PIN is set (type to replace)' : 'Optional PIN for teacher link';

    const dp = s.directPoller || {};
    const dpEl = $('direct-poll-status');
    const pollBtn = $('btn-poll-now');
    if (dp.enabled) {
      dpEl.textContent = dp.authExpired
        ? `Enabled, but auth expired: ${dp.lastError}`
        : `Enabled (every ${dp.intervalSec}s). Last success: ${dp.lastSuccessAt ? formatRelative(dp.lastSuccessAt) : 'pending'}`;
      pollBtn.classList.remove('hidden');
    } else {
      dpEl.textContent = 'Off. Set HACKERRANK_COOKIE env var to enable 24/7 polling.';
      pollBtn.classList.add('hidden');
    }

    const stBadge = $('storage-mode-badge');
    const stDesc = $('storage-mode-desc');
    if (s.storageMode === 'postgres') {
      stBadge.className = 'badge badge-emerald';
      stBadge.textContent = 'PostgreSQL (Permanent)';
      stDesc.textContent = 'All students, settings, and snapshots survive every deploy and restart.';
    } else {
      stBadge.className = 'badge badge-amber';
      stBadge.textContent = 'Local JSON (Ephemeral on cloud)';
      stDesc.textContent = 'Add a free Neon or Supabase DATABASE_URL env var in Render so deploys never reset your roster.';
    }

    // Roster table
    $('roster-saved-count').textContent = String(state.roster.length);
    const rtbody = $('roster-tbody');
    rtbody.textContent = '';
    if (state.roster.length === 0) {
      rtbody.appendChild(el('tr', {}, [
        el('td', { colspan: '4', class: 'muted', style: 'text-align:center;padding:16px;', text: 'No students yet.' }),
      ]));
    } else {
      for (const r of state.roster) {
        const distinctName = r.name && r.name.toLowerCase() !== r.username.toLowerCase();
        const distinctRoll = r.rollNo && r.rollNo.toLowerCase() !== r.username.toLowerCase();
        rtbody.appendChild(el('tr', {}, [
          el('td', {}, [
            el('code', { text: r.username }),
            distinctName ? el('div', { class: 'muted', style: 'font-size:11.5px;margin-top:2px;', text: r.name }) : null,
          ]),
          el('td', { class: 'mono', text: distinctRoll ? r.rollNo : '—' }),
          el('td', { text: r.section || '—' }),
          el('td', { style: 'text-align:right;' }, [
            el('button', {
              type: 'button',
              class: 'link-btn',
              style: 'color:var(--red)',
              text: 'Remove',
              onclick: async () => {
                await fetch(`/api/admin/roster?username=${encodeURIComponent(r.username)}`, {
                  method: 'DELETE',
                  headers: adminHeaders(),
                });
                showToast(`Removed ${r.username}`);
                await loadAdminData();
                fetchDashboard();
              },
            }),
          ]),
        ]));
      }
    }

    // Saved roster only — never list unadded contest participants
  }

  // ---------- Event Bindings ----------
  function bindEvents() {
    // PIN gate
    $('pin-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pin = $('pin-input').value.trim();
      const res = await fetch('/api/dashboard', { headers: { 'X-View-Pin': pin }, cache: 'no-store' });
      if (res.status === 401) {
        showPinGate(true, 'Incorrect View PIN. Please try again.');
        return;
      }
      if (!res.ok) {
        showPinGate(true, `Error: HTTP ${res.status}`);
        return;
      }
      state.viewPin = pin;
      sessionStorage.setItem(VIEW_PIN_KEY, pin);
      showPinGate(false);
      state.data = await res.json();
      if (!state.data.hasRoster) state.scope = 'all';
      connectSSE();
      renderAll();
    });

    // Demo mode
    $('btn-try-demo').addEventListener('click', () => {
      state.demoMode = true;
      disconnectSSE();
      $('demo-banner').classList.remove('hidden');
      state.data = buildDemoData();
      state.scope = 'roster';
      renderAll();
    });
    $('btn-exit-demo').addEventListener('click', () => {
      state.demoMode = false;
      $('demo-banner').classList.add('hidden');
      state.topicFilter = '';
      state.statusFilter = 'all';
      fetchDashboard();
    });

    // Topbar
    $('btn-refresh').addEventListener('click', () => {
      if (state.demoMode) {
        showToast('Demo data refreshed');
        return;
      }
      fetchDashboard().then(() => showToast('Refreshed'));
    });

    $('btn-export-menu').addEventListener('click', (e) => {
      e.stopPropagation();
      $('export-menu').classList.toggle('hidden');
    });
    document.addEventListener('click', () => $('export-menu').classList.add('hidden'));

    const doExport = async (matrix) => {
      $('export-menu').classList.add('hidden');
      if (state.demoMode) {
        showToast('CSV export is available for live contest data.');
        return;
      }
      try {
        const qs = new URLSearchParams({
          scope: state.scope,
          matrix: matrix ? '1' : '0',
          section: state.section || '',
        });
        await triggerDownload(`/api/export.csv?${qs}`, viewHeaders(), 'contest-progress.csv');
        showToast(matrix ? 'Exported full matrix CSV' : 'Exported summary CSV');
      } catch (err) {
        showToast(`Export failed: ${err.message}`);
      }
    };
    $('btn-export-summary').addEventListener('click', () => doExport(false));
    $('btn-export-matrix').addEventListener('click', () => doExport(true));

    // KPI click filters
    document.querySelectorAll('.kpi-card[data-kpi-filter]').forEach((card) => {
      card.addEventListener('click', () => {
        state.statusFilter = card.dataset.kpiFilter;
        state.view = 'table';
        renderAll();
      });
    });

    $('btn-clear-topic').addEventListener('click', () => {
      state.topicFilter = '';
      renderAll();
    });
    $('btn-toggle-empty-topics').addEventListener('click', () => {
      state.showEmptyTopics = !state.showEmptyTopics;
      renderAll();
    });
    $('btn-notice-setup').addEventListener('click', () => {
      openAdminDrawer();
      document.querySelector('.tab-btn[data-admin-tab="sync"]')?.click();
    });

    // Toolbar
    $('search-input').addEventListener('input', (e) => {
      state.search = e.target.value;
      if (state.data) renderAll();
    });
    document.querySelectorAll('.chip[data-status]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.statusFilter = btn.dataset.status;
        renderAll();
      });
    });
    $('section-select').addEventListener('change', (e) => {
      state.section = e.target.value;
      renderAll();
    });
    $('sort-select').addEventListener('change', (e) => {
      state.sort = e.target.value;
      renderAll();
    });
    document.querySelectorAll('.seg-btn[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.view = btn.dataset.view;
        renderAll();
      });
    });
    $('matrix-mode-select').addEventListener('change', (e) => {
      state.matrixMode = e.target.value;
      renderAll();
    });

    // Sessions & Homework listeners
    $('session-filter-select').addEventListener('change', (e) => {
      state.sessionFilter = e.target.value;
      renderSessions();
    });
    $('btn-edit-session').addEventListener('click', () => {
      if (!state.editingSession && !ensureAdminUnlocked()) return;
      state.editingSession = !state.editingSession;
      renderSessions();
    });
    $('btn-cancel-session').addEventListener('click', () => {
      state.editingSession = false;
      renderSessions();
    });
    $('btn-autofill-session').addEventListener('click', () => {
      const used = new Set();
      for (const s of getAcademicSessions()) {
        if (s.sessionKey === state.selectedSessionKey) continue;
        s.inClassSlugs.forEach((x) => used.add(x));
        s.homeworkSlugs.forEach((x) => used.add(x));
      }
      const next4 = (state.data?.challenges || []).filter((c) => !used.has(c.slug)).slice(0, 4);
      if (next4.length === 0) {
        showToast('No unassigned challenges left');
        return;
      }
      $('edit-cw-1').value = next4[0]?.slug || '';
      $('edit-cw-2').value = next4[1]?.slug || '';
      $('edit-hw-1').value = next4[2]?.slug || '';
      $('edit-hw-2').value = next4[3]?.slug || '';
      showToast(`Filled next ${next4.length} unassigned problems`);
    });
    $('sess-edit-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!ensureAdminUnlocked() || !state.selectedSessionKey) return;
      const body = {
        sessionKey: state.selectedSessionKey,
        inClassSlugs: [$('edit-cw-1').value, $('edit-cw-2').value].filter(Boolean),
        homeworkSlugs: [$('edit-hw-1').value, $('edit-hw-2').value].filter(Boolean),
        notes: $('edit-sess-notes').value.trim(),
        cancelled: $('edit-sess-cancelled').checked,
      };
      const res = await fetch('/api/admin/session', {
        method: 'POST',
        headers: adminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
      });
      const out = await res.json();
      if (!res.ok) {
        showToast(out.error || 'Could not save session');
        return;
      }
      state.editingSession = false;
      showToast('Session saved');
      fetchDashboard();
    });

    // Attendance listeners
    $('att-session-select').addEventListener('change', (e) => {
      state.attSessionKey = e.target.value;
      state.attDraft = {};
      renderAttendance();
    });
    $('btn-att-all-p').addEventListener('click', () => {
      const students = getScopedStudents();
      if (!state.attDraft.map) state.attDraft = { _sessionKey: state.attSessionKey, map: {} };
      for (const s of students) state.attDraft.map[s.usernameKey] = 'P';
      renderAttendance();
    });
    $('btn-att-save').addEventListener('click', async () => {
      if (!ensureAdminUnlocked() || !state.attSessionKey) return;
      const res = await fetch('/api/admin/attendance', {
        method: 'POST',
        headers: adminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          sessionKey: state.attSessionKey,
          records: state.attDraft.map || {},
        }),
      });
      const out = await res.json();
      if (!res.ok) {
        showToast(out.error || 'Could not save attendance');
        return;
      }
      showToast(`Saved attendance (${out.count} students)`);
      state.attDraft = {};
      fetchDashboard();
    });

    // Sidebar controls
    $('btn-menu').addEventListener('click', () => {
      if ($('sidebar').classList.contains('hidden')) openSidebar();
      else closeSidebar();
    });
    $('btn-close-sidebar').addEventListener('click', closeSidebar);
    $('sidebar-backdrop').addEventListener('click', closeSidebar);
    document.querySelectorAll('.nav-item[data-nav-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.view = btn.dataset.navView;
        closeSidebar();
        renderAll();
      });
    });
    $('nav-roster').addEventListener('click', () => { closeSidebar(); openAdminDrawer(); });
    $('nav-refresh').addEventListener('click', () => {
      closeSidebar();
      if (state.demoMode) showToast('Demo data refreshed');
      else fetchDashboard().then(() => showToast('Refreshed'));
    });
    $('nav-export-summary').addEventListener('click', () => { closeSidebar(); doExport(false); });
    $('nav-export-matrix').addEventListener('click', () => { closeSidebar(); doExport(true); });
    $('nav-theme').addEventListener('click', () => { toggleTheme(); closeSidebar(); });

    // Drawers
    $('btn-open-admin').addEventListener('click', openAdminDrawer);
    $('btn-empty-setup').addEventListener('click', openAdminDrawer);
    $('btn-close-admin').addEventListener('click', closeAdminDrawer);
    $('admin-backdrop').addEventListener('click', closeAdminDrawer);
    $('btn-close-student').addEventListener('click', closeStudentDrawer);
    $('student-backdrop').addEventListener('click', closeStudentDrawer);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeSidebar();
        closeStudentDrawer();
        closeAdminDrawer();
      }
    });

    // Admin auth
    $('admin-auth-box').addEventListener('submit', (e) => {
      e.preventDefault();
      const key = $('admin-key-input').value.trim();
      if (!key) return;
      state.adminKey = key;
      sessionStorage.setItem(ADMIN_KEY_STORAGE, key);
      $('admin-key-input').value = '';
      loadAdminData();
    });

    // Admin tabs
    document.querySelectorAll('.tab-btn[data-admin-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.adminTab;
        document.querySelectorAll('.tab-btn[data-admin-tab]').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.admin-tab-panel').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== target));
      });
    });

    // Sync actions
    $('btn-download-userscript').addEventListener('click', async () => {
      try {
        await triggerDownload('/api/admin/sync-script.user.js', adminHeaders(), 'at-student-tracker.user.js');
        showToast('Downloaded Tampermonkey sync script');
      } catch (err) {
        showToast(`Download failed: ${err.message}`);
      }
    });

    $('btn-copy-console').addEventListener('click', async () => {
      const snippet = state.adminSetup?.consoleSnippet || '';
      if (!snippet) return;
      try {
        await navigator.clipboard.writeText(snippet);
        showToast('Copied console snippet! Paste into DevTools on HackerRank.');
      } catch {
        showToast('Clipboard blocked — copy manually from setup API.');
      }
    });

    $('btn-poll-now').addEventListener('click', async () => {
      const res = await fetch('/api/admin/poll-now', { method: 'POST', headers: adminHeaders() });
      const out = await res.json();
      if (!res.ok) showToast(out.error || 'Could not trigger poll');
      else showToast('Poll triggered — updates appear shortly');
    });

    // Roster actions
    $('btn-roster-template').addEventListener('click', () => {
      const sample = 'Roll No,Name,HackerRank Username,Section,Notes\r\nVTU21001,Ananya R,ananya_r,CSE-A,\r\nVTU21002,Rohan K,rohan_codes,CSE-A,\r\n';
      const blob = new Blob([sample], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'class-roster-template.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    $('btn-export-roster').addEventListener('click', async () => {
      try {
        await triggerDownload('/api/admin/roster/export.csv', adminHeaders(), 'class-roster.csv');
      } catch (err) {
        showToast(`Export failed: ${err.message}`);
      }
    });

    $('roster-csv-file').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      $('roster-csv-input').value = await file.text();
      e.target.value = '';
      showToast('CSV loaded into editor — click Import & Merge');
    });

    const importCsv = async (mode) => {
      const csv = $('roster-csv-input').value.trim();
      if (!csv) {
        showToast('Paste CSV rows or pick a .csv file first.');
        return;
      }
      if (mode === 'replace' && !window.confirm('Replace the entire saved roster with this CSV?')) return;
      const res = await fetch('/api/admin/roster', {
        method: 'POST',
        headers: adminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ csv, mode }),
      });
      const out = await res.json();
      if (!res.ok) {
        showToast(out.error || 'Import failed');
        return;
      }
      showToast(`Imported ${out.imported} rows (${out.rosterCount} total saved)`);
      $('roster-csv-input').value = '';
      await loadAdminData();
      state.scope = 'roster';
      fetchDashboard();
    };
    $('btn-import-merge').addEventListener('click', () => importCsv('merge'));
    $('btn-import-replace').addEventListener('click', () => importCsv('replace'));

    $('add-student-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const rawUsername = $('as-username').value.trim();
      const cleanToken = (t) => t
        .replace(/^https?:\/\/(www\.)?hackerrank\.com\/(profile\/)?/i, '')
        .replace(/^@/, '')
        .replace(/[/?#].*$/, '')
        .trim();
      const ids = rawUsername.split(/[\s,;]+/).map(cleanToken).filter(Boolean);
      if (ids.length === 0) {
        showToast('Enter a valid HackerRank ID');
        return;
      }
      const optName = $('as-name').value.trim();
      const optRoll = $('as-roll').value.trim();
      const optSection = $('as-section').value.trim();
      const entries = ids.map((id) => ({
        username: id,
        name: ids.length === 1 && optName ? optName : id,
        rollNo: ids.length === 1 ? optRoll : '',
        section: optSection,
      }));
      const res = await fetch('/api/admin/roster', {
        method: 'POST',
        headers: adminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ entries, mode: 'merge' }),
      });
      const out = await res.json();
      if (!res.ok) {
        showToast(out.error || 'Could not add student');
        return;
      }
      $('add-student-form').reset();
      showToast(ids.length === 1 ? `Added ${ids[0]}` : `Added ${ids.length} students`);
      await loadAdminData();
      fetchDashboard();
    });

    // Settings
    $('settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = {
        contestSlug: $('cfg-slug').value.trim(),
        publicUrl: $('cfg-public-url').value.trim(),
        activeWindowMinutes: Number($('cfg-active-min').value) || 15,
        idleWindowMinutes: Number($('cfg-idle-min').value) || 30,
        requiredAttendancePct: Number($('cfg-req-att')?.value) || 75,
      };
      const pinVal = $('cfg-view-pin').value.trim();
      if (pinVal) body.viewPin = pinVal;

      const res = await fetch('/api/admin/config', {
        method: 'POST',
        headers: adminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
      });
      const out = await res.json();
      if (!res.ok) {
        showToast(out.error || 'Save failed');
        return;
      }
      $('cfg-view-pin').value = '';
      showToast('Settings saved');
      await loadAdminData();
      fetchDashboard();
    });

    $('btn-clear-pin').addEventListener('click', async () => {
      const res = await fetch('/api/admin/config', {
        method: 'POST',
        headers: adminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ viewPin: '' }),
      });
      if (res.ok) {
        showToast('Teacher View PIN removed');
        loadAdminData();
      }
    });

    $('btn-copy-ingest').addEventListener('click', async () => {
      if (!state.adminSetup?.ingestKey) return;
      try {
        await navigator.clipboard.writeText(state.adminSetup.ingestKey);
        showToast('Ingest Key copied');
      } catch {
        showToast('Copy failed');
      }
    });

    $('btn-rotate-ingest').addEventListener('click', async () => {
      if (!window.confirm('Rotate Sync Key? Any existing Tampermonkey script will stop syncing until re-downloaded.')) return;
      const res = await fetch('/api/admin/config', {
        method: 'POST',
        headers: adminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ rotateIngestKey: true }),
      });
      if (res.ok) {
        showToast('Rotated Sync Key — re-download your userscript');
        loadAdminData();
      }
    });

    $('btn-clear-snapshot').addEventListener('click', async () => {
      if (!window.confirm('Clear synced contest snapshot and activity history? Your student roster stays intact.')) return;
      const res = await fetch('/api/admin/clear', {
        method: 'POST',
        headers: adminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ target: 'snapshot' }),
      });
      if (res.ok) {
        showToast('Snapshot cleared');
        fetchDashboard();
      }
    });

    $('btn-admin-logout').addEventListener('click', () => {
      state.adminKey = '';
      sessionStorage.removeItem(ADMIN_KEY_STORAGE);
      $('admin-auth-box').classList.remove('hidden');
      $('admin-panels').classList.add('hidden');
      showToast('Admin panel locked');
    });
  }

  // ---------- Boot ----------
  initTheme();
  bindEvents();
  fetchDashboard();

  // Gentle refresh fallback + live relative-time tick
  state.pollTimer = setInterval(() => {
    if (state.data && !state.demoMode) renderHeader();
  }, 15_000);
  setInterval(() => {
    if (!state.demoMode && !document.hidden) fetchDashboard();
  }, 45_000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !state.demoMode) fetchDashboard();
  });
})();
