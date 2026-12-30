/**
 * The one next dose behind the list, the detail page, the dashboard and the
 * MCP schedule tool, over the real ledger, band minter and resolver. Only
 * the database is a stand-in: the intake rows a test names.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
  scheduledFor: Date;
  takenAt: Date | null;
  skipped?: boolean;
  autoMissed?: boolean;
}

const db = vi.hoisted(() => ({ rows: [] as unknown[] }));

vi.mock("@/lib/db", () => ({
  prisma: {
    medicationIntakeEvent: {
      findMany: vi.fn(async () => db.rows),
      findFirst: vi.fn(async () => null),
    },
    $queryRaw: vi.fn(async () => []),
  },
}));

import type { DoseLedgerMedication } from "../ledger";
import { loadNextDoses } from "../next-dose";

const TZ = "Europe/Berlin";
const at = (iso: string) => new Date(iso);

function schedule(over: Record<string, unknown> = {}) {
  return {
    id: "sched-1",
    medicationId: "med-1",
    windowStart: "09:00",
    windowEnd: "21:00",
    daysOfWeek: null,
    timesOfDay: ["09:00", "21:00"],
    reminderGraceMinutes: null,
    rrule: null,
    rollingIntervalDays: null,
    scheduleType: "SCHEDULED",
    cyclicOnWeeks: null,
    cyclicOffWeeks: null,
    doseWindows: null,
    ...over,
  };
}

function medication(over: Record<string, unknown> = {}): DoseLedgerMedication {
  return {
    id: "med-1",
    startsOn: null,
    endsOn: null,
    endedAt: null,
    oneShot: false,
    asNeeded: false,
    trackIntake: true,
    autoMarkTaken: false,
    createdAt: at("2026-01-01T00:00:00Z"),
    schedules: [schedule()],
    scheduleRevisions: [],
    courses: [],
    pauseEras: [],
    ...over,
  } as unknown as DoseLedgerMedication;
}

async function next(
  med: DoseLedgerMedication,
  now: string,
  rows: Row[] = [],
): Promise<{ at: string; state: string; scheduleId: string | null } | null> {
  db.rows = rows.map((r, i) => ({
    id: `intake-${i}`,
    medicationId: med.id,
    skipped: false,
    autoMissed: false,
    attributionSource: "AUTO",
    doseTaken: null,
    source: "WEB",
    autoRecorded: false,
    updatedAt: r.scheduledFor,
    ...r,
  }));
  const doses = await loadNextDoses({
    userId: "u1",
    userTz: TZ,
    now: at(now),
    medications: [med],
  });
  const dose = doses.get(med.id);
  if (!dose) return null;
  return {
    at: dose.slotInstant.toISOString(),
    state: dose.state,
    scheduleId: dose.scheduleId,
  };
}

beforeEach(() => {
  db.rows = [];
});

describe("a daily plan", () => {
  // 09:00 and 21:00 Berlin (CEST) are 07:00Z and 19:00Z.
  const morning: Row = {
    scheduledFor: at("2026-06-10T07:00:00Z"),
    takenAt: at("2026-06-10T07:05:00Z"),
  };

  it("keeps an open dose, first due and then overdue", async () => {
    expect(
      await next(medication(), "2026-06-10T19:30:00Z", [morning]),
    ).toMatchObject({ at: "2026-06-10T19:00:00.000Z", state: "due" });
    expect(
      await next(medication(), "2026-06-10T20:30:00Z", [morning]),
    ).toMatchObject({ at: "2026-06-10T19:00:00.000Z", state: "overdue" });
  });

  it("goes on to the next dose once the window has closed or the dose is answered", async () => {
    const tomorrow = { at: "2026-06-11T07:00:00.000Z", state: "pending" };
    expect(
      await next(medication(), "2026-06-11T00:30:00Z", [morning]),
    ).toMatchObject(tomorrow);
    for (const answer of [
      { takenAt: at("2026-06-10T19:10:00Z") },
      { takenAt: null, skipped: true },
      { takenAt: null, autoMissed: true },
    ]) {
      expect(
        await next(medication(), "2026-06-10T19:30:00Z", [
          morning,
          { scheduledFor: at("2026-06-10T19:00:00Z"), ...answer },
        ]),
      ).toMatchObject(tomorrow);
    }
  });

  it("does not offer a dose whose take was stored at its own time", async () => {
    // 09:20 Berlin, recorded without a slot: the band holds it.
    const take = at("2026-06-10T07:20:00Z");
    expect(
      await next(medication(), "2026-06-10T08:30:00Z", [
        { scheduledFor: take, takenAt: take },
      ]),
    ).toMatchObject({ at: "2026-06-10T19:00:00.000Z", state: "pending" });
  });

  it("leaves tonight's dose open after an extra one in the afternoon", async () => {
    const extra = at("2026-06-10T12:30:00Z");
    expect(
      await next(medication(), "2026-06-10T20:30:00Z", [
        morning,
        { scheduledFor: extra, takenAt: extra },
      ]),
    ).toMatchObject({ at: "2026-06-10T19:00:00.000Z", state: "overdue" });
  });

  it("asks for nothing from a plan that was not live yet", async () => {
    const revised = medication({
      schedules: [schedule({ timesOfDay: ["12:00"] })],
      scheduleRevisions: [
        {
          id: "rev-1",
          validFrom: at("2026-01-01T00:00:00Z"),
          validUntil: at("2026-06-10T08:30:00Z"),
          payload: [],
        },
      ],
    });
    expect(await next(revised, "2026-06-10T08:45:00Z")).toMatchObject({
      at: "2026-06-10T10:00:00.000Z",
      state: "pending",
    });
  });
});

describe("two plans of one medication", () => {
  it("names the earliest open dose, not the latest", async () => {
    const med = medication({
      schedules: [
        schedule({ id: "a", timesOfDay: ["08:00"] }),
        schedule({ id: "b", timesOfDay: ["10:00"] }),
      ],
    });
    expect(await next(med, "2026-06-10T08:30:00Z")).toEqual({
      at: "2026-06-10T06:00:00.000Z",
      state: "overdue",
      scheduleId: "a",
    });
  });
});

describe("a rolling weekly injection", () => {
  const med = (over = {}) =>
    medication({
      startsOn: at("2026-06-02T00:00:00Z"),
      schedules: [schedule({ timesOfDay: ["09:00"], rollingIntervalDays: 7 })],
      ...over,
    });
  const shot: Row = {
    scheduledFor: at("2026-07-21T07:00:00Z"),
    takenAt: at("2026-07-21T07:00:00Z"),
  };

  it("stays open past its day and closes at its cutoff", async () => {
    const slot = "2026-07-28T07:00:00.000Z";
    expect(await next(med(), "2026-07-28T08:00:00Z", [shot])).toMatchObject({
      at: slot,
      state: "due",
    });
    expect(await next(med(), "2026-07-30T08:00:00Z", [shot])).toMatchObject({
      at: slot,
      state: "overdue",
    });
  });

  it("counts from the shot actually taken, late as it was", async () => {
    expect(
      await next(med(), "2026-08-02T08:00:00Z", [
        shot,
        {
          scheduledFor: at("2026-07-28T07:00:00Z"),
          takenAt: at("2026-08-01T07:00:00Z"),
        },
      ]),
    ).toMatchObject({ at: "2026-08-08T07:00:00.000Z", state: "pending" });
  });

  it("goes on a cycle after a skip", async () => {
    const result = await next(med(), "2026-07-28T08:00:00Z", [
      shot,
      {
        scheduledFor: at("2026-07-28T07:00:00Z"),
        takenAt: null,
        skipped: true,
      },
    ]);
    expect(result).toMatchObject({
      at: "2026-08-04T07:00:00.000Z",
      state: "pending",
    });
  });
});

describe("a dose further away than two days", () => {
  it("is still named", async () => {
    const med = medication({
      schedules: [schedule({ timesOfDay: ["09:00"], daysOfWeek: "1" })],
    });
    // Wednesday, this Monday's dose taken; the next Monday is 15 June.
    const monday = at("2026-06-08T07:00:00Z");
    expect(
      await next(med, "2026-06-10T08:00:00Z", [
        { scheduledFor: monday, takenAt: monday },
      ]),
    ).toMatchObject({
      at: "2026-06-15T07:00:00.000Z",
      state: "pending",
      scheduleId: "sched-1",
    });
  });
});

describe("a medication that asks for nothing", () => {
  it.each([
    ["taken as needed", { asNeeded: true, schedules: [] }],
    [
      "with only an as-needed plan",
      { schedules: [schedule({ scheduleType: "PRN" })] },
    ],
    ["with intake tracking off", { trackIntake: false }],
    ["whose course is over", { endsOn: at("2026-06-01T00:00:00Z") }],
  ])("%s has no next dose", async (_label, over) => {
    expect(await next(medication(over), "2026-06-10T08:00:00Z")).toBeNull();
  });
});
