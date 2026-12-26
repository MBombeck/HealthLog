/**
 * A plan with several times of day in one schedule row, walked through the
 * real create and edit routes.
 *
 * An app that groups 08:00 and 20:00 into one row creates it with
 * `windowStart === windowEnd`. The first edit pulls that window to the first
 * and the last time, whatever it changed. The span then says when the day's
 * doses lie, not how long one of them stays on time.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type Row = Record<string, unknown> & {
  windowStart: string;
  windowEnd: string;
  timesOfDay: string[];
};

const store = vi.hoisted(() => ({ rows: [] as unknown[] }));

vi.mock("@/lib/db", () => {
  const medication = () => ({
    id: "m1",
    userId: "user-1",
    name: "Example",
    unitsPerDose: 1,
    trackIntake: true,
    asNeeded: false,
    oneShot: false,
    active: true,
    startsOn: null,
    endsOn: null,
    endedAt: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    schedules: store.rows,
  });
  const write = async ({
    data,
  }: {
    data: { schedules?: { create?: Record<string, unknown>[] } };
  }) => {
    if (data.schedules?.create) {
      store.rows = data.schedules.create.map((row, i) => ({
        id: `s${i}`,
        reminderGraceMinutes: null,
        rrule: null,
        rollingIntervalDays: null,
        doseWindows: null,
        ...row,
      }));
    }
    return medication();
  };
  const prisma = {
    medication: {
      findUnique: async () => medication(),
      findFirst: async () => null,
      count: async () => 0,
      create: write,
      update: write,
    },
    medicationSchedule: {
      deleteMany: async () => ({ count: 1 }),
      findFirst: async () => store.rows[0] ?? null,
      findMany: async () => store.rows,
      update: async () => ({}),
    },
    medicationScheduleRevision: {
      findFirst: async () => null,
      create: async () => ({}),
    },
    medicationIntakeEvent: {
      findMany: async () => [],
      updateMany: async () => ({ count: 0 }),
    },
    medicationPauseEra: {
      create: async () => ({}),
      updateMany: async () => ({ count: 0 }),
    },
    medicationIngredient: {
      findFirst: async () => null,
      findMany: async () => [],
    },
    apiToken: { updateMany: async () => ({ count: 0 }) },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(prisma),
  };
  return { prisma };
});

vi.mock("@/lib/medications/read-medication", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/medications/read-medication")
  >()),
  medicationDetail: async ({ medication }: { medication: unknown }) =>
    medication,
}));
vi.mock("@/lib/medications/courses", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/medications/courses")>()),
  resolveCourseFields: async () => new Map(),
  checkCurrentWindow: async () => null,
  setCurrentWindow: async () => undefined,
}));
vi.mock("@/lib/medication-category", () => ({
  deleteMedicationCategory: async () => undefined,
  getMedicationCategories: async () => ({}),
  resolveMedicationCategories: async () => ({}),
  isAssignableCategory: async () => true,
  setMedicationCategory: async () => "OTHER",
}));
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => ({
    session: { id: "sess-1", expiresAt: new Date(Date.now() + 3_600_000) },
    user: {
      id: "user-1",
      username: "tester",
      role: "USER",
      timezone: "Europe/Berlin",
    },
  }),
}));
vi.mock("@/lib/auth/audit", () => ({ auditLog: async () => undefined }));
vi.mock("@/lib/cache/invalidate", () => ({
  invalidateUserMedications: () => undefined,
}));
vi.mock("@/lib/logging/transports", () => ({ emitIfSampled: () => undefined }));
vi.mock("next/headers", () => ({
  headers: async () => ({ get: () => null }),
  cookies: async () => ({
    get: () => undefined,
    set: () => {},
    delete: () => {},
  }),
}));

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

import { POST } from "../route";
import { PUT } from "../[id]/route";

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

function request(method: string, body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/medications/m1", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const stored = (): Row => store.rows[0] as Row;

async function create(schedule: Record<string, unknown>): Promise<Row> {
  const res = await POST(
    request("POST", { name: "Example", dose: "5 mg", schedules: [schedule] }),
  );
  expect(res.status).toBe(201);
  return stored();
}

async function edit(schedule: Record<string, unknown>): Promise<Row> {
  const res = await PUT(request("PUT", { schedules: [schedule] }), {
    params: Promise.resolve({ id: "m1" }),
  });
  expect(res.status).toBe(200);
  return stored();
}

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

beforeEach(() => {
  store.rows = [];
});

describe("several times of day in one row", () => {
  const plan = {
    windowStart: "08:00",
    windowEnd: "08:00",
    timesOfDay: ["08:00", "20:00"],
    rrule: "FREQ=DAILY",
  };

  it("keeps an hour per dose after an edit that leaves the times alone", async () => {
    const created = await create(plan);
    expect(effectiveGraceMinutes(created)).toBe(60);
    expect(engineGrace(created, ...DAY)).toEqual([60, 60]);

    const edited = await edit({ ...plan, dose: "10 mg" });
    expect([edited.windowStart, edited.windowEnd]).toEqual(["08:00", "20:00"]);
    expect(edited.timesOfDay).toEqual(["08:00", "20:00"]);
    expect(effectiveGraceMinutes(edited)).toBe(60);
    expect(engineGrace(edited, ...DAY)).toEqual([60, 60]);
  });

  it("reads a row an older edit already stored the same way", () => {
    const row = { ...plan, windowEnd: "20:00", reminderGraceMinutes: null };
    expect(effectiveGraceMinutes(row)).toBe(60);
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

  it("lets a set value win, through the edit as well", async () => {
    await create(plan);
    const edited = await edit({ ...plan, reminderGraceMinutes: 180 });
    expect(edited.windowEnd).toBe("20:00");
    expect(effectiveGraceMinutes(edited)).toBe(180);
    expect(engineGrace(edited, ...DAY)).toEqual([180, 180]);
  });

  it("keeps the span of a single time, across midnight and when named twice", async () => {
    await create(plan);
    const morning = { ...plan, windowEnd: "09:30", timesOfDay: ["08:00"] };
    expect(effectiveGraceMinutes(await edit(morning))).toBe(90);
    const late = {
      ...plan,
      windowStart: "23:00",
      windowEnd: "01:00",
      timesOfDay: ["23:00"],
    };
    expect(effectiveGraceMinutes(await edit(late))).toBe(120);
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

  it("leaves a window set for one dose where it is", async () => {
    await create(plan);
    const doseWindows = [{ timeOfDay: "08:00", start: "07:00", end: "10:00" }];
    const edited = await edit({ ...plan, doseWindows });
    expect(edited.doseWindows).toEqual(doseWindows);
    expect(effectiveGraceMinutes(edited)).toBe(60);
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
