/**
 * The cycle part of a doctor report describes the report's period.
 *
 * It read every cycle on record: a report for January to March named a last
 * period from December after it, a 30-day share link gave out up to twelve
 * cycles, and the phase on the report's last day was computed against a cycle
 * that had not begun.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

interface CycleRow {
  startDate: string;
  endDate: string | null;
  periodEndDate: string | null;
  lengthDays: number | null;
  ovulationDate: string | null;
}

const { state } = vi.hoisted(() => ({
  state: { cycles: [] as unknown[] },
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    menstrualCycle: {
      findMany: async (args: { where: { startDate?: { lte: string } } }) =>
        (state.cycles as CycleRow[]).filter(
          (c) => c.startDate <= (args.where.startDate?.lte ?? "9999-12-31"),
        ),
    },
  },
}));
vi.mock("@/lib/cycle/pregnancy-store", () => ({
  loadPregnancyFields: async () => null,
}));

import { buildCycleReportSummary } from "@/lib/cycle/export-data";

const cycle = (startDate: string, over: Partial<CycleRow> = {}): CycleRow => ({
  startDate,
  endDate: null,
  periodEndDate: null,
  lengthDays: null,
  ovulationDate: null,
  ...over,
});

const report = (from: string, to: string) =>
  buildCycleReportSummary(
    "u1",
    new Date(`${from}T00:00:00.000Z`),
    new Date(`${to}T23:59:59.999Z`),
    "UTC",
  );

beforeEach(() => {
  state.cycles = [
    cycle("2025-11-01", { lengthDays: 40, periodEndDate: "2025-11-09" }),
    cycle("2025-12-11", { lengthDays: 28, periodEndDate: "2025-12-15" }),
    cycle("2026-01-08", { lengthDays: 28, periodEndDate: "2026-01-12" }),
    cycle("2026-02-05", { lengthDays: 28, periodEndDate: "2026-02-09" }),
    // Closed only after the report's last day.
    cycle("2026-03-05", {
      lengthDays: 60,
      endDate: "2026-05-03",
      periodEndDate: "2026-03-09",
    }),
    cycle("2026-05-04", { periodEndDate: "2026-05-13" }),
  ];
});

describe("the cycle summary of a report", () => {
  it("counts the cycles that overlap the period and no others", async () => {
    const summary = await report("2026-01-01", "2026-03-31");
    expect(summary?.recentCycles.map((c) => c.startDate)).toEqual([
      "2026-03-05",
      "2026-02-05",
      "2026-01-08",
      // Began before the period and was still running in it.
      "2025-12-11",
    ]);
    expect(summary?.observedCycleCount).toBe(4);
    expect(summary?.lastPeriodStart).toBe("2026-03-05");
    // Neither the 40 days before nor the 60 known only afterwards.
    expect(summary?.averageCycleLengthDays).toBe(28);
    expect(summary?.averagePeriodLengthDays).toBe(5);
  });

  it("gives an open cycle no length, whatever is stored for it by now", async () => {
    const summary = await report("2026-03-01", "2026-03-31");
    expect(summary?.recentCycles[0]).toEqual({
      startDate: "2026-03-05",
      lengthDays: null,
      periodLengthDays: 5,
    });
  });

  it("reads the phase against the cycle that holds the last day", async () => {
    // A later cycle on record used to turn this into no phase at all.
    const summary = await report("2026-01-01", "2026-02-07");
    expect(summary?.currentPhase).toBe("MENSTRUAL");
  });

  it("estimates the open cycle from the ones before the period too", async () => {
    // Steady 35 days; on day 32 a report of 30 days holds no closed cycle,
    // and 28 days put the day past the end of this one, into no phase.
    state.cycles = [
      cycle("2026-01-01", { periodEndDate: "2026-01-05" }),
      cycle("2026-02-05", { periodEndDate: "2026-02-09" }),
      cycle("2026-03-12", { periodEndDate: "2026-03-16" }),
    ];
    const summary = await report("2026-03-14", "2026-04-12");
    expect(summary?.currentPhase).toBe("LUTEAL");
    // The estimate is not printed: the period itself holds no length.
    expect(summary?.averageCycleLengthDays).toBeNull();
  });

  it("is absent when no cycle falls into the period", async () => {
    state.cycles = [cycle("2024-03-01", { periodEndDate: "2024-03-05" })];
    expect(await report("2026-01-01", "2026-03-31")).toBeNull();
  });
});
