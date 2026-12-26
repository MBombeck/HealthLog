/**
 * Batch-ingest body parsing for `POST /api/workouts/batch`.
 *
 * The wire contract is `createBatchWorkoutSchema` and stays exactly that:
 * this module never widens what the endpoint accepts. What it changes is
 * WHERE one specific failure lands.
 *
 * A malformed field anywhere in the batch fails the whole call with a 400,
 * which is right for a client that got the shape wrong. The `samples`
 * array is the exception, because of how it arrives: the native client
 * re-posts workouts the server already stores purely to hand over their
 * heart-rate curve, sweeping years of history in batches of up to a
 * hundred. One session whose series came out of HealthKit malformed would
 * otherwise stall the entire sweep at a 400 the client cannot repair by
 * retrying — every other workout in that batch is fine and has nothing to
 * do with the bad one.
 *
 * So an entry whose `samples` array fails validation is refused on its
 * own, exactly the way an entry with an unusable `externalId` already is
 * (see `classifyExternalId` in the route), and the rest of the batch
 * lands. The refused entry is NOT stripped down and stored without its
 * series: the caller asked for the curve to be saved, so a half-write
 * would be a silent loss. It is reported back with its index so the
 * client knows which session to fix.
 *
 * Apple's `heartRateZones` go one step further. They are an extra beside a
 * workout, and a client waits on every entry of a batch, so zones that fail
 * validation cost nothing but themselves: the workout is stored without
 * them, answers as usual, and the entry's `reason` names what was left out.
 *
 * Every other validation failure keeps failing the batch.
 */
import {
  createBatchWorkoutSchema,
  type CreateBatchWorkoutInput,
} from "@/lib/validations/workout";

/** Per-entry `reason` code for a `samples` array that failed validation. */
export const INVALID_SAMPLES_REASON = "invalid_samples";
/** The `reason` beside the status of an entry stored without its zones. */
export const INVALID_ZONES_REASON = "invalid_heart_rate_zones";

export type WorkoutBatchParseResult =
  | {
      ok: true;
      data: CreateBatchWorkoutInput;
      /** Batch indices whose `samples` array was refused. */
      refusedSampleIndices: number[];
      /** Batch indices whose `heartRateZones` were left out. */
      droppedZoneIndices: number[];
    }
  | { ok: false; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Indices of entries whose ONLY problems are the `samples` array or the
 * `heartRateZones`, by field. An issue path of `["workouts", 3, "samples",
 * ...]` names entry 3; anything else means the batch is broken in a way this
 * path does not forgive.
 */
function collectPartFailures(
  issues: ReadonlyArray<{ path: PropertyKey[] }>,
): Record<"samples" | "heartRateZones", Set<number>> | null {
  const failed = {
    samples: new Set<number>(),
    heartRateZones: new Set<number>(),
  };
  for (const issue of issues) {
    const [root, index, field] = issue.path;
    if (
      root !== "workouts" ||
      typeof index !== "number" ||
      (field !== "samples" && field !== "heartRateZones")
    ) {
      return null;
    }
    failed[field].add(index);
  }
  return failed;
}

const ascending = (indices: ReadonlySet<number>) =>
  [...indices].sort((a, b) => a - b);

/**
 * Parses a batch body, settling per entry when the only failures are
 * `samples` arrays and `heartRateZones`. On that path the offending entries
 * are re-parsed without the failing part so the surviving entries keep their
 * fully typed shape; the caller drops the refused indices before any write.
 */
export function parseWorkoutBatch(rawBody: unknown): WorkoutBatchParseResult {
  const strict = createBatchWorkoutSchema.safeParse(rawBody);
  if (strict.success) {
    return {
      ok: true,
      data: strict.data,
      refusedSampleIndices: [],
      droppedZoneIndices: [],
    };
  }

  const failed = collectPartFailures(strict.error.issues);
  if (
    failed === null ||
    !isRecord(rawBody) ||
    !Array.isArray(rawBody.workouts)
  ) {
    return {
      ok: false,
      message: strict.error.issues[0]?.message ?? "Invalid batch",
    };
  }

  const stripped = {
    ...rawBody,
    workouts: rawBody.workouts.map((entry, index) => {
      if (!isRecord(entry)) return entry;
      const kept = { ...entry };
      if (failed.samples.has(index)) delete kept.samples;
      if (failed.heartRateZones.has(index)) delete kept.heartRateZones;
      return kept;
    }),
  };

  const relaxed = createBatchWorkoutSchema.safeParse(stripped);
  if (!relaxed.success) {
    return {
      ok: false,
      message: relaxed.error.issues[0]?.message ?? "Invalid batch",
    };
  }
  return {
    ok: true,
    data: relaxed.data,
    refusedSampleIndices: ascending(failed.samples),
    droppedZoneIndices: ascending(failed.heartRateZones),
  };
}
