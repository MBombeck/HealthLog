import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The overview's per-medication row carries the counts of each rate's own
 * window: `taken30` / `skipped30` / `missed30` are the 30-day rate's tally,
 * so the Insights card can print them under that rate. Before they existed
 * the card printed the 7-day counts under the 30-day bar.
 */

vi.mock("@/lib/db", () => ({
  prisma: {
    medication: { findMany: vi.fn() },
    medicationIntakeEvent: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/medication-category", () => ({
  resolveMedicationCategories: vi.fn(async () => ({
    "med-1": { category: "OTHER", categoryLabel: null },
  })),
}));

import { prisma } from "@/lib/db";
import { readMedicationCompliance } from "../medication-compliance";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-06-15T12:00:00Z");

const MEDICATION = {
  id: "med-1",
  userId: "user-1",
  name: "Amlodipine",
  dose: "5mg",
  active: true,
  asNeeded: false,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  schedules: [
    {
      id: "sch-1",
      windowStart: "07:00",
      windowEnd: "08:00",
      timesOfDay: ["07:00"],
      daysOfWeek: null,
      rrule: null,
      rollingIntervalDays: null,
      reminderGraceMinutes: null,
      scheduleType: "SCHEDULED",
      cyclicOnWeeks: null,
      cyclicOffWeeks: null,
      doseWindows: [],
    },
  ],
  scheduleRevisions: [],
  pauseEras: [],
  courses: [],
};

/** A dose on day `d` back: taken, skipped, or absent (missed). */
function dose(d: number, kind: "taken" | "skipped") {
  const scheduledFor = new Date(NOW.getTime() - d * DAY_MS);
  scheduledFor.setUTCHours(7, 0, 0, 0);
  return {
    id: `ie-${d}`,
    medicationId: "med-1",
    userId: "user-1",
    deletedAt: null,
    scheduledFor,
    takenAt:
      kind === "taken" ? new Date(scheduledFor.getTime() + 5 * 60_000) : null,
    skipped: kind === "skipped",
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("readMedicationCompliance window counts", () => {
  it("carries the 30-day rate's own counts beside it", async () => {
    // Every dose of the last week taken; older ones: two skips, the rest
    // taken on even days only, so the 30-day counts differ from the 7-day.
    const events = [];
    for (let d = 1; d <= 6; d++) events.push(dose(d, "taken"));
    for (let d = 8; d <= 28; d++) {
      if (d === 10 || d === 20) events.push(dose(d, "skipped"));
      else if (d % 2 === 0) events.push(dose(d, "taken"));
    }
    vi.mocked(prisma.medication.findMany).mockResolvedValue([
      MEDICATION,
    ] as never);
    vi.mocked(prisma.medicationIntakeEvent.findMany).mockResolvedValue(
      events as never,
    );

    const { medCompliance } = await readMedicationCompliance({
      userId: "user-1",
      since: new Date(NOW.getTime() - 90 * DAY_MS),
      timezone: "UTC",
    });

    const [row] = medCompliance;
    expect(row.skipped30).toBe(2);
    expect(row.taken30).toBeGreaterThan(row.taken7);
    expect(row.missed30).toBeGreaterThan(row.missed7);
    // One tally: the counts add up to the rate's denominator and give its
    // rate.
    expect(row.taken30 + row.missed30).toBe(row.expected30);
    expect(row.compliance30).toBe(
      Math.round((100 * row.taken30) / row.expected30),
    );
  });
});
