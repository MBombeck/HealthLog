import { describe, expect, it } from "vitest";
import type { MeasurementSource, SleepStage } from "@/generated/prisma/client";
import {
  reconstructSleepNights,
  reconstructSleepSessions,
  summarizeSleepNights,
  type SleepStageRow,
} from "@/lib/analytics/sleep-night";
import { reconstructNights } from "@/lib/insights/derived/sleep-score";

/**
 * One night, three writers, and a sleep ladder that puts the writer without
 * a recorded stage order first (#1940). Garmin knows the night as stage
 * totals stamped on the wake instant; Health Connect recorded coarse asleep
 * and awake blocks in order; a bridge (EXTERNAL) recorded the stages in
 * order but a much shorter night. The ladder decides the night's figures
 * for every reader, the sleep score included. The bridge's order may still
 * draw the night, but it must not take the totals with it.
 */
const WAKE = "2026-12-08T06:30:00.000Z";
const PRIORITY = { sleep: ["GARMIN", "HEALTH_CONNECT", "EXTERNAL"] };

function row(
  iso: string,
  stage: SleepStage,
  minutes: number,
  source: MeasurementSource,
): SleepStageRow {
  return {
    measuredAt: new Date(iso),
    sleepStage: stage,
    value: minutes,
    ingestTokenId: null,
    source,
    deviceType: null,
  };
}

/** Garmin's daily summary: 8 h 2 min asleep, every total on the wake instant. */
const garmin = [
  row(WAKE, "CORE", 280, "GARMIN"),
  row(WAKE, "DEEP", 92, "GARMIN"),
  row(WAKE, "REM", 110, "GARMIN"),
  row(WAKE, "AWAKE", 20, "GARMIN"),
];

/** Health Connect: coarse asleep and awake blocks, in order. */
const healthConnect = [
  row("2026-12-08T02:00:00.000Z", "ASLEEP", 180, "HEALTH_CONNECT"),
  row("2026-12-08T02:10:00.000Z", "AWAKE", 10, "HEALTH_CONNECT"),
  row("2026-12-08T06:30:00.000Z", "ASLEEP", 260, "HEALTH_CONNECT"),
];

/** The bridge: 4 h 25 min of stages in their recorded order. */
const external = [
  row("2026-12-08T03:00:00.000Z", "CORE", 60, "EXTERNAL"),
  row("2026-12-08T03:40:00.000Z", "DEEP", 40, "EXTERNAL"),
  row("2026-12-08T04:10:00.000Z", "REM", 30, "EXTERNAL"),
  row("2026-12-08T04:20:00.000Z", "AWAKE", 10, "EXTERNAL"),
  row("2026-12-08T05:30:00.000Z", "CORE", 70, "EXTERNAL"),
  row("2026-12-08T06:00:00.000Z", "DEEP", 30, "EXTERNAL"),
  row("2026-12-08T06:30:00.000Z", "REM", 35, "EXTERNAL"),
];

const rows = [...garmin, ...healthConnect, ...external];
const GARMIN_ASLEEP = 280 + 92 + 110;

describe("sleep night follows the source ladder (#1940)", () => {
  it("serves the top-ranked writer's night, not the one with a timeline", () => {
    const nights = reconstructSleepNights(rows, "UTC", PRIORITY);
    expect(nights).toHaveLength(1);
    expect(nights[0].asleepMinutes).toBe(GARMIN_ASLEEP);
    expect(nights[0].stages).toMatchObject({ CORE: 280, DEEP: 92, REM: 110 });
    expect(
      summarizeSleepNights(rows, "UTC", PRIORITY).latestNight?.asleepMinutes,
    ).toBe(GARMIN_ASLEEP);
  });

  it("scores the same night the sleep page shows", () => {
    const scored = reconstructNights(rows, "UTC", PRIORITY);
    expect(scored).toHaveLength(1);
    expect(scored[0].asleepMinutes).toBe(GARMIN_ASLEEP);
    expect(scored[0].remMinutes).toBe(110);
    expect(scored[0].deepMinutes).toBe(92);
  });

  it("keeps drawing the night in the bridge's recorded order", () => {
    const [session] = reconstructSleepSessions(rows, "UTC", PRIORITY);
    expect(session.source).toBe("GARMIN");
    expect(session.reconstructed).toBe(true);
    expect(session.asleepMinutes).toBe(GARMIN_ASLEEP);
    expect(session.timeline?.source).toBe("EXTERNAL");
    expect(session.timeline?.segments).toHaveLength(external.length);
  });

  it("serves the bridge's night once the ladder ranks it first", () => {
    const priority = { sleep: ["EXTERNAL", "GARMIN", "HEALTH_CONNECT"] };
    const [session] = reconstructSleepSessions(rows, "UTC", priority);
    expect(session.source).toBe("EXTERNAL");
    expect(session.reconstructed).toBe(false);
    expect(session.asleepMinutes).toBe(60 + 40 + 30 + 70 + 30 + 35);
    expect(session.timeline).toBeNull();
    expect(reconstructNights(rows, "UTC", priority)[0].asleepMinutes).toBe(
      session.asleepMinutes,
    );
  });
});

describe("sleep score with two bridges behind EXTERNAL", () => {
  function span(start: string, end: string, stage: SleepStage, token: string) {
    return {
      measuredAt: new Date(end),
      sleepStage: stage,
      value: (Date.parse(end) - Date.parse(start)) / 60_000,
      source: "EXTERNAL" as const,
      deviceType: null,
      ingestTokenId: token,
    };
  }

  it("reads one bridge's eight hours, not the twelve their union makes", () => {
    const rows = [
      span("2026-12-07T22:00:00Z", "2026-12-08T02:00:00Z", "CORE", "tok-a"),
      span("2026-12-08T02:00:00Z", "2026-12-08T06:00:00Z", "DEEP", "tok-a"),
      span("2026-12-07T22:00:00Z", "2026-12-08T00:00:00Z", "CORE", "tok-b"),
      span("2026-12-08T00:00:00Z", "2026-12-08T04:00:00Z", "DEEP", "tok-b"),
      span("2026-12-08T04:00:00Z", "2026-12-08T06:00:00Z", "CORE", "tok-b"),
    ];
    const [night] = reconstructNights(rows, "UTC");
    expect(night.asleepMinutes).toBe(480);
  });
});
