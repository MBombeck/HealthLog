/**
 * The hand-entry writes behind `POST /api/measurements`: one reading, or a
 * small array of them written together (the combined blood-pressure and
 * pulse form, a dual-value glucose entry), with the work a fresh reading
 * starts. The route owns authentication, the body, the source refusal and
 * the validation answers; these return what was written, or that the write
 * met a stored duplicate.
 */
import type { z } from "zod/v4";

import { prisma } from "@/lib/db";
import { EXTERNAL_SOURCE } from "@/lib/measurements/external-source";
import {
  APPLE_HEALTH_MIRROR_INCLUDE,
  type MeasurementWithMirrorInput,
} from "@/lib/measurements/apple-health-mirror";
import { annotate } from "@/lib/logging/context";
import { fireAndForget } from "@/lib/logging/fire-and-forget";
import { auditLog } from "@/lib/auth/audit";
import {
  getUnitForType,
  type createBatchMeasurementSchema,
  type createMeasurementSchema,
} from "@/lib/validations/measurement";
import { isP2002 } from "@/lib/prisma-errors";
import { withoutExcludedReadings } from "@/lib/sync-exclusions/filter";
import { encryptNote } from "@/lib/crypto/note-cipher";
import { lockPapNights, PapNights } from "@/lib/sleep/pap-night-store";
import { isPapType } from "@/lib/sleep/pap-nights";
import { DELETED_IN_HEALTHLOG_REASON } from "@/lib/sync/tombstone-repost";
import { resolveStoredTimezone } from "@/lib/tz/resolver";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import { emitInsertedMeasurementArrivals } from "@/lib/arrivals/measurement-emit";
import { maybeEnqueueMorningRefresh } from "@/lib/daily/morning-refresh-trigger";
import { enqueueReminderSatisfy } from "@/lib/jobs/reminder-satisfy";
import { runSafetyFloorCheck } from "@/lib/illness/safety-floor-check";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import type {
  GlucoseContext,
  Measurement,
  MeasurementSource,
  MeasurementType,
  Prisma,
} from "@/generated/prisma/client";

/** Who the reading is for and how the request authenticated. */
export interface ReadingWriter {
  /** The record the reading belongs to (the owner under a delegation). */
  user: { id: string; timezone: string | null };
  /** A narrow bridge credential: its rows are `EXTERNAL`. */
  scoped: boolean;
  /**
   * The bridge token, set exactly when `scoped`: each row it writes points
   * at it (`Measurement.ingestTokenId`, #1272).
   */
  ingestTokenId: string | null;
  ipAddress: string | null;
}

/** A unique index already holds this reading. */
export const DUPLICATE_READING = { duplicate: true } as const;

/** Every reading in the write is one the person keeps out of its source's sync. */
export const EXCLUDED_READING = { excluded: true } as const;

/**
 * The readings the person's sync exclusions let through, in request order. A
 * hand-entered reading (`MANUAL`) is the person's own and never matched; any
 * other source (`APPLE_HEALTH` posted singly, a bridge's `EXTERNAL`) goes
 * through the same rules as the batch and the provider syncs.
 */
async function keptReadings<
  T extends {
    source: MeasurementSource;
    measuredAt: Date;
    type: MeasurementType;
  },
>(userId: string, rows: readonly T[]): Promise<T[]> {
  if (rows.every((row) => row.source === "MANUAL")) return [...rows];
  const { kept } = await withoutExcludedReadings(prisma, rows, (row) => ({
    userId,
    source: row.source,
    type: row.type,
    measuredAt: row.measuredAt,
  }));
  return kept;
}

/** What a hand-entry write stores, for a fresh row or a revived one. */
type ReadingData = {
  userId: string;
  type: MeasurementType;
  value: number;
  unit: string;
  source: MeasurementSource;
  ingestTokenId: string | null;
  measuredAt: Date;
  notes: null;
  notesEncrypted: ReturnType<typeof encryptNote>;
  glucoseContext: GlucoseContext | null;
  deviceType: string | null;
};

