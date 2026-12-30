'use strict';

/**
 * Vel Tech Rangarajan Dr. Sagunthala R&D Institute of Science and Technology
 * WS2627 Academic Calendar (AY 2026-27)
 * Reopening: 2026-12-28 | Winter Break: 2027-01-09..19 | Last Instructional Day: 2027-05-05
 * Total Instructional Days: 85
 *
 * Algorithmic Techniques weekly timetable (2-period blocks):
 * - Mon: 08:45-10:35 AM, 01:45-03:35 PM (2 sessions / 4 periods)
 * - Tue: 08:45-10:35 AM (1 session / 2 periods)
 * - Wed: 08:45-10:35 AM, 01:45-03:35 PM (2 sessions / 4 periods)
 * - Thu: 10:45-12:35 PM (1 session / 2 periods)
 * - Fri: none
 */

const CALENDAR_META = {
  term: 'WS2627',
  academicYear: '2026-27',
  reopeningDate: '2026-12-28',
  lastInstructionalDate: '2027-05-05',
  totalInstructionalDays: 85,
  practicalExamStart: '2027-05-10',
  theoryExamStart: '2027-05-18',
};

const INSTRUCTIONAL_DAYS = [
  // December 2026 (4)
  { date: '2026-12-28', day: 'Mon', wd: 'WD-01', note: 'Commencement of Classes' },
  { date: '2026-12-29', day: 'Tue', wd: 'WD-02' },
  { date: '2026-12-30', day: 'Wed', wd: 'WD-03' },
  { date: '2026-12-31', day: 'Thu', wd: 'WD-04' },

  // January 2027 (12)
  { date: '2027-01-04', day: 'Mon', wd: 'WD-05' },
  { date: '2027-01-05', day: 'Tue', wd: 'WD-06' },
  { date: '2027-01-06', day: 'Wed', wd: 'WD-07' },
  { date: '2027-01-07', day: 'Thu', wd: 'WD-08' },
  { date: '2027-01-08', day: 'Fri', wd: 'WD-09' },
  { date: '2027-01-20', day: 'Wed', wd: 'WD-10' },
  { date: '2027-01-21', day: 'Thu', wd: 'WD-11' },
  { date: '2027-01-23', day: 'Sat', wd: 'WD-12', note: 'Instructional Saturday', instructionalSaturday: true },
  { date: '2027-01-25', day: 'Mon', wd: 'WD-13' },
  { date: '2027-01-27', day: 'Wed', wd: 'WD-14' },
  { date: '2027-01-28', day: 'Thu', wd: 'WD-15' },
  { date: '2027-01-29', day: 'Fri', wd: 'WD-16' },

  // February 2027 (22)
  { date: '2027-02-01', day: 'Mon', wd: 'WD-17' },
  { date: '2027-02-02', day: 'Tue', wd: 'WD-18' },
  { date: '2027-02-03', day: 'Wed', wd: 'WD-19' },
  { date: '2027-02-04', day: 'Thu', wd: 'WD-20' },
  { date: '2027-02-05', day: 'Fri', wd: 'WD-21' },
  { date: '2027-02-08', day: 'Mon', wd: 'WD-22' },
  { date: '2027-02-09', day: 'Tue', wd: 'WD-23', note: 'CIA Test-1 – Group A' },
  { date: '2027-02-10', day: 'Wed', wd: 'WD-24' },
  { date: '2027-02-11', day: 'Thu', wd: 'WD-25' },
  { date: '2027-02-12', day: 'Fri', wd: 'WD-26' },
  { date: '2027-02-13', day: 'Sat', wd: 'WD-27', note: 'Instructional Saturday', instructionalSaturday: true },
  { date: '2027-02-15', day: 'Mon', wd: 'WD-28' },
  { date: '2027-02-16', day: 'Tue', wd: 'WD-29' },
  { date: '2027-02-17', day: 'Wed', wd: 'WD-30' },
  { date: '2027-02-18', day: 'Thu', wd: 'WD-31' },
  { date: '2027-02-19', day: 'Fri', wd: 'WD-32' },
  { date: '2027-02-22', day: 'Mon', wd: 'WD-33' },
  { date: '2027-02-23', day: 'Tue', wd: 'WD-34', note: 'CIA Test-1 – Group B' },
  { date: '2027-02-24', day: 'Wed', wd: 'WD-35' },
  { date: '2027-02-25', day: 'Thu', wd: 'WD-36' },
  { date: '2027-02-26', day: 'Fri', wd: 'WD-37' },
  { date: '2027-02-27', day: 'Sat', wd: 'WD-38', note: 'Instructional Saturday', instructionalSaturday: true },

  // March 2027 (23)
  { date: '2027-03-01', day: 'Mon', wd: 'WD-39' },
  { date: '2027-03-02', day: 'Tue', wd: 'WD-40' },
  { date: '2027-03-03', day: 'Wed', wd: 'WD-41' },
  { date: '2027-03-04', day: 'Thu', wd: 'WD-42' },
  { date: '2027-03-05', day: 'Fri', wd: 'WD-43' },
  { date: '2027-03-08', day: 'Mon', wd: 'WD-44' },
  { date: '2027-03-09', day: 'Tue', wd: 'WD-45' },
  { date: '2027-03-11', day: 'Thu', wd: 'WD-46' },
  { date: '2027-03-12', day: 'Fri', wd: 'WD-47' },
  { date: '2027-03-13', day: 'Sat', wd: 'WD-48', note: 'Instructional Saturday', instructionalSaturday: true },
  { date: '2027-03-15', day: 'Mon', wd: 'WD-49' },
  { date: '2027-03-16', day: 'Tue', wd: 'WD-50', note: 'CIA Test-2 / MT-1 – Group A' },
  { date: '2027-03-17', day: 'Wed', wd: 'WD-51' },
  { date: '2027-03-18', day: 'Thu', wd: 'WD-52' },
  { date: '2027-03-19', day: 'Fri', wd: 'WD-53' },
  { date: '2027-03-22', day: 'Mon', wd: 'WD-54' },
  { date: '2027-03-23', day: 'Tue', wd: 'WD-55' },
  { date: '2027-03-24', day: 'Wed', wd: 'WD-56' },
  { date: '2027-03-25', day: 'Thu', wd: 'WD-57' },
  { date: '2027-03-27', day: 'Sat', wd: 'WD-58', note: 'Instructional Saturday', instructionalSaturday: true },
  { date: '2027-03-29', day: 'Mon', wd: 'WD-59' },
  { date: '2027-03-30', day: 'Tue', wd: 'WD-60' },
  { date: '2027-03-31', day: 'Wed', wd: 'WD-61' },

  // April 2027 (21)
  { date: '2027-04-01', day: 'Thu', wd: 'WD-62' },
  { date: '2027-04-02', day: 'Fri', wd: 'WD-63' },
  { date: '2027-04-05', day: 'Mon', wd: 'WD-64' },
  { date: '2027-04-06', day: 'Tue', wd: 'WD-65' },
  { date: '2027-04-08', day: 'Thu', wd: 'WD-66' },
  { date: '2027-04-09', day: 'Fri', wd: 'WD-67' },
  { date: '2027-04-10', day: 'Sat', wd: 'WD-68', note: 'Instructional Saturday', instructionalSaturday: true },
  { date: '2027-04-12', day: 'Mon', wd: 'WD-69' },
  { date: '2027-04-13', day: 'Tue', wd: 'WD-70' },
  { date: '2027-04-15', day: 'Thu', wd: 'WD-71' },
  { date: '2027-04-16', day: 'Fri', wd: 'WD-72' },
  { date: '2027-04-20', day: 'Tue', wd: 'WD-73', note: 'CIA Test-3 / MT-2 – Group A; CIA Test-2 / MT-1 – Group B' },
  { date: '2027-04-21', day: 'Wed', wd: 'WD-74' },
  { date: '2027-04-22', day: 'Thu', wd: 'WD-75' },
  { date: '2027-04-23', day: 'Fri', wd: 'WD-76' },
  { date: '2027-04-24', day: 'Sat', wd: 'WD-77', note: 'Instructional Saturday', instructionalSaturday: true },
  { date: '2027-04-26', day: 'Mon', wd: 'WD-78' },
  { date: '2027-04-27', day: 'Tue', wd: 'WD-79' },
  { date: '2027-04-28', day: 'Wed', wd: 'WD-80', note: 'Model Practical – Groups A & B' },
  { date: '2027-04-29', day: 'Thu', wd: 'WD-81' },
  { date: '2027-04-30', day: 'Fri', wd: 'WD-82' },

  // May 2027 (3)
  { date: '2027-05-03', day: 'Mon', wd: 'WD-83' },
  { date: '2027-05-04', day: 'Tue', wd: 'WD-84' },
  { date: '2027-05-05', day: 'Wed', wd: 'WD-85', note: 'Last Instructional Day' },
];

