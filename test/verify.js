'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Isolate test storage in a temp directory
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-tracker-test-'));
process.env.DATA_DIR = tmpDir;
process.env.ADMIN_KEY = 'test-admin-key-123';
process.env.INGEST_KEY = 'test-ingest-key-456';
process.env.CONTEST_SLUG = 'iii-dsa-avel-tech';

const store = require('../lib/store');
const { rankTopPerformers } = require('../lib/performance');
const calendar = require('../lib/calendar');
const { buildUserscript } = require('../lib/userscript');
const { server } = require('../server');

async function run() {
  let passed = 0;
  function test(name, fn) {
    return Promise.resolve()
      .then(fn)
      .then(() => {
        passed++;
        console.log(`PASS  ${name}`);
      });
  }

  await test('CSV parser handles headers, profile URLs, and quotes', () => {
    const csv = [
      'VTU No,Student Name,HackerRank Handle,Section',
      'VTU01,"Sharma, Ananya",https://www.hackerrank.com/profile/Ananya_01,CSE-A',
      'VTU02,Rohan K,@rohan_k,CSE-B',
      'VTU03,Empty Row,,CSE-A',
    ].join('\n');
    const parsed = store.parseRosterCsv(csv);
    assert.strictEqual(parsed.length, 2);
    assert.strictEqual(parsed[0].username, 'Ananya_01');
    assert.strictEqual(parsed[0].name, 'Sharma, Ananya');
    assert.strictEqual(parsed[0].rollNo, 'VTU01');
    assert.strictEqual(parsed[1].username, 'rohan_k');
    assert.strictEqual(parsed[1].section, 'CSE-B');

    // Single-column plain HackerRank ID list also works (newlines and spaces)
    const idsOnly = store.parseRosterCsv('student_one\n@student_two student_four\nhttps://www.hackerrank.com/profile/student_three');
    assert.strictEqual(idsOnly.length, 4);
    assert.strictEqual(idsOnly[0].username, 'student_one');
    assert.strictEqual(idsOnly[1].username, 'student_two');
    assert.strictEqual(idsOnly[2].username, 'student_four');
    assert.strictEqual(idsOnly[3].username, 'student_three');
  });

  await test('Single-student upsert works with HackerRank ID only', () => {
    store.upsertRosterEntries([{ username: 'https://www.hackerrank.com/profile/id_only_demo' }], 'replace');
    const saved = store.loadRoster();
    assert.strictEqual(saved.length, 1);
    assert.strictEqual(saved[0].username, 'id_only_demo');
    assert.strictEqual(saved[0].name, 'id_only_demo');
    assert.strictEqual(saved[0].rollNo, '');
  });

  await test('Topic extractor parses HackerRank contest titles', () => {
    assert.strictEqual(store.extractTopic('Linked List - Product ID Insertion'), 'Linked List');
    assert.strictEqual(store.extractTopic('Binary Search Tree - Validation'), 'Binary Search Tree');
    assert.strictEqual(store.extractTopic('Standalone Problem'), 'General');
  });

  await test('CSV cell neutralizes formula injection', () => {
    assert.strictEqual(store.csvCell('=cmd()'), "'=cmd()");
    assert.strictEqual(store.csvCell('+1+1'), "'+1+1");
    assert.strictEqual(store.csvCell('-2'), "'-2");
    assert.strictEqual(store.csvCell('@SUM(A1)'), "'@SUM(A1)");
    assert.strictEqual(store.csvCell('Normal, Text'), '"Normal, Text"');
  });

  await test('Ingest + diff creates solved activity events & preserves matrix on fast sync', () => {
    const cfg = store.loadConfig();
    store.upsertRosterEntries([
      { rollNo: 'VTU01', name: 'Ananya S', username: 'ananya_01', section: 'CSE-A' },
      { rollNo: 'VTU02', name: 'Rohan K', username: 'rohan_k', section: 'CSE-A' },
      { rollNo: 'VTU03', name: 'Missing Student', username: 'ghost_user', section: 'CSE-B' },
    ], 'replace');

    const nowSec = Math.floor(Date.now() / 1000);
    const snap1 = store.ingestSnapshot({
      contest: { slug: 'iii-dsa-avel-tech', name: 'III DSA |Vel Tech', started: true, ended: false, challenges_count: 2 },
      challenges: [
        { slug: 'll-1', name: 'Linked List - Insert', max_score: 10, solved_count: 1, total_count: 1 },
        { slug: 'st-1', name: 'Stack - Undo', max_score: 10, solved_count: 0, total_count: 0 },
      ],
      leaderboard: [
        { hacker: 'ANANYA_01', rank: 1, score: 10, time_taken: 120, timestamp: nowSec - 600, submitted_at: 'about 10 minutes' },
        { hacker: 'unmapped_guy', rank: 2, score: 5, time_taken: 300, timestamp: nowSec - 300, submitted_at: 'about 5 minutes' },
      ],
      challengeScores: {
        'll-1': [{ hacker: 'ANANYA_01', score: 10, language: 'cpp', timestamp: nowSec - 600, submitted_at: 'about 10 minutes' }],
      },
    }, cfg);
    assert.strictEqual(snap1.participants, 2);
    assert.strictEqual(snap1.matrixChallenges, 1);

    // Fast sync without challengeScores keeps previous matrix
    const snap2 = store.ingestSnapshot({
      contest: { slug: 'iii-dsa-avel-tech', name: 'III DSA |Vel Tech', started: true, ended: false, challenges_count: 2 },
      leaderboard: [
        { hacker: 'ANANYA_01', rank: 1, score: 20, time_taken: 240, timestamp: nowSec - 30 },
        { hacker: 'rohan_k', rank: 2, score: 10, time_taken: 280, timestamp: nowSec - 20 },
        { hacker: 'unmapped_guy', rank: 3, score: 5, time_taken: 300, timestamp: nowSec - 300 },
      ],
    }, cfg);
    assert.strictEqual(snap2.newEvents, 2);

    const view = store.buildDashboardView(cfg);
    assert.strictEqual(view.summary.trackedTotal, 3);
    assert.strictEqual(view.summary.startedCount, 2);
    assert.strictEqual(view.summary.notStartedCount, 1);
    assert.strictEqual(view.summary.unmappedCount, 1);
    assert.strictEqual(view.summary.classActiveChallenges, 1);
    // Strict roster-only privacy: non-roster participants are NOT returned in default view
    assert.strictEqual(view.students.length, 3);
    assert.ok(!view.students.some((s) => s.usernameKey === 'unmapped_guy'));
    assert.ok(!view.activity.some((e) => e.usernameKey === 'unmapped_guy'));
    const llTopic = view.topics.find((t) => t.topic === 'Linked List');
    assert.strictEqual(llTopic.classSolves, 1);
    assert.strictEqual(llTopic.classActiveChallenges, 1);

    // Case-insensitive username matching preserved matrix entry
    const ananya = view.students.find((s) => s.usernameKey === 'ananya_01');
    assert.strictEqual(ananya.solvedCount, 1);
    assert.strictEqual(ananya.recentDelta, 10);
    assert.strictEqual(ananya.status, 'active');
    assert.ok(ananya.lastActiveAt && !Number.isNaN(Date.parse(ananya.lastActiveAt)));

    const csv = store.buildCsvExport(view, { includeMatrix: true });
    assert.ok(csv.includes('Linked List - Insert'));
    assert.ok(csv.includes('ghost_user'));
    assert.ok(!csv.includes('unmapped_guy'));

    // Empty roster returns zero students even when snapshot has participants
    store.saveRoster([]);
    const emptyRosterView = store.buildDashboardView(cfg);
    assert.strictEqual(emptyRosterView.hasRoster, false);
    assert.strictEqual(emptyRosterView.students.length, 0);
  });

  await test('Userscript generator contains safe target endpoint and headers', () => {
    const script = buildUserscript({
      baseUrl: 'https://tracker.example.com/',
      contestSlug: 'iii-dsa-avel-tech',
      ingestKey: 'abc123',
    });
    assert.ok(script.includes('// ==UserScript=='));
    assert.ok(script.includes('https://tracker.example.com/api/ingest'));
    assert.ok(script.includes('@connect      tracker.example.com'));
  });

  await test('Top 5 performance scorer handles current and future attendance weights', () => {
    const now = Date.now();
    const baseStudents = [
      { username: 'a', usernameKey: 'a', name: 'A', score: 90, solvedCount: 9, lastActiveMs: now - 3600_000, timeTaken: 100 },
      { username: 'b', usernameKey: 'b', name: 'B', score: 60, solvedCount: 6, lastActiveMs: now - 10 * 86400_000, timeTaken: 200 },
      { username: 'c', usernameKey: 'c', name: 'C', score: 0, solvedCount: 0, lastActiveMs: null, timeTaken: null },
    ];
    const r1 = rankTopPerformers(baseStudents.map((x) => ({ ...x })), { activeChallengesRef: 10, nowMs: now }, 5);
    assert.strictEqual(r1.topPerformers.length, 2); // excludes 0-score unstarted student
    assert.strictEqual(r1.topPerformers[0].username, 'a');
    assert.strictEqual(r1.performanceWeights.score, 60);
    assert.strictEqual(r1.hasAttendanceData, false);

    // Future attendance automatically activates & re-normalizes weights
    const withAtt = [
      { ...baseStudents[0], attendancePct: 50 },
      { ...baseStudents[1], attendancePct: 100 },
    ];
    const r2 = rankTopPerformers(withAtt, { activeChallengesRef: 10, nowMs: now }, 5);
    assert.strictEqual(r2.hasAttendanceData, true);
    assert.ok(r2.performanceWeights.attendance > 0);
    const weightSum = Object.values(r2.performanceWeights).reduce((s, v) => s + v, 0);
    assert.strictEqual(weightSum, 100);
  });

  await test('WS2627 calendar totals and attendance 75% shortage math are exact', () => {
    assert.strictEqual(calendar.INSTRUCTIONAL_DAYS.length, 85);
    const sessions = calendar.generateScheduledSessions();
    assert.strictEqual(sessions.length, 95);
    assert.strictEqual(sessions.reduce((a, b) => a + b.periods, 0), 190);

    const safe = calendar.computeAttendanceNeed(8, 10, 75);
    assert.strictEqual(safe.status, 'safe');
    assert.strictEqual(safe.pct, 80);
    assert.strictEqual(safe.canSkip, 0);

    const shortage = calendar.computeAttendanceNeed(5, 10, 75);
    assert.strictEqual(shortage.status, 'shortage');
    assert.strictEqual(shortage.needed, 10); // (5+10)/(10+10)=15/20=75%
  });

  await test('saveSession and saveAttendance flow into dashboard & Top 5 scorer', () => {
    const cfg = store.loadConfig();
    store.upsertRosterEntries([
      { username: 's1', name: 'Student 1' },
      { username: 's2', name: 'Student 2' },
    ], 'replace');
    store.saveSession({
      sessionKey: '2026-12-30_AM',
      inClassSlugs: ['ll-1'],
      homeworkSlugs: ['st-1'],
      notes: 'Linked List day',
    });
    store.saveAttendance('2026-12-30_AM', { s1: 'P', s2: 'A' });
    const view = store.buildDashboardView(cfg);
    assert.strictEqual(view.academic.summary.heldSessions, 1);
    assert.strictEqual(view.academic.summary.assignedSessions, 1);
    const s1 = view.students.find((s) => s.usernameKey === 's1');
    const s2 = view.students.find((s) => s.usernameKey === 's2');
    assert.strictEqual(s1.attendance.pct, 100);
    assert.strictEqual(s2.attendance.pct, 0);
    assert.strictEqual(s2.attendance.status, 'shortage');
    assert.ok(view.performanceWeights.attendance > 0);
  });

  await test('store.init() cleanly uses local-json when DATABASE_URL is unset', async () => {
    const info = await store.init();
    assert.strictEqual(info.mode, 'local-json');
    assert.strictEqual(store.getStorageMode(), 'local-json');
    await store.flush();
  });

  await test('HTTP server enforces auth, serves dashboard, blocks traversal, exports CSV', async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const health = await fetch(`${base}/api/health`).then((r) => r.json());
      assert.strictEqual(health.ok, true);

      // Ingest rejects missing/wrong key
      const badIngest = await fetch(`${base}/api/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Ingest-Key': 'wrong' },
        body: JSON.stringify({}),
      });
      assert.strictEqual(badIngest.status, 401);

      // Admin rejects missing key
      const badAdmin = await fetch(`${base}/api/admin/setup`);
      assert.strictEqual(badAdmin.status, 401);

      // Admin accepts valid key
      const setup = await fetch(`${base}/api/admin/setup`, {
        headers: { 'X-Admin-Key': 'test-admin-key-123' },
      }).then((r) => r.json());
      assert.strictEqual(setup.contestSlug, 'iii-dsa-avel-tech');

      // Userscript endpoint returns JS
      const us = await fetch(`${base}/api/admin/sync-script.user.js`, {
        headers: { 'X-Admin-Key': 'test-admin-key-123' },
      });
      assert.strictEqual(us.status, 200);
      assert.ok((await us.text()).includes('GM_xmlhttpRequest'));

      // Add student via admin roster endpoint (HackerRank ID only!)
      const addRes = await fetch(`${base}/api/admin/roster`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Key': 'test-admin-key-123' },
        body: JSON.stringify({ entry: { username: 'ananya_01', name: 'Ananya S' } }),
      });
      assert.strictEqual(addRes.status, 200);

      // Ingest accepts valid key
      const okIngest = await fetch(`${base}/api/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Ingest-Key': 'test-ingest-key-456' },
        body: JSON.stringify({
          contest: { slug: 'iii-dsa-avel-tech', name: 'III DSA |Vel Tech', started: true },
          leaderboard: [{ hacker: 'ananya_01', rank: 1, score: 30, time_taken: 400 }],
        }),
      });
      assert.strictEqual(okIngest.status, 200);

      // Static traversal blocked
      const trav = await fetch(`${base}/..%2Fserver.js`);
      assert.ok(trav.status === 403 || trav.status === 404);

      // Dashboard & CSV work
      const dash = await fetch(`${base}/api/dashboard`).then((r) => r.json());
      assert.strictEqual(dash.summary.topScore, 30);

      const csvRes = await fetch(`${base}/api/export.csv?matrix=1`);
      assert.strictEqual(csvRes.status, 200);
      assert.ok((await csvRes.text()).includes('Ananya S'));

      const htmlRes = await fetch(`${base}/`);
      assert.strictEqual(htmlRes.status, 200);
      assert.ok((await htmlRes.text()).includes('AT Student Tracker'));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`\nAll ${passed} tests passed!`);
}

run().catch((err) => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.error('TEST FAILED:', err);
  process.exit(1);
});
