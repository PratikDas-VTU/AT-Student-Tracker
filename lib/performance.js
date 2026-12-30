'use strict';

/**
 * Extensible composite student performance scorer.
 * Computes a normalized 0-100 score using all active signals.
 * Future metrics (e.g. attendancePct) plug in cleanly: when absent/null on all
 * students, their weight is automatically excluded and remaining weights re-normalize to 100%.
 */

const PERFORMANCE_WEIGHTS = {
  score: 0.60,
  solved: 0.25,
  recency: 0.15,
  // Future additions activate automatically when present on student objects:
  attendance: 0.20,
};

function computeRecencyRatio(lastActiveMs, nowMs) {
  if (!lastActiveMs) return 0;
  const ageHours = Math.max(0, (nowMs - lastActiveMs) / 3_600_000);
  if (ageHours <= 24) return 1;
  if (ageHours <= 72) return 0.7;
  if (ageHours <= 168) return 0.4;
  return 0.15;
}

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function computeStudentPerformance(student, context) {
  const {
    maxScoreRef = 10,
    activeChallengesRef = 1,
    nowMs = Date.now(),
    hasAttendanceData = false,
  } = context || {};

  const scoreRatio = maxScoreRef > 0 ? clamp01((student.score || 0) / maxScoreRef) : 0;
  const solvedRatio = activeChallengesRef > 0 ? clamp01((student.solvedCount || 0) / activeChallengesRef) : 0;
  const recencyRatio = student.score > 0 ? computeRecencyRatio(student.lastActiveMs, nowMs) : 0;

  const components = [
    { key: 'score', weight: PERFORMANCE_WEIGHTS.score, ratio: scoreRatio },
    { key: 'solved', weight: PERFORMANCE_WEIGHTS.solved, ratio: solvedRatio },
    { key: 'recency', weight: PERFORMANCE_WEIGHTS.recency, ratio: recencyRatio },
  ];

  let attendanceRatio = null;
  if (hasAttendanceData && student.attendancePct !== null && student.attendancePct !== undefined) {
    attendanceRatio = clamp01(Number(student.attendancePct) / 100);
    components.push({ key: 'attendance', weight: PERFORMANCE_WEIGHTS.attendance, ratio: attendanceRatio });
  }

  const totalWeight = components.reduce((acc, c) => acc + c.weight, 0) || 1;
  const weightedSum = components.reduce((acc, c) => acc + c.weight * c.ratio, 0);
  const overallScore = Math.round((weightedSum / totalWeight) * 1000) / 10; // 1 decimal (0-100)

  const breakdown = {
    scorePct: Math.round(scoreRatio * 100),
    solvedPct: Math.round(solvedRatio * 100),
    recencyPct: Math.round(recencyRatio * 100),
    attendancePct: attendanceRatio !== null ? Math.round(attendanceRatio * 100) : null,
  };

  const activeWeights = {};
  let sumPct = 0;
  for (const c of components) {
    const pct = Math.round((c.weight / totalWeight) * 100);
    activeWeights[c.key] = pct;
    sumPct += pct;
  }
  if (components.length > 0 && sumPct !== 100) {
    // Keep displayed percentage badges summing cleanly to exactly 100
    const mainKey = components[0].key;
    activeWeights[mainKey] += 100 - sumPct;
  }

  return { overallScore, breakdown, activeWeights };
}

function rankTopPerformers(students, context, limit = 5) {
  const hasAttendanceData = students.some((s) => s.attendancePct !== null && s.attendancePct !== undefined);
  const maxScoreRef = Math.max(
    10,
    ...students.map((s) => Number(s.score || 0)),
    Number(context?.activeChallengesRef || 0) * 10
  );
  const activeChallengesRef = Math.max(
    1,
    Number(context?.activeChallengesRef || 0),
    ...students.map((s) => Number(s.solvedCount || 0))
  );

  const enrichedContext = {
    maxScoreRef,
    activeChallengesRef,
    nowMs: context?.nowMs || Date.now(),
    hasAttendanceData,
  };

  let activeWeights = null;
  for (const s of students) {
    const perf = computeStudentPerformance(s, enrichedContext);
    s.overallScore = perf.overallScore;
    s.performanceBreakdown = perf.breakdown;
    if (!activeWeights) activeWeights = perf.activeWeights;
  }

  const topPerformers = students
    .filter((s) => (s.score || 0) > 0 || (hasAttendanceData && (s.attendancePct || 0) > 0))
    .slice()
    .sort((a, b) => {
      if (b.overallScore !== a.overallScore) return b.overallScore - a.overallScore;
      if ((b.score || 0) !== (a.score || 0)) return (b.score || 0) - (a.score || 0);
      if ((b.solvedCount || 0) !== (a.solvedCount || 0)) return (b.solvedCount || 0) - (a.solvedCount || 0);
      return (a.timeTaken ?? Infinity) - (b.timeTaken ?? Infinity);
    })
    .slice(0, limit)
    .map((s, idx) => ({
      position: idx + 1,
      username: s.username,
      usernameKey: s.usernameKey,
      name: s.name,
      rollNo: s.rollNo,
      section: s.section,
      score: s.score,
      solvedCount: s.solvedCount,
      lastActiveAt: s.lastActiveAt,
      status: s.status,
      overallScore: s.overallScore,
      breakdown: s.performanceBreakdown,
    }));

  return {
    topPerformers,
    performanceWeights: activeWeights || { score: 60, solved: 25, recency: 15 },
    hasAttendanceData,
  };
}

module.exports = {
  PERFORMANCE_WEIGHTS,
  computeStudentPerformance,
  rankTopPerformers,
};