/** A stored reading, and the instant it held before when it was replaced. */
interface WrittenReading {
  row: MeasurementWithMirrorInput;
  /** Set when the row was already there live: a night sent again. */
  replacedAt: Date | null;
  /** The night holds a value the person corrected, not the one sent. */
  kept?: true;
}

/**
 * One figure of a sleep apnea device for one night: one row per night, type
 * and source (`pap-night-store.ts` says which), so the night sent again
 * replaces its value instead of standing beside it. What the person did to
 * the row stays:
 *
 *   - a night they deleted comes back only by their own hand; null for a
 *     bridge that sends it again,
 *   - a value they corrected is not written over by a bridge (`kept`),
 *   - their note stays unless this entry brings one, and a bridge never
 *     writes over a note.
 */
async function writePapNight(
  tx: Prisma.TransactionClient,
  data: ReadingData,
  tz: string,
): Promise<WrittenReading | null> {
  await lockPapNights(tx, data.userId);
  const nights = await PapNights.load(tx, data.userId, tz, [data]);
  const { stored, externalId, timeZone } = nights.resolve(data);
  if (!stored) {
    const row = await tx.measurement.create({
      data: { ...data, externalId, timeZone },
      include: APPLE_HEALTH_MIRROR_INCLUDE,
    });
    return { row, replacedAt: null };
  }
  // An edit or a deletion of this row may be under way beside the script:
  // wait for it, then read what the person left.
  await tx.$queryRaw`SELECT 1 AS locked FROM measurements WHERE id = ${stored.id} FOR UPDATE`;
  const before = await tx.measurement.findUniqueOrThrow({
    where: { id: stored.id },
    include: APPLE_HEALTH_MIRROR_INCLUDE,
  });
  const byHand = data.source === "MANUAL";
  const revived = before.deletedAt !== null;
  if (revived && !byHand) return null;
  if (!byHand && before.recordingMethod === "MANUAL") {
    return { row: before, replacedAt: before.measuredAt, kept: true };
  }
  const hasNote = before.notesEncrypted !== null || before.notes !== null;
  const writesNote =
    revived || (data.notesEncrypted !== null && (byHand || !hasNote));
  const row = await tx.measurement.update({
    where: { id: stored.id },
    data: {
      value: data.value,
      unit: data.unit,
      measuredAt: data.measuredAt,
      ingestTokenId: data.ingestTokenId,
      ...(writesNote
        ? { notes: data.notes, notesEncrypted: data.notesEncrypted }
        : {}),
      deviceType: data.deviceType,
      externalId,
      timeZone,
      deletedAt: null,
      deletedByPersonAt: null,
      syncVersion: { increment: 1 },
    },
    include: APPLE_HEALTH_MIRROR_INCLUDE,
  });
  return { row, replacedAt: revived ? null : before.measuredAt };
}

/**
 * Write one hand-entered reading, reviving the tombstone of a deleted one at
 * the same key instead of failing on it.
 *
 * The reading key `(user, type, measured_at, source, sleep_stage)` is unique
 * over tombstones too, and a tombstone stays for the 75 days before its purge.
 * So "typed it wrong, deleted it, entered it again at the same minute" met
 * the deleted row and answered 409. For an imported reading that is the
 * point (deleted stays deleted, so the next sync does not bring it back);
 * for a MANUAL one it is not, and only MANUAL is revived. The revived row
 * takes every value the new entry writes and a raised `sync_version`, so a
 * device that had synced the deletion receives the reading again, which a
 * hard delete and fresh insert would not tell it.
 */
