/** What the slot of a dose is decided from: the plans now and before. */
const SCHEDULE_SELECT = {
  id: true,
  windowStart: true,
  windowEnd: true,
  daysOfWeek: true,
  timesOfDay: true,
  reminderGraceMinutes: true,
  rrule: true,
  rollingIntervalDays: true,
  scheduleType: true,
  cyclicOnWeeks: true,
  cyclicOffWeeks: true,
  // The persisted per-dose window the band attribution honours so
  // the write/edit slot binding uses the SAME on-time window as the % + history.
  doseWindows: true,
  lineId: true,
} as const;

export const ATTRIBUTE_MEDICATION_SELECT = {
  id: true,
  startsOn: true,
  endsOn: true,
  endedAt: true,
  oneShot: true,
  createdAt: true,
  schedules: { select: SCHEDULE_SELECT },
  // Archived schedule eras: a write/edit at a historical instant
  // attributes against the era that was live at that takenAt.
  scheduleRevisions: {
    orderBy: { validFrom: "asc" },
    select: {
      id: true,
      validFrom: true,
      validUntil: true,
      payload: true,
      supersededByRevisionId: true,
    },
  },
} as const;
