/**
 * Which effort zones a workout shows: the ones Apple recorded with it, else
 * the ones the server resolved (`zones.ts`). One rule for the detail page,
 * the Coach and the workout text, so none of them speaks of other zones than
 * the bar shows. Free of server and schema imports: the web draws from it.
 */
import type { WorkoutZones } from "@/lib/workouts/zones";

/** Who set Apple's zones (`HKWorkoutZoneConfiguration.Source`). */
export type RecordedZonesSource = "system" | "user" | "app";

/** Apple's own zones of a workout, as stored and served. */
export interface RecordedHeartRateZones {
  source: RecordedZonesSource;
  zones: Array<{
    zone: number;
    /** Absent on an open end. */
    lowBpm?: number;
    highBpm?: number;
    seconds: number;
  }>;
}

export interface ShownZones extends Omit<WorkoutZones, "model"> {
  model: WorkoutZones["model"] | "apple_health";
  /** Set exactly with `apple_health`. */
  setBy?: RecordedZonesSource;
}

export function shownZones(
  recorded: RecordedHeartRateZones | null | undefined,
  resolved: WorkoutZones | null,
): ShownZones | null {
  if (!recorded) return resolved;
  return {
    model: "apple_health",
    setBy: recorded.source,
    hrMax: null,
    zones: recorded.zones.map((z) => ({
      zone: z.zone,
      lowBpm: z.lowBpm ?? null,
      highBpm: z.highBpm ?? null,
      seconds: z.seconds,
    })),
  };
}
