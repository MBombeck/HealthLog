/**
 * Which doses "Log past doses" offers: the open slots of a range, resolved
 * through the real dose ledger and band minter, with only the database
 * mocked. Cadence (weekdays, interval weeks, cyclic weeks), the course end,
 * pause eras, recorded doses and the slots still ahead of now are each pinned.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const TZ = "Europe/Berlin";
// Saturday 21 November 2026, 11:00 in Berlin.
const NOW = new Date("2026-11-21T10:00:00.000Z");

let medication: Record<string, unknown> | null = null;
let intakes: Array<Record<string, unknown>> = [];
let stockOnHand: number | null = null;
let stockSince = new Date("2026-09-01T00:00:00Z");

vi.mock("@/lib/db", () => ({
  prisma: {
    medication: { findFirst: vi.fn(async () => medication) },
    medicationIntakeEvent: {
      findMany: vi.fn(async () => intakes),
      findFirst: vi.fn(async () => null),
    },
    medicationInventoryItem: {
      findMany: vi.fn(async (args: { where: { state: string } }) =>
        args.where.state === "ACTIVE" && stockOnHand !== null
          ? [
              {
                id: "pack-1",
                state: "ACTIVE",
                containerType: "OTHER",
                unitsTotal: stockOnHand,
                unitsRemaining: stockOnHand,
                firstUseAt: null,
                printedExpiry: null,
                expiresAt: null,
                createdAt: stockSince,
              },
            ]
          : [],
      ),
    },
  },
}));

import {
  backfillRangeRefusal,
  BACKFILL_MAX_DAYS,
  planBackfill,
} from "../backfill-doses";

function schedule(over: Record<string, unknown> = {}) {
  return {
    id: "sched-1",
    medicationId: "med-1",
    windowStart: "08:00",
    windowEnd: "08:00",
    label: null,
    dose: null,
    unitsPerDose: null,
    daysOfWeek: null,
    timesOfDay: ["08:00"],
    reminderGraceMinutes: null,
    rrule: null,
    rollingIntervalDays: null,
    scheduleType: "SCHEDULED",
    cyclicOnWeeks: null,
    cyclicOffWeeks: null,
    doseWindows: null,
    sortOrder: 0,
    createdAt: new Date("2026-09-01T00:00:00Z"),
    ...over,
  };
}

function med(over: Record<string, unknown> = {}) {
  return {
    id: "med-1",
    userId: "user-1",
    name: "Ramipril",
    createdAt: new Date("2026-09-01T00:00:00Z"),
    startsOn: new Date("2026-09-01T00:00:00Z"),
    endsOn: null,
    endedAt: null,
    oneShot: false,
    asNeeded: false,
    trackIntake: true,
    unitsPerDose: 1,
    schedules: [schedule()],
    scheduleRevisions: [],
    courses: [],
    pauseEras: [],
    ...over,
  };
}

async function plan(from: string, to: string) {
  const out = await planBackfill({
    userId: "user-1",
    userTz: TZ,
    medicationId: "med-1",
    range: { from, to },
    now: NOW,
  });
  return out;
}

/** The local days of the open slots. */
function daysOf(slots: Date[]): string[] {
  return slots.map((at) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(at),
  );
}

beforeEach(() => {
  medication = null;
  intakes = [];
  stockOnHand = null;
  stockSince = new Date("2026-09-01T00:00:00Z");
});

describe("backfillRangeRefusal", () => {
  it("admits a range that ends today and spans the maximum", () => {
    expect(
      backfillRangeRefusal(
        { from: "2026-08-24", to: "2026-11-21" },
        "2026-11-21",
      ),
    ).toBeNull();
    expect(BACKFILL_MAX_DAYS).toBe(90);
  });

  it("refuses a reversed, a future and a too long range", () => {
    expect(
      backfillRangeRefusal(
        { from: "2026-11-20", to: "2026-11-19" },
        "2026-11-21",
      ),
    ).toBe("backfill.range.order");
    expect(
      backfillRangeRefusal(
        { from: "2026-11-20", to: "2026-11-22" },
        "2026-11-21",
      ),
    ).toBe("backfill.range.future");
    expect(
      backfillRangeRefusal(
        { from: "2026-08-23", to: "2026-11-21" },
        "2026-11-21",
      ),
    ).toBe("backfill.range.too_long");
  });
});

