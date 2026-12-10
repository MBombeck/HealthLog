import { describe, expect, it } from "vitest";
import type { SleepStage } from "@/generated/prisma/client";
import {
  reconstructSleepNights,
  summarizeSleepNights,
  type SleepStageRow,
} from "@/lib/analytics/sleep-night";
import { buildSleepSparkline } from "@/lib/dashboard/summary/cards";
import {
  formatMeasurementsForExport,
  type ExportMeasurement,
} from "@/lib/export";
import { buildSleepTimelineBlock } from "@/lib/ai/coach/snapshot-blocks/sleep-block";
import { reconstructNights } from "@/lib/insights/derived/sleep-score";
import { computeSleepRhythmFromNights } from "@/lib/insights/derived/sleep-rhythm";

/**
 * Every surface that shows "the night" shows the main night alone; a nap the
 * same wake day is never added to it silently. The day's total, night plus
 * naps, is read only where the day is meant and named: the sleep debt, and
 * the Coach's snapshot beside the night under its own name. One fixture, one
 * assertion per kind of surface.
 */
const TZ = "UTC";
const row = (
  iso: string,
  stage: SleepStage,
  minutes: number,
): SleepStageRow => ({
  measuredAt: new Date(iso),
  sleepStage: stage,
  value: minutes,
  ingestTokenId: null,
  source: "APPLE_HEALTH",
  deviceType: "watch",
  externalId: null,
});

/** A 420-minute night ending 07:00 and a 60-minute nap ending 15:00. */
const ROWS: SleepStageRow[] = [
  row("2026-06-04T02:00:00.000Z", "CORE", 180),
  row("2026-06-04T03:30:00.000Z", "DEEP", 90),
  row("2026-06-04T05:00:00.000Z", "REM", 90),
  row("2026-06-04T06:00:00.000Z", "CORE", 60),
  row("2026-06-04T15:00:00.000Z", "CORE", 60),
];
const NIGHT = 420;
const DAY = 480;

describe("night or day: which sleep figure each surface reads", () => {
  it("the night reconstruction: the night is the main session, the day carries the nap", () => {
    const [n] = reconstructSleepNights(ROWS, TZ);
    expect(n.asleepMinutes).toBe(NIGHT);
    expect(n.stages.CORE).toBe(240);
    expect(n.dayAsleepMinutes).toBe(DAY);
  });

  it("the dashboard tile and its sparkline show the night", () => {
    expect(summarizeSleepNights(ROWS, TZ).latestNight!.asleepMinutes).toBe(
      NIGHT,
    );
    expect(buildSleepSparkline(ROWS, TZ, null)).toEqual([NIGHT / 60]);
  });

  it("the export and the list rows show the night, with the nap in the note", () => {
    const [rec] = formatMeasurementsForExport(
      ROWS.map((r): ExportMeasurement => ({
        type: "SLEEP_DURATION",
        value: r.value,
        unit: "minutes",
        measuredAt: r.measuredAt,
        source: "APPLE_HEALTH",
        notes: null,
        ingestTokenId: null,
        sleepStage: r.sleepStage,
        deviceType: "watch",
      })),
      TZ,
    );
    expect(rec.value).toBe(NIGHT);
    expect(rec.notes).toContain("naps=1(60m)");
  });

  it("the sleep score reads the night, the sleep debt the day", () => {
    const [n] = reconstructNights(ROWS, TZ);
    expect(n.asleepMinutes).toBe(NIGHT);
    expect(n.dayAsleepMinutes).toBe(DAY);
    // Four such days against a need of 480 minutes: the day meets it, the
    // night alone would leave an hour short each day.
    const days = ["2026-06-01", "2026-06-02", "2026-06-03", "2026-06-04"].map(
      (night) => ({ ...n, night }),
    );
    const rhythm = computeSleepRhythmFromNights(days, DAY);
    expect(rhythm.sleepDebt.state).toBe("ready");
    expect(rhythm.sleepDebt.debtMinutes).toBe(0);
    expect(rhythm.averagePerNight.averageMinutes).toBe(NIGHT);
  });

  it("the Coach snapshot names the night and the day total apart", () => {
    const snapshot: Record<string, unknown> = {};
    buildSleepTimelineBlock({
      sleepRows: ROWS,
      sourcePriorityJson: null,
      userTz: TZ,
      weekStart: 1,
      recentCutoff: new Date("2026-05-01T00:00:00.000Z"),
      snapshot,
      metrics: new Set(),
      counts: {},
      registerBlock: () => {},
      groundingValues: new Map(),
    });
    const recent = (
      snapshot.sleep as { timeline: { recent: Record<string, unknown>[] } }
    ).timeline.recent;
    expect(recent[0].minutes).toBe(NIGHT);
    expect(recent[0].dayTotalWithNapsMinutes).toBe(DAY);
  });
});
