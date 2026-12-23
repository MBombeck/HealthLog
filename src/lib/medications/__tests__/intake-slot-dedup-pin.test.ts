/**
 * A take the person released from its slot names no twin.
 *
 * "Zuordnung lösen" keeps USER_PIN on the row with
 * `scheduledFor === takenAt`, and the projector mints an open row on the
 * freed slot. Removing that open row would silently revert the decision, so
 * the exclusion reads the persisted provenance, not the row shape: every
 * AUTO standalone take has the same shape and does answer its slot.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    medication: { findMany: vi.fn() },
    medicationIntakeEvent: {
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

// A daily 07:00 / 19:00 SCHEDULED med — same shape as the isolation test.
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

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    timezone: TZ,
  } as never);
  vi.mocked(prisma.medication.findMany).mockResolvedValue([MED] as never);
  vi.mocked(prisma.medicationIntakeEvent.updateMany).mockResolvedValue({
    count: 1,
  } as never);
});

describe("dedupeUserIntakeSlots — pin-awareness", () => {
  it("re-pin scenario: a released USER_PIN row stays standalone next to the re-minted pending", async () => {
    // 07:00 CEST = 05:00Z. The user released a binding: the take keeps
    // USER_PIN with `scheduledFor === takenAt` 40 s past the anchor. The
    // projector then re-minted a pending row on the freed 05:00Z slot.
    vi.mocked(prisma.medicationIntakeEvent.findMany).mockResolvedValue([
      {
        id: "r-07-pending",
        medicationId: "med-1",
        scheduledFor: new Date("2026-06-15T05:00:00.000Z"),
        takenAt: null,
        skipped: false,
        syncVersion: 0,
        createdAt: new Date("2026-06-15T06:00:00Z"),
        attributionSource: "AUTO",
      },
      {
        id: "r-07-released",
        medicationId: "med-1",
        scheduledFor: new Date("2026-06-15T05:00:40.000Z"),
        takenAt: new Date("2026-06-15T05:00:40.000Z"),
        skipped: false,
        syncVersion: 3,
        createdAt: new Date("2026-06-15T05:40:00Z"),
        attributionSource: "USER_PIN",
      },
    ] as never);

    const summary = await dedupeUserIntakeSlots("u1");

    // The released row answers for no slot, so the pending survives to
    // auto-miss or be taken normally.
    expect(summary.rowsSoftDeleted).toBe(0);
    expect(prisma.medicationIntakeEvent.updateMany).not.toHaveBeenCalled();
    expect(prisma.medicationIntakeEvent.update).not.toHaveBeenCalled();
  });
});
