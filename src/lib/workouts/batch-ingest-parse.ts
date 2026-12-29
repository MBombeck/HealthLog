/**
 * Batch-ingest body parsing for `POST /api/workouts/batch`.
 *
 * The wire contract is `createBatchWorkoutSchema` and stays exactly that:
 * this module never widens what the endpoint accepts. What it changes is
 * WHERE one kind of failure lands.
 *
 * A malformed field anywhere in the batch fails the whole call with a 400,
 * which is right for a client that got the shape wrong. The heart-rate series,
 * the GPS track and Apple's heart-rate zones are the exception. They come from
 * a sensor or from Apple as they are, one odd value fails them, and the client cannot repair that by
 * retrying. A phone also settles a batch only when every entry of it is
 * settled, so refusing the entry would hold back that workout and every one
 * after it. Such a part is left out, the workout is stored without it, and
 * the entry says so (`omitInvalidParts`). Sent again with a part that can be
 * read, the workout takes it like any stored workout that has none.
 *
 * Every other validation failure keeps failing the batch.
 */
import {
  createBatchWorkoutSchema,
  createWorkoutSchema,
  type CreateBatchWorkoutInput,
} from "@/lib/validations/workout";
import {
  isRecord,
  omitInvalidParts,
  type WorkoutPart,
} from "@/lib/workouts/omit-invalid-parts";

/** The parts of a batch entry that may be left out, in answer order. */
const BATCH_PARTS = [
  "samples",
  "route",
  "heartRateZones",
] as const satisfies readonly WorkoutPart[];

/** The parts left out of a batch, by the index of their entry. */
export type OmittedParts = ReadonlyMap<number, readonly WorkoutPart[]>;

export type WorkoutBatchParseResult =
  | { ok: true; data: CreateBatchWorkoutInput; omittedParts: OmittedParts }
  | { ok: false; message: string };

export function parseWorkoutBatch(rawBody: unknown): WorkoutBatchParseResult {
  const omittedParts = new Map<number, readonly WorkoutPart[]>();
  let parsed = createBatchWorkoutSchema.safeParse(rawBody);
  if (!parsed.success && isRecord(rawBody) && Array.isArray(rawBody.workouts)) {
    const workouts = rawBody.workouts.map((entry: unknown, index) => {
      const { value, omitted } = omitInvalidParts(
        createWorkoutSchema,
        entry,
        BATCH_PARTS,
      );
      if (omitted.length > 0) omittedParts.set(index, omitted);
      return value;
    });
    parsed = createBatchWorkoutSchema.safeParse({ ...rawBody, workouts });
  }
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? "Invalid batch",
    };
  }
  return { ok: true, data: parsed.data, omittedParts };
}