async function writeReading(
  client: Prisma.TransactionClient,
  data: ReadingData,
  tz: string,
): Promise<WrittenReading | null> {
  if (isPapType(data.type)) return writePapNight(client, data, tz);
  if (data.source === "MANUAL") {
    const tombstone = await client.measurement.findFirst({
      where: {
        userId: data.userId,
        type: data.type,
        measuredAt: data.measuredAt,
        source: "MANUAL",
        sleepStage: null,
        deletedAt: { not: null },
      },
      select: { id: true },
    });
    if (tombstone) {
      const row = await client.measurement.update({
        where: { id: tombstone.id },
        data: {
          value: data.value,
          unit: data.unit,
          ingestTokenId: data.ingestTokenId,
          notes: data.notes,
          notesEncrypted: data.notesEncrypted,
          glucoseContext: data.glucoseContext,
          deviceType: data.deviceType,
          deletedAt: null,
          syncVersion: { increment: 1 },
        },
        include: APPLE_HEALTH_MIRROR_INCLUDE,
      });
      return { row, replacedAt: null };
    }
  }
  const row = await client.measurement.create({
    data,
    include: APPLE_HEALTH_MIRROR_INCLUDE,
  });
  return { row, replacedAt: null };
}

/** A value of an array that was not written, by its place in the request. */
export interface SkippedReading {
  index: number;
  type: MeasurementType;
  reason: typeof DELETED_IN_HEALTHLOG_REASON;
}

/** A value that was not written because the person corrected the stored one. */
export interface KeptReading {
  index: number;
  type: MeasurementType;
  reason: "corrected_in_healthlog";
}

const keptReading = (index: number, type: MeasurementType): KeptReading => ({
  index,
  type,
  reason: "corrected_in_healthlog",
});

/** A stored row and the place of its value in the request. */
export interface AnsweredReading {
  index: number;
  row: MeasurementWithMirrorInput;
}

/**
 * The array arm: every reading in one transaction, so a duplicate anywhere
 * in it rolls the rest back. A sleep apnea figure the person deleted is left
 * out and named instead: the other figures of the night are still news.
 */
export async function createReadings(
  writer: ReadingWriter,
  input: z.output<typeof createBatchMeasurementSchema>,
): Promise<
  | {
      rows: AnsweredReading[];
      replaced: boolean;
      skipped: SkippedReading[];
      kept: KeptReading[];
    }
  | typeof DUPLICATE_READING
  | typeof EXCLUDED_READING
> {
  const { user, scoped } = writer;
  const data: ReadingData[] = input.measurements.map((m) => ({
    userId: user.id,
    type: m.type as MeasurementType,
    value: m.value,
    unit: getUnitForType(m.type),
    // The array arm too, not just the single create: this is the combined
    // BP + Pulse path a bridge uses for a two-value reading; missing it here
    // would leave exactly those rows attributed MANUAL and invisible to the
    // badge and the source filter. `scoped` already implies `m.source` is
    // undefined — the route refused otherwise — so this is the resolution,
    // not an override.
    source: (scoped
      ? EXTERNAL_SOURCE
      : (m.source ?? "MANUAL")) as MeasurementSource,
    ingestTokenId: scoped ? writer.ingestTokenId : null,
    measuredAt: m.measuredAt,
    // The note is sealed at rest; the legacy plaintext column is written
    // null for new rows.
    notes: null,
    notesEncrypted: encryptNote(m.notes ?? null),
    glucoseContext: (m.glucoseContext as GlucoseContext | undefined) ?? null,
    // Mirror the single-entry path so the multi-entry batch persists
    // `deviceType` instead of silently dropping it.
    deviceType: m.deviceType ?? null,
  }));
  // A reading kept out of its source's sync is left out; the rest are
  // written and answered in request order.
  const kept = await keptReadings(user.id, data);
  if (kept.length === 0) return EXCLUDED_READING;
  // The caller has to be told which condition the batch hit. Untouched, a
  // duplicate escaped as an unhandled error and the batch answered 500,
  // which is indistinguishable from a server fault and is what every client
  // retries against.
  const tz = await resolveStoredTimezone(user.timezone);
  let written: Array<WrittenReading & { index: number }>;
  const skipped: SkippedReading[] = [];
  try {
    written = await prisma.$transaction(async (tx) => {
      const out: typeof written = [];
      for (const row of kept) {
        const index = data.indexOf(row);
        const one = await writeReading(tx, row, tz);
        if (one) out.push({ ...one, index });
        else
          skipped.push({
            index,
            type: row.type,
            reason: DELETED_IN_HEALTHLOG_REASON,
          });
      }
      return out;
    });
  } catch (err) {
    if (isP2002(err)) return DUPLICATE_READING;
    throw err;
  }
  if (written.length === 0) return DUPLICATE_READING;
  const results = written.map((w) => w.row);

  await auditLog("measurement.create.batch", {
    userId: user.id,
    ipAddress: writer.ipAddress,
    details: {
      count: results.length,
      types: results.map((m) => m.type),
    },
  });

  annotate({
    action: { name: "measurement.create.batch" },
    meta: {
      count: results.length,
      types: results.map((m) => m.type),
      excluded: data.length - kept.length,
      deleted: skipped.length,
    },
  });

  await afterReadingsCreated(user, written, {
    symptomsPresent: input.measurements.some((m) => m.symptomsPresent === true),
  });
  return {
    rows: written.map(({ index, row }) => ({ index, row })),
    replaced: written.every((w) => w.replacedAt !== null),
    skipped,
    kept: written
      .filter((w) => w.kept)
      .map((w) => keptReading(w.index, w.row.type)),
  };
}

