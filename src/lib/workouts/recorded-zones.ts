/**
 * Apple's own effort zones out of a stored workout, and the zones a server
 * reader speaks of: Apple's where the workout has them, else the resolved
 * ones (`shownZones`).
 */
import { workoutHeartRateZonesSchema } from "@/lib/validations/workout";
import type { WorkoutHrSeries } from "@/lib/workouts/hr-series";
import {
  shownZones,
  type RecordedHeartRateZones,
  type ShownZones,
} from "@/lib/workouts/shown-zones";
import { computeZones, parseWhoopZoneDurations } from "@/lib/workouts/zones";

/** The zones in `Workout.heartRateZones`, or `null`. */
export function readRecordedZones(
  value: unknown,
): RecordedHeartRateZones | null {
  if (value === null || value === undefined) return null;
  const parsed = workoutHeartRateZonesSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The zones the detail page shows for a stored workout row. */
export function zonesOfWorkout(
  row: { heartRateZones: unknown; metadata: unknown },
  hrMax: number | null,
  hrSeries: WorkoutHrSeries | null,
): ShownZones | null {
  return shownZones(
    readRecordedZones(row.heartRateZones),
    computeZones({
      hrMax,
      series: hrSeries?.points ?? [],
      bucketSec: hrSeries?.bucketSec ?? 0,
      whoopZoneDurations: parseWhoopZoneDurations(row.metadata),
    }),
  );
}
