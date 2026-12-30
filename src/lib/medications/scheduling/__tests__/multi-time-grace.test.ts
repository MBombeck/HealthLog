/**
 * How long a dose stays on time when one schedule row names several times of
 * day. Its window runs from the first to the last of them and says when the
 * day's doses lie, not how long one of them stays on time. The rows as the
 * create and edit routes store them: `tests/integration/medication-multi-time-grace.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { toCanonicalSchedule } from "@/lib/analytics/compliance/adapters";
import { buildCurrentCycle } from "@/lib/analytics/compliance/cycle";
import { tallyComplianceFromLedger } from "@/lib/analytics/compliance/ledger";
import type {
  ComplianceMedicationContext,
  ComplianceSchedule,
} from "@/lib/analytics/compliance/types";
import { formatMedicationsForExport } from "@/lib/export";
import { effectiveGraceMinutes } from "@/lib/medications/scheduling/grace";
import { occurrencesBetween } from "@/lib/medications/scheduling/recurrence";

type Row = Record<string, unknown> & {
  windowStart: string;
  windowEnd: string;
  timesOfDay: string[];
};

const MINUTE = 60_000;
const ctx: ComplianceMedicationContext = {
  startsOn: null,
  endsOn: null,
  endedAt: null,
  oneShot: false,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  lastIntakeAt: null,
  timeZone: "Europe/Berlin",
};

/** Minutes each dose of the UTC range stays on time, in the engine. */
function engineGrace(row: Row, from: string, to: string): number[] {
  return occurrencesBetween(
    toCanonicalSchedule(row as ComplianceSchedule, "s"),
    new Date(from),
    new Date(to),
    {
      medication: {
        id: "m1",
        startsOn: null,
        endsOn: null,
        endedAt: null,
        oneShot: false,
        createdAt: ctx.createdAt,
      },
      timeZone: ctx.timeZone,
      lastIntakeAt: null,
      rollingAnchor: "courseStart",
    },
  ).map((o) => (o.graceUntil.getTime() - o.at.getTime()) / MINUTE);
}

const DAY = ["2026-06-20T00:00:00Z", "2026-06-20T21:59:00Z"] as const;

describe("several times of day in one row", () => {
  const plan = {
    windowStart: "08:00",
    windowEnd: "08:00",
    timesOfDay: ["08:00", "20:00"],
    rrule: "FREQ=DAILY",
  };

  it("reads a row an older edit already stored the same way", () => {
    const row = { ...plan, windowEnd: "20:00", reminderGraceMinutes: null };
    expect(effectiveGraceMinutes(row)).toBe(60);
    expect(engineGrace(row, ...DAY)).toEqual([60, 60]);
    // A wider window that covers both times is no grace of either.
    expect(
      effectiveGraceMinutes({
        ...row,
        windowStart: "06:00",
        windowEnd: "22:00",
      }),
    ).toBe(60);
    // 22:00 and 02:00, across midnight.
    expect(
      effectiveGraceMinutes({
        windowStart: "22:00",
        windowEnd: "02:00",
        timesOfDay: ["22:00", "02:00"],
      }),
    ).toBe(60);
  });

  it("keeps the span of a single time, also when it is named twice", () => {
    const morning = { ...plan, windowEnd: "09:30" };
    expect(
      effectiveGraceMinutes({ ...morning, timesOfDay: ["08:00", "08:00"] }),
    ).toBe(90);
    // A row from before times of day were stored on their own.
    expect(effectiveGraceMinutes({ ...morning, timesOfDay: [] })).toBe(90);
  });

  it("does not compile without the times of day", () => {
    // @ts-expect-error -- a window without its times would read as the grace
    effectiveGraceMinutes({ windowStart: "08:00", windowEnd: "20:00" });
  });

  it("keeps an hour on the days the clocks change", () => {
    const row = {
      ...plan,
      windowStart: "02:30",
      windowEnd: "20:00",
      timesOfDay: ["02:30", "20:00"],
    } as Row;
    // 29 March 2026 skips 02:30, 25 October 2026 has it twice.
    expect(
      engineGrace(row, "2026-03-28T23:00:00Z", "2026-03-29T21:59:00Z"),
    ).toEqual([60, 60]);
    expect(
      engineGrace(row, "2026-10-24T22:00:00Z", "2026-10-25T22:59:00Z"),
    ).toEqual([60, 60]);
  });

  it("closes the open dose after an hour and leaves the rate alone", () => {
    const at = (iso: string) => new Date(iso);
    const row = { ...plan, windowEnd: "20:00" };
    // Taken on time for a week; the dose of 19 June, 20:00, was not.
    const events = Array.from({ length: 8 }, (_, i) => 12 + i).flatMap((day) =>
      (day === 19 ? ["06"] : ["06", "18"]).map((hour) => ({
        scheduledFor: at(`2026-06-${day}T${hour}:00:00Z`),
        takenAt: at(`2026-06-${day}T${hour}:05:00Z`),
        skipped: false,
        autoMissed: false,
        attributionSource: "AUTO" as const,
      })),
    );
    // 07:00 the next morning, eleven hours after the missed dose.
    const now = at("2026-06-20T05:00:00Z");
    const cycle = buildCurrentCycle([row], ctx, now, 14, events);
    expect(cycle.nextDueAt).toEqual(at("2026-06-20T06:00:00Z"));
    expect(cycle.graceUntil).toEqual(at("2026-06-20T07:00:00Z"));

    // The rate comes from the dose bands, whatever the grace says.
    const tally = (schedule: ComplianceSchedule) =>
      tallyComplianceFromLedger(
        events,
        [schedule],
        ctx,
        at("2026-06-13T05:00:00Z"),
        now,
        now,
      );
    expect(tally(row)).toMatchObject({ taken: 13, missed: 1, rate: 93 });
    expect(tally(row)).toEqual(tally({ ...row, reminderGraceMinutes: 720 }));
  });
});

describe("the medication export", () => {
  it("names several times one by one and keeps the range of a single one", () => {
    const base = {
      name: "Example",
      dose: "5 mg",
      active: true,
      trackIntake: true,
      note: null,
      leafletUrl: null,
      minimumStockDoses: null,
    };
    const slot = { label: null, dose: null, windowStart: "08:00" };
    const [two, one] = formatMedicationsForExport([
      {
        ...base,
        schedules: [
          { ...slot, windowEnd: "20:00", timesOfDay: ["08:00", "20:00"] },
        ],
      },
      {
        ...base,
        schedules: [{ ...slot, windowEnd: "09:00", timesOfDay: ["08:00"] }],
      },
    ]);
    expect(two.schedules).toBe("08:00, 20:00");
    expect(one.schedules).toBe("08:00-09:00");
  });
});