/** The single-reading arm. */
export async function createReading(
  writer: ReadingWriter,
  input: z.output<typeof createMeasurementSchema>,
): Promise<
  | { row: MeasurementWithMirrorInput; replaced: boolean; kept: KeptReading[] }
  | typeof DUPLICATE_READING
  | typeof EXCLUDED_READING
> {
  const { user, scoped } = writer;
  const {
    type,
    value,
    measuredAt,
    notes,
    source,
    glucoseContext,
    deviceType,
    symptomsPresent,
  } = input;

  const data: ReadingData = {
    userId: user.id,
    type: type as MeasurementType,
    value,
    unit: getUnitForType(type),
    // Server-resolved under a scoped credential. `source` is necessarily the
    // schema default here (the route refused any body that named one), so
    // nothing a caller asserted is being discarded.
    source: (scoped
      ? EXTERNAL_SOURCE
      : (source ?? "MANUAL")) as MeasurementSource,
    ingestTokenId: scoped ? writer.ingestTokenId : null,
    measuredAt,
    // The note is sealed at rest; the legacy plaintext column is nulled.
    notes: null,
    notesEncrypted: encryptNote(notes ?? null),
    glucoseContext: (glucoseContext as GlucoseContext | undefined) ?? null,
    // The deviceType column already accepts client metadata from the batch
    // route; the single-entry POST persists the tag too instead of silently
    // dropping it.
    deviceType: deviceType ?? null,
  };
  if ((await keptReadings(user.id, [data])).length === 0) {
    annotate({
      action: { name: "measurement.create" },
      meta: { outcome: "excluded", type, source: data.source },
    });
    return EXCLUDED_READING;
  }

  let written: WrittenReading | null;
  try {
    const tz = await resolveStoredTimezone(user.timezone);
    // A night is looked up and written under a lock, so in one transaction.
    written = isPapType(type)
      ? await prisma.$transaction((tx) => writeReading(tx, data, tz))
      : await writeReading(prisma, data, tz);
  } catch (err) {
    // `isP2002` rather than `instanceof Prisma.PrismaClientKnownRequestError`.
    // The helper's own docblock says why it exists: the structural check
    // survives client-bundling quirks, and the `instanceof` form does not —
    // when it misses, a duplicate escapes as an unhandled error and the caller
    // gets a 500 for a condition the route has always meant to answer with a
    // 409. A retry loop that meets a 500 keeps retrying.
    if (isP2002(err)) return DUPLICATE_READING;
    throw err;
  }
  if (!written) return DUPLICATE_READING;
  const measurement = written.row;

  await auditLog("measurement.create", {
    userId: user.id,
    ipAddress: writer.ipAddress,
    details: { type, measurementId: measurement.id },
  });

  annotate({
    action: {
      name: "measurement.create",
      entity_type: "measurement",
      entity_id: measurement.id,
    },
  });

  await afterReadingsCreated(user, [written], { symptomsPresent });
  return {
    row: measurement,
    replaced: written.replacedAt !== null,
    kept: written.kept ? [keptReading(0, measurement.type)] : [],
  };
}

