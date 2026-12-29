/**
 * v1.8.5 — `computeNextDueAt` tests, focused on the rolling-cadence
 * first-dose semantics.
 *
 * The server computes `nextDueAt` by asking the canonical engine for the
 * earliest next slot across a medication's schedules. The medically
 * important case: a rolling course whose `startsOn` is earlier today with
 * no intake logged must surface its start dose as DUE/OVERDUE ("take
 * now"), not roll it forward by N days (which also suppressed its
 * reminder, since the worker shares the engine).
 */
import { describe, expect, it } from "vitest";

import {
  computeNextDueAt,
  toResolvedSlotMark,
  type ResolvedSlotMark,
} from "../next-due";
import type { WorkerMedicationRow, WorkerScheduleRow } from "../worker-helpers";

/** A slot-anchored resolved mark (the write paths' canonical shape). */
function mark(at: Date): ResolvedSlotMark {
  return { at, slotAnchored: true };
}

function d(iso: string): Date {
  return new Date(iso);
}

function makeMedication(
  overrides: Partial<WorkerMedicationRow> = {},
): WorkerMedicationRow {
  return {
    id: "med-1",
    startsOn: null,
    endsOn: null,
    endedAt: null,
    oneShot: false,
    createdAt: d("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

function makeRollingSchedule(
  overrides: Partial<WorkerScheduleRow> = {},
): WorkerScheduleRow {
  return {
    id: "sched-1",
    windowStart: "08:00",
    windowEnd: "09:00",
    daysOfWeek: null,
    timesOfDay: ["08:00"],
    reminderGraceMinutes: null,
    rrule: null,
    rollingIntervalDays: 7,
    scheduleType: "SCHEDULED",
    cyclicOnWeeks: null,
    cyclicOffWeeks: null,
    ...overrides,
  };
}

const BERLIN = "Europe/Berlin";

function berlinDay(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: BERLIN,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

describe("computeNextDueAt — rolling first dose", () => {
  it("surfaces an overdue first dose (past startsOn, no intake) as DUE today", () => {
    const startsOn = d("2026-06-10T06:00:00Z"); // 08:00 Berlin slot is past
    const now = d("2026-06-10T12:00:00Z"); // noon, after the slot
    const next = computeNextDueAt({
      medication: makeMedication({ startsOn }),
      schedules: [makeRollingSchedule()],
      now,
      userTz: BERLIN,
      lastIntakeAt: null,
    });
    expect(next).not.toBeNull();
    expect(next!.getTime()).toBeLessThan(now.getTime()); // overdue
    expect(berlinDay(next!)).toBe("2026-06-10");
  });

  it("returns the future first dose AT startsOn (no intake) without adding N", () => {
    const startsOn = d("2026-06-12T00:00:00Z");
    const now = d("2026-06-10T12:00:00Z");
    const next = computeNextDueAt({
      medication: makeMedication({ startsOn }),
      schedules: [makeRollingSchedule()],
      now,
      userTz: BERLIN,
      lastIntakeAt: null,
    });
    expect(next).not.toBeNull();
    expect(berlinDay(next!)).toBe("2026-06-12");
  });

  it("re-anchors on lastIntakeAt + N once an intake exists", () => {
    const now = d("2026-06-10T12:00:00Z");
    const next = computeNextDueAt({
      medication: makeMedication({ startsOn: d("2026-06-01T00:00:00Z") }),
      schedules: [makeRollingSchedule()],
      now,
      userTz: BERLIN,
      lastIntakeAt: d("2026-06-09T08:00:00Z"),
    });
    expect(next).not.toBeNull();
    expect(berlinDay(next!)).toBe("2026-06-16"); // 2026-06-09 + 7d
  });

  it("returns null when no schedules", () => {
    const next = computeNextDueAt({
      medication: makeMedication(),
      schedules: [],
      now: d("2026-06-10T12:00:00Z"),
      userTz: BERLIN,
      lastIntakeAt: null,
    });
    expect(next).toBeNull();
  });
});

/**
 * v1.15.10 BUG 2 — next-due must advance past slots the user has already
 * resolved (taken / skipped / auto-missed) and surface the next genuinely
 * OPEN slot, not re-surface a present/past resolved slot ("träge").
 *
 * Twice-daily med, 07:00 + 19:00 Berlin. In June Berlin is UTC+2, so the
 * canonical slots are 05:00 UTC (07:00) and 17:00 UTC (19:00).
 */
describe("computeNextDueAt — skip resolved slots (twice-daily)", () => {
  function twiceDaily(): WorkerScheduleRow {
    return {
      id: "sched-2x",
      windowStart: "07:00",
      windowEnd: "19:00",
      daysOfWeek: null,
      timesOfDay: ["07:00", "19:00"],
      reminderGraceMinutes: null,
      rrule: null,
      rollingIntervalDays: null,
      scheduleType: "SCHEDULED",
      cyclicOnWeeks: null,
      cyclicOffWeeks: null,
    };
  }

  it("advances to tomorrow's 07:00 when both of today's slots are resolved", () => {
    // Afternoon: 07:00 already past + logged, 19:00 logged early. Both today's
    // slots resolved → next must be tomorrow 07:00, not today 19:00.
    const now = d("2026-06-10T16:00:00Z"); // 18:00 Berlin, before the 19:00 slot
    const next = computeNextDueAt({
      medication: makeMedication(),
      schedules: [twiceDaily()],
      now,
      userTz: BERLIN,
      lastIntakeAt: d("2026-06-10T15:30:00Z"),
      resolvedSlots: [
        mark(d("2026-06-10T05:00:00Z")), // today 07:00 Berlin
        mark(d("2026-06-10T17:00:00Z")), // today 19:00 Berlin
      ],
    });
    expect(next).not.toBeNull();
    expect(berlinDay(next!)).toBe("2026-06-11");
    // 07:00 Berlin = 05:00 UTC.
    expect(next!.toISOString()).toBe("2026-06-11T05:00:00.000Z");
  });

  it("surfaces today's 19:00 when only the 07:00 slot is resolved", () => {
    const now = d("2026-06-10T16:00:00Z"); // 18:00 Berlin
    const next = computeNextDueAt({
      medication: makeMedication(),
      schedules: [twiceDaily()],
      now,
      userTz: BERLIN,
      lastIntakeAt: d("2026-06-10T07:13:00Z"),
      resolvedSlots: [mark(d("2026-06-10T05:00:00Z"))], // only today 07:00
    });
    expect(next).not.toBeNull();
    expect(next!.toISOString()).toBe("2026-06-10T17:00:00.000Z"); // today 19:00
  });

  it("keeps the legacy purely-time-anchored next-due when no resolvedSlots passed", () => {
    const now = d("2026-06-10T16:00:00Z"); // 18:00 Berlin → next slot is 19:00
    const next = computeNextDueAt({
      medication: makeMedication(),
      schedules: [twiceDaily()],
      now,
      userTz: BERLIN,
      lastIntakeAt: null,
    });
    expect(next).not.toBeNull();
    expect(next!.toISOString()).toBe("2026-06-10T17:00:00.000Z"); // today 19:00
  });
});

/**
 * v1.16.1 — a stale / degenerate legacy window must NEVER determine
 * next-due once `timesOfDay` exists. Regression fixture: a twice-daily
 * med whose schedule row still carries the historic `07:00 / 07:00`
 * point window while the canonical dose times moved to 09:00 / 21:00.
 * The card read "today, 07:00" off the window; the engine must anchor on
 * the timesOfDay slots exclusively.
 */
describe("computeNextDueAt — stale degenerate window never wins over timesOfDay", () => {
  function staleWindowTwiceDaily(): WorkerScheduleRow {
    return {
      id: "sched-stale",
      windowStart: "07:00",
      windowEnd: "07:00",
      daysOfWeek: null,
      timesOfDay: ["09:00", "21:00"],
      reminderGraceMinutes: null,
      rrule: null,
      rollingIntervalDays: null,
      scheduleType: "SCHEDULED",
      cyclicOnWeeks: null,
      cyclicOffWeeks: null,
    };
  }

  it("returns today's 09:00 slot before the morning dose", () => {
    const now = d("2026-06-10T06:00:00Z"); // 08:00 Berlin
    const next = computeNextDueAt({
      medication: makeMedication(),
      schedules: [staleWindowTwiceDaily()],
      now,
      userTz: BERLIN,
      lastIntakeAt: null,
    });
    expect(next).not.toBeNull();
    // 09:00 Berlin (CEST, UTC+2) = 07:00 UTC — never the stale 07:00 window.
    expect(next!.toISOString()).toBe("2026-06-10T07:00:00.000Z");
  });

  it("returns today's 21:00 slot between the doses", () => {
    const now = d("2026-06-10T08:00:00Z"); // 10:00 Berlin
    const next = computeNextDueAt({
      medication: makeMedication(),
      schedules: [staleWindowTwiceDaily()],
      now,
      userTz: BERLIN,
      lastIntakeAt: null,
    });
    expect(next).not.toBeNull();
    // 21:00 Berlin = 19:00 UTC.
    expect(next!.toISOString()).toBe("2026-06-10T19:00:00.000Z");
  });
});

/**
 * v1.16.9 — an AD-HOC row (`scheduledFor === takenAt`) must never
 * ±6h-resolve a DIFFERENT slot. The proven failure: twice-daily 08:00 /
 * 20:00 Berlin, an ad-hoc take at 14:30 sat within 6h of tonight's 20:00
 * anchor and resolved it — the genuinely-due dose disappeared from the
 * card while the ledger still counted the slot missed.
 */
describe("resolved-slot marks — ad-hoc rows only match their own anchor", () => {
  const medication = makeMedication();
  // 08:00 / 20:00 Berlin (CEST): 06:00Z / 18:00Z.
  function schedule(): WorkerScheduleRow {
    return {
      id: "sched-2x",
      windowStart: "08:00",
      windowEnd: "20:00",
      daysOfWeek: null,
      timesOfDay: ["08:00", "20:00"],
      reminderGraceMinutes: null,
      rrule: null,
      rollingIntervalDays: null,
      scheduleType: "SCHEDULED",
      cyclicOnWeeks: null,
      cyclicOffWeeks: null,
    };
  }
  const ADHOC_1430 = d("2026-06-10T12:30:00Z"); // 14:30 Berlin

  it("a 14:30 ad-hoc take leaves tonight's 20:00 slot due", () => {
    const now = d("2026-06-10T15:00:00Z"); // 17:00 Berlin
    const next = computeNextDueAt({
      medication,
      schedules: [schedule()],
      now,
      userTz: BERLIN,
      lastIntakeAt: ADHOC_1430,
      resolvedSlots: [
        // The morning slot was genuinely taken (slot-anchored row)…
        mark(d("2026-06-10T06:00:00Z")),
        // …and the 14:30 take recorded ad-hoc (`scheduledFor === takenAt`).
        toResolvedSlotMark({ scheduledFor: ADHOC_1430, takenAt: ADHOC_1430 }),
      ],
    });
    expect(next).not.toBeNull();
    // Tonight's 20:00 Berlin (18:00Z) stays due — the ad-hoc row must not
    // resolve it across the radius.
    expect(next!.toISOString()).toBe("2026-06-10T18:00:00.000Z");
  });
});

/**
 * v1.16.11 (#316) — as-needed (PRN) medications persist ZERO schedule
 * rows, so every due surface (list cards, dashboard, reminder worker)
 * resolves null by construction. Pin both the forward next-due and the
 * display-due (open-overdue) paths on the empty schedule list, with a
 * recent intake present — a logged ad-hoc take must not conjure a due.
 */
describe("as-needed (zero schedules) — never due", () => {
  it("computeNextDueAt returns null even with a recent intake", () => {
    const now = new Date();
    const next = computeNextDueAt({
      medication: makeMedication({
        createdAt: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000),
      }),
      schedules: [],
      now,
      userTz: BERLIN,
      lastIntakeAt: new Date(now.getTime() - 2 * 60 * 60 * 1000),
    });
    expect(next).toBeNull();
  });
});

/**
 * A resolved row stands for exactly ONE occurrence: the one nearest to its
 * anchor, and only within the drift radius. The former flat ±6 h radius
 * reached the sibling slot on any cadence closer than twelve hours, so the
 * first dose's row resolved the second occurrence too, the walk jumped to
 * tomorrow, and the second dose could never be logged from the card.
 *
 * Berlin is UTC+2 in June / September: 19:49 + 23:59 local are 17:49Z +
 * 21:59Z; 08:00 + 12:00 local are 06:00Z + 10:00Z.
 */
describe("resolved-slot marks — a row resolves only its nearest occurrence", () => {
  const medication = makeMedication();
  function closeSlots(timesOfDay: string[]): WorkerScheduleRow {
    return {
      id: "sched-close",
      windowStart: timesOfDay[0],
      windowEnd: timesOfDay[timesOfDay.length - 1],
      daysOfWeek: null,
      timesOfDay,
      reminderGraceMinutes: null,
      rrule: null,
      rollingIntervalDays: null,
      scheduleType: "SCHEDULED",
      cyclicOnWeeks: null,
      cyclicOffWeeks: null,
    };
  }

  it("19:49 taken leaves 23:59 the same day due, not tomorrow's 19:49", () => {
    const now = d("2026-09-10T18:00:00Z"); // 20:00 Berlin
    const next = computeNextDueAt({
      medication,
      schedules: [closeSlots(["19:49", "23:59"])],
      now,
      userTz: BERLIN,
      lastIntakeAt: d("2026-09-10T17:49:12Z"),
      resolvedSlots: [mark(d("2026-09-10T17:49:00Z"))],
    });
    expect(next).not.toBeNull();
    expect(next!.toISOString()).toBe("2026-09-10T21:59:00.000Z");
  });

  it("08:00 taken, 12:00 pending → next due is 12:00", () => {
    const now = d("2026-06-10T07:00:00Z"); // 09:00 Berlin
    const next = computeNextDueAt({
      medication,
      schedules: [closeSlots(["08:00", "12:00"])],
      now,
      userTz: BERLIN,
      lastIntakeAt: d("2026-06-10T06:03:00Z"),
      resolvedSlots: [mark(d("2026-06-10T06:00:00Z"))],
    });
    expect(next).not.toBeNull();
    expect(next!.toISOString()).toBe("2026-06-10T10:00:00.000Z");
  });

  it("every four hours: the first take leaves the second slot due", () => {
    const now = d("2026-06-10T05:00:00Z"); // 07:00 Berlin
    const next = computeNextDueAt({
      medication,
      schedules: [
        closeSlots(["02:00", "06:00", "10:00", "14:00", "18:00", "22:00"]),
      ],
      now,
      userTz: BERLIN,
      lastIntakeAt: d("2026-06-10T04:02:00Z"),
      resolvedSlots: [
        mark(d("2026-06-10T00:00:00Z")), // 02:00 Berlin
        mark(d("2026-06-10T04:00:00Z")), // 06:00 Berlin
      ],
    });
    expect(next).not.toBeNull();
    expect(next!.toISOString()).toBe("2026-06-10T08:00:00.000Z"); // 10:00 Berlin
  });

  it("a drifted slot-anchored row still resolves its nearest occurrence", () => {
    // The case the radius always protected: a row whose anchor sits off
    // the canonical instant (a pre-snap row, or an instant that moved
    // under it) resolves the occurrence it is nearest to.
    const now = d("2026-06-10T08:00:00Z"); // 10:00 Berlin
    const next = computeNextDueAt({
      medication,
      schedules: [closeSlots(["08:00", "20:00"])],
      now,
      userTz: BERLIN,
      lastIntakeAt: d("2026-06-10T07:13:00Z"),
      // Anchored 09:13 Berlin, 1 h 13 min off the 08:00 slot.
      resolvedSlots: [mark(d("2026-06-10T07:13:00Z"))],
    });
    expect(next).not.toBeNull();
    expect(next!.toISOString()).toBe("2026-06-10T18:00:00.000Z"); // 20:00 Berlin
  });

  it("an ad-hoc row between two close slots resolves neither", () => {
    const adhoc = d("2026-06-10T08:30:00Z"); // 10:30 Berlin
    const now = d("2026-06-10T09:00:00Z"); // 11:00 Berlin
    const next = computeNextDueAt({
      medication,
      schedules: [closeSlots(["08:00", "12:00"])],
      now,
      userTz: BERLIN,
      lastIntakeAt: adhoc,
      resolvedSlots: [
        mark(d("2026-06-10T06:00:00Z")),
        toResolvedSlotMark({ scheduledFor: adhoc, takenAt: adhoc }),
      ],
    });
    expect(next).not.toBeNull();
    expect(next!.toISOString()).toBe("2026-06-10T10:00:00.000Z"); // 12:00 Berlin
  });

  it("a row exactly midway between two slots resolves the earlier one", () => {
    // 08:00 + 12:00 Berlin, a row anchored at 10:00: the tie goes to 08:00,
    // so 12:00 stays due.
    const now = d("2026-06-10T07:00:00Z"); // 09:00 Berlin
    const next = computeNextDueAt({
      medication,
      schedules: [closeSlots(["08:00", "12:00"])],
      now,
      userTz: BERLIN,
      lastIntakeAt: d("2026-06-10T08:00:00Z"),
      resolvedSlots: [mark(d("2026-06-10T08:00:00Z"))], // 10:00 Berlin
    });
    expect(next).not.toBeNull();
    expect(next!.toISOString()).toBe("2026-06-10T10:00:00.000Z"); // 12:00 Berlin
  });

  it("on the 25-hour fall-back day a slot across the repeated hour stays due", () => {
    // 2026-10-25 Berlin falls back at 03:00 CEST to 02:00 CET. 01:00 local
    // is 2026-10-24T23:00Z (CEST); 03:00 local is 02:00Z (CET), three hours
    // on. Taking the 01:00 dose must leave 03:00 due.
    const now = d("2026-10-25T00:00:00Z");
    const next = computeNextDueAt({
      medication,
      schedules: [closeSlots(["01:00", "03:00"])],
      now,
      userTz: BERLIN,
      lastIntakeAt: d("2026-10-24T23:00:00Z"),
      resolvedSlots: [mark(d("2026-10-24T23:00:00Z"))],
    });
    expect(next).not.toBeNull();
    expect(next!.toISOString()).toBe("2026-10-25T02:00:00.000Z");
  });
});
