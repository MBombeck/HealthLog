/**
 * A plan edit reads each recorded take once. Every slot of every changed dose
 * asks which takes the clock gives it, and each answer mints the bands around
 * the take: asked anew per slot, an edit ran past the limit of its transaction.
 */
import { expect, it, vi } from "vitest";

const { attributed } = vi.hoisted(() => ({ attributed: [] as number[] }));

vi.mock(
  "@/lib/medications/scheduling/attribute-intake",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/lib/medications/scheduling/attribute-intake")
      >();
    return {
      ...actual,
      attributeTakenToSlot: (
        input: Parameters<typeof actual.attributeTakenToSlot>[0],
      ) => {
        attributed.push(+input.takenAt);
        return actual.attributeTakenToSlot(input);
      },
    };
  },
);

import { plannedDosesOf } from "@/lib/medications/scheduling/planned-doses";
import { buildCanonicalSchedule } from "@/lib/medications/scheduling/worker-helpers";
import { shiftedDoses } from "../moved-doses";

const now = new Date("2027-01-02T12:00:00Z");
const createdAt = new Date("2026-06-01T00:00:00Z");
const CLOCKS = ["06:00", "10:00", "14:00", "18:00"];

const planOf = (daysOfWeek: string | null) =>
  CLOCKS.map((clock) => ({
    id: `plan-${clock}`,
    timesOfDay: [clock],
    windowStart: clock,
    windowEnd: clock,
    daysOfWeek,
    rrule: null,
    rollingIntervalDays: null,
    reminderGraceMinutes: null,
    scheduleType: "SCHEDULED" as const,
    cyclicOnWeeks: null,
    cyclicOffWeeks: null,
    doseWindows: null,
  }));

/** Ten minutes late, each on its own minute, as a list from a file has them. */
const rows = Array.from({ length: 6 }, (_, day) =>
  CLOCKS.map((clock) => {
    const at = new Date(
      +new Date(`2026-12-27T${clock}:00Z`) + day * 86_400_000 + 600_000,
    );
    return {
      id: `${day}-${clock}`,
      scheduledFor: at,
      takenAt: at,
      skipped: false,
      autoMissed: false,
      attributionSource: "AUTO",
    };
  }),
).flat();

it.each([
  ["once a week", "1"],
  ["on weekdays", "1,2,3,4,5"],
])("reads each take once when daily doses go over to %s", async (_, days) => {
  attributed.length = 0;
  const schedules = planOf(null);
  const before = schedules.map(buildCanonicalSchedule);
  const after = planOf(days).map(buildCanonicalSchedule);
  const [doses] = plannedDosesOf([
    { from: new Date(0), schedules: before },
    { from: now, schedules: after },
  ]);
  const tx = {
    medicationIntakeEvent: { findMany: async () => rows },
  } as unknown as Parameters<typeof shiftedDoses>[0];
  await shiftedDoses(tx, {
    userId: "user",
    medicationId: "medication",
    userTz: "UTC",
    now,
    loaded: {
      medication: {
        id: "medication",
        startsOn: null,
        endsOn: null,
        endedAt: null,
        oneShot: false,
        createdAt,
        schedules,
        scheduleRevisions: [],
      },
      lastIntakeAt: null,
    } as unknown as Parameters<typeof shiftedDoses>[1]["loaded"],
    before,
    after,
    doses: doses!.filter((dose) => dose.next),
  });
  expect(attributed.length).toBeGreaterThan(CLOCKS.length);
  expect(attributed).toHaveLength(new Set(attributed).size);
});
