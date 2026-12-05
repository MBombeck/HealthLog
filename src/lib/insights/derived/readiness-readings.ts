/**
 * What each readiness part was scored from (`observed`) and the person's
 * usual in the same unit (`usual`), the figures a score page shows beside
 * the part: a vital's day mean against its baseline centre, the night's
 * sleep score against the window's mean, the mood stability alone. Pure.
 */
import type { ScoreObserved, ScoreUsual } from "./types";

type PartKey = "rhr" | "hrv" | "sleep" | "respiratory" | "mood";

/** The unit token each readiness part's reading is served in. */
const READINESS_UNITS: Record<PartKey, string> = {
  rhr: "bpm",
  hrv: "ms",
  sleep: "score",
  respiratory: "breaths/min",
  mood: "score",
};

/** Whole beats and milliseconds; breaths to one decimal. */
function roundReading(key: PartKey, value: number): number {
  return key === "respiratory"
    ? Math.round(value * 10) / 10
    : Math.round(value);
}

type Reading = { value: number; asOf: string; usual: number | null } | null;

/** A scored vital's reading; null when the vital did not count. */
function vitalReading(vital: {
  value: number | null;
  reading: { today: number; lastAt: Date; center: number } | null;
}): Reading {
  if (vital.value === null || vital.reading === null) return null;
  return {
    value: vital.reading.today,
    asOf: vital.reading.lastAt.toISOString(),
    usual: Number.isFinite(vital.reading.center) ? vital.reading.center : null,
  };
}

export interface ReadinessReadingInputs {
  rhr: Parameters<typeof vitalReading>[0];
  hrv: Parameters<typeof vitalReading>[0];
  respiratory: Parameters<typeof vitalReading>[0];
  /** The sleep score that was blended, with the window's night scores. */
  sleep: { score: number; series: number[] } | null;
  /** The night that counted, null when sleep was left out. */
  sleepNight: string | null;
  /** The mood stability, null when mood was left out. */
  mood: number | null;
  /** The reader's local today, the day mood is read on. */
  today: string;
}

/** Each part with its `observed` and `usual`; a part without a value gets none. */
export function withReadings<T extends { key: PartKey; value: number | null }>(
  components: T[],
  inputs: ReadinessReadingInputs,
): Array<T & { observed: ScoreObserved | null; usual: ScoreUsual | null }> {
  const { sleep, sleepNight, mood } = inputs;
  const readings: Record<PartKey, Reading> = {
    rhr: vitalReading(inputs.rhr),
    hrv: vitalReading(inputs.hrv),
    respiratory: vitalReading(inputs.respiratory),
    sleep:
      sleep && sleepNight !== null
        ? {
            value: sleep.score,
            asOf: sleepNight,
            usual:
              sleep.series.length > 0
                ? sleep.series.reduce((a, b) => a + b, 0) / sleep.series.length
                : null,
          }
        : null,
    mood:
      mood === null ? null : { value: mood, asOf: inputs.today, usual: null },
  };
  return components.map((c) => {
    const reading = c.value === null ? null : readings[c.key];
    return {
      ...c,
      observed: reading
        ? {
            value: roundReading(c.key, reading.value),
            unit: READINESS_UNITS[c.key],
            asOf: reading.asOf,
          }
        : null,
      usual:
        reading && reading.usual !== null
          ? { value: roundReading(c.key, reading.usual) }
          : null,
    };
  });
}
