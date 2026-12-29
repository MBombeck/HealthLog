/** The exercise sessions of a Health Connect batch, and what each answers. */
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import type { HealthConnectSink } from "@/lib/import/health-connect/sink";
import type { HcItemStatus } from "@/lib/validations/health-connect-sync";
import {
  omittedAnswer,
  type WorkoutPart,
} from "@/lib/workouts/omit-invalid-parts";

import type { BatchRun } from "./batch";

export interface WorkoutRecord {
  index: number;
  workout: Parameters<HealthConnectSink["writeWorkouts"]>[0][number];
  /** The parts left out because they could not be read. */
  omitted: readonly WorkoutPart[];
}

export async function writeWorkoutRecords(
  run: BatchRun,
  records: readonly WorkoutRecord[],
): Promise<void> {
  const outcomes = await run.sink.writeWorkouts(
    records.map((r) => r.workout),
    "androidx",
  );
  records.forEach((r, i) => {
    const o = outcomes[i]!;
    run.results.push({
      kind: "record",
      index: r.index,
      status: o.status as HcItemStatus,
      ...(o.status === "skipped"
        ? { reason: o.reason }
        : omittedAnswer(r.omitted)),
    });
    if (o.status !== "skipped") run.delivered = true;
  });
  // A session sent again with new totals, curve or route reads anew too.
  if (outcomes.some((o) => o.status === "inserted" || o.status === "updated")) {
    invalidateUserMeasurements(run.input.userId);
  }
}
