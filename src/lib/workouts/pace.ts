/**
 * Average pace of a workout, in one place for every surface that states it.
 *
 * The workout page's stats card, the per-workout Activity Insight evidence and
 * the Coach's workout evidence all decide here whether a session has a pace
 * and what it is, so the model is never told less (or more) than the card
 * shows. Pure and dependency-light: the stats card is a client component.
 */
import {
  getQuantityTransform,
  paceSecondsPerDistanceUnit,
  type UnitPreference,
} from "@/lib/measurements/display-transform";

/** Sports whose sessions carry a pace on the stats card. */
export const PACE_SPORT_TYPES: ReadonlySet<string> = new Set([
  "walking",
  "running",
  "hiking",
  "cycling",
]);

/** Below this distance a pace is noise (a GPS jitter, a mislabelled session). */
export const MIN_PACE_DISTANCE_M = 100;

/** True when the stats card shows a pace for this session. */
export function hasPace(
  sportType: string,
  distanceM: number | null | undefined,
): distanceM is number {
  return (
    distanceM != null &&
    Number.isFinite(distanceM) &&
    distanceM > MIN_PACE_DISTANCE_M &&
    PACE_SPORT_TYPES.has(sportType)
  );
}

/** Seconds per unit as a clock reading: 359.6 s is 6:00, not 5:60. */
export function splitPaceSeconds(secPerUnit: number): {
  minutes: number;
  seconds: number;
} {
  let minutes = Math.floor(secPerUnit / 60);
  let seconds = Math.round(secPerUnit % 60);
  if (seconds === 60) {
    minutes += 1;
    seconds = 0;
  }
  return { minutes, seconds };
}

/** A pace in the reader's units, the way the stats card reads it. */
export interface WorkoutPace {
  minutes: number;
  seconds: number;
  /** `min/km` or `min/mi`. */
  unit: string;
}

/** Every unit symbol a pace can carry. */
export const PACE_UNITS: readonly string[] = (
  ["metric", "imperial"] as const
).map((preference) => paceUnit(preference));

/** `min/km` or `min/mi` under a preference. */
export function paceUnit(preference: UnitPreference): string {
  return `min/${getQuantityTransform("distance", preference).displayUnit}`;
}

/**
 * The session's average pace in the reader's units, or null when the stats
 * card shows none (sport without a pace, no distance, too short a distance,
 * no duration).
 */
export function paceInReaderUnits(
  sportType: string,
  durationSec: number,
  distanceM: number | null,
  preference: UnitPreference,
): WorkoutPace | null {
  if (!hasPace(sportType, distanceM)) return null;
  if (!Number.isFinite(durationSec) || durationSec <= 0) return null;
  return {
    ...splitPaceSeconds(
      paceSecondsPerDistanceUnit(durationSec, distanceM, preference),
    ),
    unit: paceUnit(preference),
  };
}