const HOLIDAYS = [
  { date: '2027-01-01', name: 'New Year' },
  { date: '2027-01-09', endDate: '2027-01-19', name: 'Winter Semester Break' },
  { date: '2027-01-22', name: 'Thai Poosam' },
  { date: '2027-01-26', name: 'Republic Day' },
  { date: '2027-03-10', name: 'Ramzan' },
  { date: '2027-03-26', name: 'Good Friday' },
  { date: '2027-04-07', name: 'Ugadhi' },
  { date: '2027-04-14', name: 'Tamil New Year' },
  { date: '2027-04-19', name: 'Mahaveer Jayanthi' },
  { date: '2027-05-01', name: 'May Day' },
];

// Algorithmic Techniques 2-period class blocks by weekday
const AT_TIMETABLE = {
  Mon: [
    { slot: 'AM', label: '8:45–10:35 AM', periods: 2 },
    { slot: 'PM', label: '1:45–3:35 PM', periods: 2 },
  ],
  Tue: [
    { slot: 'AM', label: '8:45–10:35 AM', periods: 2 },
  ],
  Wed: [
    { slot: 'AM', label: '8:45–10:35 AM', periods: 2 },
    { slot: 'PM', label: '1:45–3:35 PM', periods: 2 },
  ],
  Thu: [
    { slot: 'MID', label: '10:45–12:35 PM', periods: 2 },
  ],
  Fri: [],
};