/**
 * The work fresh hand-entered readings start, in the order both arms have
 * always run it: the cache, the reminder satisfaction, the arrival and
 * morning-refresh seams, the safety-floor check, and the shared rollup and
 * status tail.
 */
async function afterReadingsCreated(
  user: ReadingWriter["user"],
  written: readonly WrittenReading[],
  options: { symptomsPresent: boolean | undefined },
): Promise<void> {
  const rows: Measurement[] = written.map((w) => w.row);
  // Flush every cache that reflects this user's measurement set so the next
  // read paints the new rows. An interactive create hard-evicts, so the SWR
  // readers don't serve the pre-write body back to the user.
  invalidateUserMeasurements(user.id);

  // Eventful Vorsorge satisfaction. Resolve the user's reminders against the
  // just-landed readings now. Fire-and-forget.
  fireAndForget(() => enqueueReminderSatisfy(user.id), {
    action: "reminder.satisfy.enqueue",
  });

  // Feed the shared arrival seams only the rows the create returned. Both
  // callbacks are best-effort: arrival or morning-refresh infrastructure can
  // never turn a committed write into an error response.
  fireAndForget(
    () =>
      emitInsertedMeasurementArrivals(
        user.id,
        written.filter((w) => w.replacedAt === null).map((w) => w.row),
        "manual",
      ),
    { action: "arrival.emit" },
  );
  const sleepMeasuredAts = rows
    .filter((row) => row.type === "SLEEP_DURATION")
    .map((row) => row.measuredAt);
  if (sleepMeasuredAts.length > 0) {
    fireAndForget(() => maybeEnqueueMorningRefresh(user.id, sleepMeasuredAts), {
      action: "daily.morning_refresh.enqueue",
    });
  }

  // The absolute clinical safety-floor check on the just-written readings
  // (confirm-gated, module-gated, never diagnoses). The combined BP form
  // lands both arms in one request, so the BP floor sees a whole reading; a
  // single-entry POST carries one arm, so the BP floor only fires through the
  // combined form, while a lone glucose reading is evaluated here. The
  // transient `symptomsPresent` flag lifts a confirmed breach to the
  // symptom-coupled emergency copy. Fire-and-forget — a notification failure
  // never fails the write.
  fireAndForget(
    () =>
      runSafetyFloorCheck({
        userId: user.id,
        written: rows.map((r) => ({
          type: r.type,
          value: r.value,
          measuredAt: r.measuredAt,
          glucoseContext: r.glucoseContext,
        })),
        symptomsPresent: options.symptomsPresent,
        timezone: user.timezone ?? undefined,
      }),
    { action: "measurement.safety_floor.check" },
  );

  // The shared post-mutation tail: rollup recompute (collapsed per (type,
  // day)) + status-insight re-warm, both best-effort. One helper so a future
  // write surface cannot remember one leg and forget the other. Runs inline
  // so the next read of the comprehensive / analytics surface is correct
  // without waiting on pg-boss.
  await afterMeasurementMutation(
    user.id,
    written.flatMap(({ row, replacedAt }) => [
      { type: row.type, measuredAt: row.measuredAt },
      // A night sent again may sit in another UTC day than before.
      ...(replacedAt ? [{ type: row.type, measuredAt: replacedAt }] : []),
    ]),
    { source: "manual" },
  );
}
