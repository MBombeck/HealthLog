/**
 * The dedup reads every medication of an account in one query and leaves
 * each medication's open rows to that medication's own rows.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    medication: { findMany: vi.fn() },
    medicationIntakeEvent: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock("@/lib/jobs/boss-instance", () => ({ getGlobalBoss: vi.fn() }));
vi.mock("@/lib/logging/context", () => ({ annotate: vi.fn() }));

import { dedupeUserIntakeSlots } from "../intake-slot-dedup";
import { prisma } from "@/lib/db";

const TZ = "Europe/Berlin";

// A daily 07:00 / 19:00 SCHEDULED med.
const SCHEDULE = {
  id: "s1",
  windowStart: "07:00",
  windowEnd: "07:00",
  daysOfWeek: null,
  timesOfDay: ["07:00", "19:00"],
  reminderGraceMinutes: null,
  rrule: null,
  rollingIntervalDays: null,
  scheduleType: "SCHEDULED",
  cyclicOnWeeks: null,
  cyclicOffWeeks: null,
};

const MED = {
  id: "med-1",
  userId: "u1",
  startsOn: null,
  endsOn: null,
  oneShot: false,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  schedules: [SCHEDULE],
};

// Two rows per slot (07:00 and 19:00) on 2026-06-15 CEST. 07:00 CEST =
// 05:00Z, 19:00 CEST = 17:00Z. Each slot has an open REMINDER row and a taken
// WEB row a minute apart.
function seedRows() {
  return [
    {
      id: "r-07-rem",
      medicationId: "med-1",
      scheduledFor: new Date("2026-06-15T05:00:00.000Z"),
      takenAt: null,
      skipped: false,
      syncVersion: 0,
      createdAt: new Date("2026-06-15T00:00:00Z"),
      attributionSource: "AUTO",
    },
    {
      id: "r-07-web",
      medicationId: "med-1",
      scheduledFor: new Date("2026-06-15T05:01:00.000Z"),
      takenAt: new Date("2026-06-15T05:03:00.000Z"),
      skipped: false,
      syncVersion: 1,
      createdAt: new Date("2026-06-15T05:01:00Z"),
      attributionSource: "AUTO",
    },
    {
      id: "r-19-rem",
      medicationId: "med-1",
      scheduledFor: new Date("2026-06-15T17:00:00.000Z"),
      takenAt: null,
      skipped: false,
      syncVersion: 0,
      createdAt: new Date("2026-06-15T00:00:00Z"),
      attributionSource: "AUTO",
    },
    {
      id: "r-19-web",
      medicationId: "med-1",
      scheduledFor: new Date("2026-06-15T17:01:00.000Z"),
      takenAt: new Date("2026-06-15T17:03:00.000Z"),
      skipped: false,
      syncVersion: 1,
      createdAt: new Date("2026-06-15T17:01:00Z"),
      attributionSource: "AUTO",
    },
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    timezone: TZ,
  } as never);
  vi.mocked(prisma.medication.findMany).mockResolvedValue([MED] as never);
  vi.mocked(prisma.medicationIntakeEvent.findMany).mockResolvedValue(
    seedRows() as never,
  );
  vi.mocked(prisma.medicationIntakeEvent.updateMany).mockResolvedValue({
    count: 1,
  } as never);
});

describe("dedupeUserIntakeSlots — batched read path", () => {
  it("reads every medication's rows in a single findMany and never per-med findFirst", async () => {
    const MED_2 = { ...MED, id: "med-2" };
    vi.mocked(prisma.medication.findMany).mockResolvedValue([
      MED,
      MED_2,
    ] as never);

    // Rows for BOTH medications come back in one ordered result set; the
    // grouping keys them apart by `medicationId`. med-2 carries a single
    // row (no duplicate slot) so it is a no-op — proving the grouping
    // routes each med's slice correctly.
    const med2Row = {
      id: "r-m2",
      medicationId: "med-2",
      scheduledFor: new Date("2026-06-15T05:00:00.000Z"),
      takenAt: new Date("2026-06-15T05:02:00.000Z"),
      skipped: false,
      syncVersion: 0,
      createdAt: new Date("2026-06-15T00:00:00Z"),
      attributionSource: "AUTO",
    };
    vi.mocked(prisma.medicationIntakeEvent.findMany).mockResolvedValue([
      ...seedRows(),
      med2Row,
    ] as never);

    const summary = await dedupeUserIntakeSlots("u1");

    // ONE findMany for the whole medication set; the per-med findFirst is
    // gone entirely.
    expect(prisma.medicationIntakeEvent.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.medicationIntakeEvent.findFirst).not.toHaveBeenCalled();
    // The single read is keyed by the medication-id set, not per med.
    const whereArg = vi.mocked(prisma.medicationIntakeEvent.findMany).mock
      .calls[0][0] as {
      where: { medicationId: { in: string[] } };
    };
    expect(whereArg.where.medicationId.in.sort()).toEqual(["med-1", "med-2"]);

    // med-1's two open rows go; med-2's lone row is left alone.
    expect(summary.rowsSoftDeleted).toBe(2);
    expect(
      vi
        .mocked(prisma.medicationIntakeEvent.updateMany)
        .mock.calls.map(([arg]) => (arg as { where: { id: string } }).where.id),
    ).toEqual(["r-07-rem", "r-19-rem"]);
  });
});