describe("planBackfill", () => {
  it("answers null for a medication of another user", async () => {
    expect(await plan("2026-11-15", "2026-11-21")).toBeNull();
  });

  it("offers one dose per day of a daily plan, today's morning dose included", async () => {
    medication = med();
    const result = await plan("2026-11-15", "2026-11-21");
    expect(daysOf(result!.slots)).toEqual([
      "2026-11-15",
      "2026-11-16",
      "2026-11-17",
      "2026-11-18",
      "2026-11-19",
      "2026-11-20",
      "2026-11-21",
    ]);
    // 08:00 in Berlin, winter time.
    expect(result!.slots[0]!.toISOString()).toBe("2026-11-15T07:00:00.000Z");
  });

  it("leaves out a dose of today that is still ahead", async () => {
    medication = med({
      schedules: [
        schedule({ timesOfDay: ["08:00", "20:00"], windowEnd: "20:00" }),
      ],
    });
    const result = await plan("2026-11-21", "2026-11-21");
    expect(result!.slots.map((s) => s.toISOString())).toEqual([
      "2026-11-21T07:00:00.000Z",
    ]);
  });

  it("follows the weekdays of a weekly plan", async () => {
    medication = med({
      schedules: [schedule({ rrule: "FREQ=WEEKLY;BYDAY=MO,WE,FR" })],
    });
    const result = await plan("2026-11-09", "2026-11-21");
    expect(daysOf(result!.slots)).toEqual([
      "2026-11-09",
      "2026-11-11",
      "2026-11-13",
      "2026-11-16",
      "2026-11-18",
      "2026-11-20",
    ]);
  });

  it("follows the interval of an every-other-week plan", async () => {
    medication = med({
      startsOn: new Date("2026-10-28T00:00:00Z"),
      schedules: [schedule({ rrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=WE" })],
    });
    const result = await plan("2026-10-26", "2026-11-21");
    expect(daysOf(result!.slots)).toEqual(["2026-10-28", "2026-11-11"]);
  });

  it("offers nothing in the off weeks of a cyclic plan", async () => {
    medication = med({
      startsOn: new Date("2026-11-02T00:00:00Z"),
      schedules: [
        schedule({
          scheduleType: "CYCLIC",
          cyclicOnWeeks: 1,
          cyclicOffWeeks: 1,
        }),
      ],
    });
    const result = await plan("2026-11-02", "2026-11-21");
    const days = daysOf(result!.slots);
    // On: 2-8 and 16-22 November; off: 9-15.
    expect(days.some((d) => d >= "2026-11-09" && d <= "2026-11-15")).toBe(
      false,
    );
    expect(days).toContain("2026-11-02");
    expect(days).toContain("2026-11-16");
  });

  it("stops at the end of the course", async () => {
    medication = med({ endsOn: new Date("2026-11-17T00:00:00Z") });
    const result = await plan("2026-11-15", "2026-11-21");
    expect(daysOf(result!.slots)).toEqual([
      "2026-11-15",
      "2026-11-16",
      "2026-11-17",
    ]);
  });

  it("leaves out the days of a pause, as the compliance rate does", async () => {
    medication = med({
      pauseEras: [
        {
          pausedAt: new Date("2026-11-16T12:00:00Z"),
          resumedAt: new Date("2026-11-19T12:00:00Z"),
        },
      ],
    });
    const result = await plan("2026-11-15", "2026-11-21");
    expect(daysOf(result!.slots)).toEqual([
      "2026-11-15",
      "2026-11-16",
      "2026-11-20",
      "2026-11-21",
    ]);
  });

  it("leaves out a dose already taken or skipped, and offers an auto-missed one", async () => {
    medication = med();
    const row = (day: string, over: Record<string, unknown>) => ({
      id: `row-${day}`,
      medicationId: "med-1",
      scheduledFor: new Date(`${day}T07:00:00.000Z`),
      takenAt: null,
      skipped: false,
      autoMissed: false,
      attributionSource: "AUTO",
      doseTaken: null,
      source: "WEB",
      autoRecorded: false,
      ...over,
    });
    intakes = [
      row("2026-11-20", { takenAt: new Date("2026-11-20T07:05:00.000Z") }),
      row("2026-11-19", { skipped: true }),
      row("2026-11-18", { autoMissed: true }),
    ];
    const result = await plan("2026-11-17", "2026-11-21");
    expect(daysOf(result!.slots)).toEqual([
      "2026-11-17",
      "2026-11-18",
      "2026-11-21",
    ]);
  });

  it("offers nothing for an as-needed medication", async () => {
    medication = med({ asNeeded: true });
    const result = await plan("2026-11-15", "2026-11-21");
    expect(result).toEqual({ slots: [], stockUnits: null });
  });

  it("says what the doses take from stock, capped at the stock on hand", async () => {
    medication = med({ unitsPerDose: 2 });
    stockOnHand = 100;
    expect((await plan("2026-11-15", "2026-11-21"))!.stockUnits).toBe(14);
    stockOnHand = 5;
    expect((await plan("2026-11-15", "2026-11-21"))!.stockUnits).toBe(5);
    stockOnHand = null;
    expect((await plan("2026-11-15", "2026-11-21"))!.stockUnits).toBeNull();
  });

  it("counts only the doses from the day the pack was registered", async () => {
    medication = med({ unitsPerDose: 2 });
    stockOnHand = 100;
    // Entered in the evening of the 20th: that day's dose and the next one.
    stockSince = new Date("2026-11-20T19:00:00Z");
    expect((await plan("2026-11-15", "2026-11-21"))!.stockUnits).toBe(4);
    expect((await plan("2026-11-15", "2026-11-19"))!.stockUnits).toBeNull();
  });
});
