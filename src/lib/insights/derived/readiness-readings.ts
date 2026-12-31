/**
 * What each readiness part was scored from (`observed`) and the person's
 * usual in the same unit (`usual`), the figures a score page shows beside
 * the part: a vital's night or day mean against its baseline centre, the
 * 7-day load against the 42-day load, the sleep debt alone, the night's
 * sleep score against the window's mean, the mood stability alone. Pure.
 */
import type { ScoreObserved, ScoreUsual, UsualRangeMark } from "./types";

type PartKey =
  | "rhr"
  | "hrv"
  | "sleep"
  | "respiratory"
  | "mood"
  | "load"
  | "sleepDebt"
  | "temperature"
  | "spo2";

/** The parts read from one measured value against a centre. */
type ReadKey = Exclude<PartKey, "sleep" | "mood">;

/**
 * The unit token each readiness part's reading is served in. Temperature
 * serves no reading: its unit follows the reader's preference, which the
 * score page does not hold, so the part shows its value and links to its
 * readings.
 */
const READINESS_UNITS: Record<Exclude<PartKey, "temperature">, string> = {
  rhr: "bpm",
  hrv: "ms",
  sleep: "score",
  respiratory: "breaths/min",
  mood: "score",
  load: "TRIMP",
  sleepDebt: "min",
  spo2: "%",
};

/** Whole beats, milliseconds and minutes; breaths to one decimal. */
function roundReading(key: PartKey, value: number): number {
  return key === "respiratory"
    ? Math.round(value * 10) / 10
    : Math.round(value);
}

type Reading = { value: number; asOf: string; usual: number | null } | null;

/** One scored part's reading; null when the part did not count. */
interface PartRead {
  value: number | null;
  reading: { today: number; lastAt: Date; center: number | null } | null;
  withinUsual?: boolean;
}

function partReading(part: PartRead | undefined): Reading {
  if (!part || part.value === null || part.reading === null) return null;
  const center = part.reading.center;
  return {
    value: part.reading.today,
    asOf: part.reading.lastAt.toISOString(),
    usual: center !== null && Number.isFinite(center) ? center : null,
  };
}

export interface ReadinessReadingInputs {
  /** The parts read from one value against a centre. */
  reads: Partial<Record<ReadKey, PartRead>>;
  /** The sleep score that was blended, with the window's night scores. */
  sleep: { score: number; series: number[] } | null;
  /** The night that counted, null when sleep was left out. */
  sleepNight: string | null;
  /** The mood stability, null when mood was left out. */
  mood: number | null;
  /** The reader's local today, the day mood is read on. */
  today: string;
}

function sleepReading(inputs: ReadinessReadingInputs): Reading {
  const { sleep, sleepNight } = inputs;
  if (!sleep || sleepNight === null) return null;
  return {
    value: sleep.score,
    asOf: sleepNight,
    usual:
      sleep.series.length > 0
        ? sleep.series.reduce((a, b) => a + b, 0) / sleep.series.length
        : null,
  };
}

/**
 * Each part with its `observed` and `usual`, and the mark of a value within
 * the usual range; a part without a value gets none.
 */
export function withReadings<T extends { key: PartKey; value: number | null }>(
  components: T[],
  inputs: ReadinessReadingInputs,
): Array<
  T &
    UsualRangeMark & {
      observed: ScoreObserved | null;
      usual: ScoreUsual | null;
    }
> {
  const readingOf = (key: PartKey): Reading => {
    if (key === "sleep") return sleepReading(inputs);
    if (key === "mood") {
      return inputs.mood === null
        ? null
        : { value: inputs.mood, asOf: inputs.today, usual: null };
    }
    return partReading(inputs.reads[key]);
  };
  return components.map((c) => {
    const reading =
      c.value === null || c.key === "temperature" ? null : readingOf(c.key);
    const read =
      c.key === "sleep" || c.key === "mood" ? undefined : inputs.reads[c.key];
    return {
      ...c,
      ...(c.value !== null && read?.withinUsual ? { withinUsual: true } : {}),
      observed: reading
        ? {
            value: roundReading(c.key, reading.value),
            unit: READINESS_UNITS[c.key as keyof typeof READINESS_UNITS],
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
