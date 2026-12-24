/**
 * The activity read's one statement (`readActivityRows`) answers measurement
 * rows and workout rows side by side under a `kind` column. Unit tests that
 * mock the client build those rows here, from the shapes they already hold.
 */
const ACTIVITY_TYPES = new Set([
  "ACTIVITY_STEPS",
  "EXERCISE_MINUTES",
  "MODERATE_ACTIVITY_MINUTES",
  "VIGOROUS_ACTIVITY_MINUTES",
]);

interface MeasurementLike {
  id?: string;
  type: string;
  value: number;
  source: string;
  measuredAt: Date;
  deviceType?: string | null;
}

interface WorkoutLike {
  id: string;
  source: string;
  sportType: string;
  startedAt: Date;
  durationSec: number;
  pauseDurationSec?: number | null;
  avgHeartRate?: number | null;
}

export function activityUnionRows(
  measurements: readonly MeasurementLike[],
  workouts: readonly WorkoutLike[] = [],
) {
  return [
    ...measurements
      .filter((row) => ACTIVITY_TYPES.has(row.type))
      .map((row, index) => ({
        kind: "m" as const,
        id: row.id ?? `m-${index}`,
        type: row.type,
        value: row.value,
        source: row.source,
        at: row.measuredAt,
        deviceType: row.deviceType ?? null,
        sportType: null,
        durationSec: null,
        pauseDurationSec: null,
        avgHeartRate: null,
      })),
    ...workouts.map((w) => ({
      kind: "w" as const,
      id: w.id,
      type: null,
      value: null,
      source: w.source,
      at: w.startedAt,
      deviceType: null,
      sportType: w.sportType,
      durationSec: w.durationSec,
      pauseDurationSec: w.pauseDurationSec ?? null,
      avgHeartRate: w.avgHeartRate ?? null,
    })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
}