function generateScheduledSessions() {
  const sessions = [];
  for (const d of INSTRUCTIONAL_DAYS) {
    const blocks = AT_TIMETABLE[d.day] || [];
    for (const b of blocks) {
      sessions.push({
        sessionKey: `${d.date}_${b.slot}`,
        date: d.date,
        day: d.day,
        wdNo: d.wd,
        slot: b.slot,
        slotLabel: b.label,
        periods: b.periods,
        calendarNote: d.note || '',
      });
    }
  }
  return sessions;
}

function getTodayIstDate() {
  // Format current date in Asia/Kolkata (Vel Tech local timezone)
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  return parts;
}

function computeAttendanceNeed(attended, held, requiredPct = 75) {
  const target = Math.max(1, Math.min(100, Number(requiredPct) || 75)) / 100;
  if (held <= 0) {
    return { pct: null, status: 'none', needed: 0, canSkip: 0 };
  }
  const pct = Math.round((attended / held) * 1000) / 10;
  if (attended / held >= target) {
    // Max consecutive future absences while staying >= target
    const canSkip = Math.max(0, Math.floor(attended / target - held));
    const status = pct < requiredPct + 5 ? 'borderline' : 'safe';
    return { pct, status, needed: 0, canSkip };
  }
  // Consecutive future classes required: (attended + x) / (held + x) >= target
  const needed = target >= 1
    ? Infinity
    : Math.max(1, Math.ceil((target * held - attended) / (1 - target)));
  return { pct, status: 'shortage', needed, canSkip: 0 };
}

module.exports = {
  CALENDAR_META,
  INSTRUCTIONAL_DAYS,
  HOLIDAYS,
  AT_TIMETABLE,
  generateScheduledSessions,
  getTodayIstDate,
  computeAttendanceNeed,
};
