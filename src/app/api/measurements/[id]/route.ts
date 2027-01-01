import { movePapNight } from "@/lib/sleep/pap-night-store";
import { isPapType } from "@/lib/sleep/pap-nights";
import { resolveStoredTimezone } from "@/lib/tz/resolver";
import { prisma } from "@/lib/db";
import { personDeletion } from "@/lib/sync/tombstone-repost";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { yieldDeletedReading } from "@/lib/measurements/yield-deleted-reading";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { isHiddenMeasurement } from "@/lib/measurements/computed-readiness";
import { actingHiddenMeasurements } from "@/lib/sharing/acting-domains";
import { overwriteDetails } from "@/lib/sharing/audit-details";
import {
  apiSuccess,
  apiError,
  getClientIp,
  returnAllZodIssues,
  sanitiseZodIssues,
} from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import {
  ROUTE_OWNED_MEASUREMENT_TYPES,
  updateMeasurementSchema,
  USER_CORRECTABLE_MEASUREMENT_SOURCES,
  validateMeasurementRange,
} from "@/lib/validations/measurement";
import { encryptNote, shapeMeasurementNotes } from "@/lib/crypto/note-cipher";
import {
  APPLE_HEALTH_MIRROR_INCLUDE,
  withAppleHealthMirror,
} from "@/lib/measurements/apple-health-mirror";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import { OPENSCALE_ID_PREFIX } from "@/lib/import/openscale-reading";
import { EXTERNAL_SOURCE } from "@/lib/measurements/external-source";
import { bloodPressureSiblings } from "@/lib/measurements/blood-pressure-reading";
import {
  Prisma,
  type Measurement,
  type MeasurementType,
} from "@/generated/prisma/client";
import { NextRequest } from "next/server";
import { z } from "zod";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

type RouteParams = { params: Promise<{ id: string }> };

export const GET = apiHandler(
  async (_request: NextRequest, { params }: RouteParams) => {
    const { user, grantId } = await requireRecordAuth("read", "measurements");

    const { id } = await params;

    // v1.7.0 — filter `deletedAt: null` so a soft-deleted (tombstoned)
    // row 404s on a direct GET, matching the list / analytics / rollup
    // read invariant. `findFirst` (not `findUnique`) because `deletedAt`
    // is not part of a unique index.
    const measurement = await prisma.measurement.findFirst({
      where: { id, deletedAt: null },
      include: APPLE_HEALTH_MIRROR_INCLUDE,
    });

    // A row the grant does not open is not found either: a refusal would say
    // that the row exists. PUT and DELETE need no such line, because a MANAGE
    // grant always covers the whole record.
    if (
      !measurement ||
      measurement.userId !== user.id ||
      isHiddenMeasurement(
        measurement,
        await actingHiddenMeasurements(prisma, grantId),
      )
    ) {
      return apiError("Measurement not found", 404);
    }

    annotate({
      action: {
        name: "measurement.get",
        entity_type: "measurement",
        entity_id: id,
      },
    });

    return apiSuccess(
      withAppleHealthMirror(shapeMeasurementNotes(measurement)),
    );
  },
);

export const PUT = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    // v1.37.0 — MANAGE. Correcting somebody else's reading is management of
    // their record, not a contribution to it, and the previous value is gone
    // the moment this lands: the audit row below carries it.
    const { user } = await requireRecordAuth("manage", "measurements");

    const { id } = await params;

    // v1.7.0 — refuse to resurrect-edit a tombstoned row. The
    // `deletedAt: null` filter makes a soft-deleted measurement 404 on
    // PUT rather than letting an `update` re-write a still-tombstoned row.
    const existing = await prisma.measurement.findFirst({
      where: { id, deletedAt: null },
    });

    if (!existing || existing.userId !== user.id) {
      return apiError("Measurement not found", 404);
    }

    // v1.4.43 — measurement edit hot path; multi-issue 422 +
    // audit breadcrumb keyed `measurements.update.validation-failed`.
    const parsed = await parseJsonBody(request, updateMeasurementSchema, {
      maxBytes: 64 * 1024,
      action: "measurements.update.validation-failed",
      countIssues: true,
      meta: { measurement_id: id },
      onInvalid: (error) => {
        // v1.4.49 — strip `message` from the audit-ledger row; the
        // update schema carries free-text `notes`.
        const auditIssues = sanitiseZodIssues(error.issues, {
          stripValuesFromMessage: true,
        });
        // Through `auditLog()`, the only writer that stamps `actorUserId`: without
        // it a manager's malformed payload reads as the owner's own.
        fireAndForget(
          () =>
            auditLog("measurements.update.validation-failed", {
              userId: user.id,
              details: {
                issues: auditIssues,
                measurementId: id,
              },
            }),
          { action: "audit.log.write" },
        );
      },
    });
    if (!parsed.ok) return parsed.error;

    const data = parsed.data;

    // v1.27.5 (di-001) — the edit path was the ONE write surface that skipped
    // the per-type plausibility bands: every other producer (POST, batch,
    // CSV import, Apple export, Telegram, MCP) enforces `VALUE_RANGES`, so an
    // implausible edited value flowed unchecked into rollups, the health
    // score, the BP gates and the Coach snapshot.
    if (data.value !== undefined && data.value !== existing.value) {
      const refused = refuseValueEdit(existing, data.value, id);
      if (refused) return refused;
    }

    // #1407 — a meal context belongs to a blood glucose reading only. Any
    // source may correct it, like the note: the context is the person's
    // account of when they measured, not the provider's number.
    if (
      data.glucoseContext !== undefined &&
      existing.type !== "BLOOD_GLUCOSE"
    ) {
      annotate({
        action: { name: "measurements.update.validation-failed" },
        meta: { measurement_id: id, reason: "glucose_context_not_glucose" },
      });
      return apiError(
        "A meal context can only be set on a blood glucose reading",
        422,
        { errorCode: "measurement.update.glucose_context_not_glucose" },
      );
    }

    // The person's own night rating has its own writer, which keys the row on
    // the night and stores a whole level (`src/lib/sleep/rating.ts`). An edit
    // here may pick another level; it may not land between two, and it may
    // not move the rating to another instant, which would leave the row
    // keyed on one night and shown on another. Rating another night is
    // `PUT /api/sleep/rating`.
    if (
      ROUTE_OWNED_MEASUREMENT_TYPES.has(existing.type) &&
      ((data.value !== undefined && !Number.isInteger(data.value)) ||
        (data.measuredAt !== undefined &&
          data.measuredAt.getTime() !== existing.measuredAt.getTime()))
    ) {
      annotate({
        action: { name: "measurements.update.validation-failed" },
        meta: { measurement_id: id, reason: "night_rating" },
      });
      return apiError(
        "A night rating takes a whole level and stays on its night",
        422,
        { errorCode: "measurement.update.night_rating" },
      );
    }

    let edited;
    try {
      edited = await writeEdit(existing, data, user.timezone);
      if (!edited) return duplicateTimestamp();
    } catch (err) {
      // v1.4.28 — re-pointing `measuredAt` onto an existing
      // `(userId, type, measuredAt, source, sleepStage)` tuple raises
      // `P2002`. Mirror the POST handler's catch so the row-edit Sheet
      // surfaces a clean 409 with a translatable `errorCode` instead of
      // the bare 500 the UI used to render as the generic save-error
      // toast.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        return duplicateTimestamp();
      }
      throw err;
    }
    const { measurement, moved } = edited;

    await auditLog("measurement.update", {
      userId: user.id,
      ipAddress: getClientIp(request),
      // The overwritten scalars. Without them the owner's feed says a
      // reading changed and cannot say from what. The note is named and never
      // quoted: it is encrypted on the row and copying it here would make the
      // audit table a second store for it.
      details: {
        measurementId: id,
        ...(moved.length > 0 ? { readingRows: moved.length } : {}),
        ...overwriteDetails({
          before: {
            value: existing.value,
            measuredAt: existing.measuredAt,
            glucoseContext: existing.glucoseContext,
          },
          after: {
            value: measurement.value,
            measuredAt: measurement.measuredAt,
            glucoseContext: measurement.glucoseContext,
          },
          redacted: data.notes !== undefined ? ["notes"] : [],
        }),
      },
    });

    annotate({
      action: {
        name: "measurement.update",
        entity_type: "measurement",
        entity_id: id,
      },
    });

    // v1.4.34 — bust per-user analytics + achievements + workouts
    // caches so subsequent reads reflect the edited row. Interactive
    // edit — hard-evict so the SWR readers don't serve the pre-edit body.
    invalidateUserMeasurements(user.id);

    // v1.37.19 — shared post-mutation tail. Both the OLD and the
    // NEW identity ride the list: an edit can move the row across day
    // boundaries or re-type it, and the helper collapses identical
    // (type, day) pairs so the common in-place edit fires once.
    await afterMeasurementMutation(
      user.id,
      [
        { type: measurement.type, measuredAt: measurement.measuredAt },
        { type: existing.type, measuredAt: existing.measuredAt },
        ...moved.flatMap(({ type, measuredAt }) => [
          { type, measuredAt },
          { type, measuredAt: measurement.measuredAt },
        ]),
      ],
      { source: "manual" },
    );

    return apiSuccess(
      withAppleHealthMirror(shapeMeasurementNotes(measurement)),
    );
  },
);

export const DELETE = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    // v1.37.0 — MANAGE. The row tombstones and `measurements/restore` puts it
    // back, so the destruction is reversible by the owner and by whoever did
    // it; the audit row already names the reading and its type.
    const { user } = await requireRecordAuth("manage", "measurements");

    const { id } = await params;

    const existing = await prisma.measurement.findUnique({
      where: { id },
    });

    if (!existing || existing.userId !== user.id) {
      return apiError("Measurement not found", 404);
    }

    // v1.7.0 — soft-delete instead of a hard `delete`. Setting `deletedAt`
    // (+ bumping `syncVersion`) leaves the row in place so the
    // `/api/sync/changes` delta feed can surface it as a tombstone to
    // paired clients that were offline at delete time. Every list /
    // analytics / rollup read already filters `deletedAt: null`
    // (see `measurements/route.ts:100`), so the row is invisible to
    // normal reads from this point on. A row that is already tombstoned
    // re-bumps `syncVersion` harmlessly (idempotent re-delete).
    //
    // A systolic or diastolic takes the rest of its reading with it (the
    // other half and the cuff's pulse, `bloodPressureSiblings`), in the same
    // transaction and with the same `deletedAt`, which is how the restore
    // route knows to bring them back together. Each sibling bumps its own
    // `syncVersion`, so a paired client sees every row's tombstone.
    // The person's deletion: no sync writes the reading back.
    const deletion = personDeletion();
    const siblings = await prisma.$transaction(async (tx) => {
      const found = await bloodPressureSiblings(
        tx,
        user.id,
        [existing],
        "live",
      );
      await tx.measurement.update({
        where: { id },
        data: { ...deletion, syncVersion: { increment: 1 } },
      });
      if (found.length > 0) {
        await tx.measurement.updateMany({
          where: {
            id: { in: found.map((s) => s.id) },
            userId: user.id,
            deletedAt: null,
          },
          data: { ...deletion, syncVersion: { increment: 1 } },
        });
      }
      return found;
    });

    await auditLog("measurement.delete", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: {
        measurementId: id,
        type: existing.type,
        readingRows: siblings.length,
      },
    });

    annotate({
      action: {
        name: "measurement.delete",
        entity_type: "measurement",
        entity_id: id,
      },
    });

    // v1.4.34 — bust per-user analytics + achievements + workouts
    // caches so subsequent reads reflect the deletion. Interactive
    // delete — hard-evict so the SWR readers don't serve the pre-delete
    // body.
    invalidateUserMeasurements(user.id);

    // v1.37.19 — shared post-mutation tail (the recompute drops
    // the rollup row when the day's measurement count goes to zero).
    await afterMeasurementMutation(
      user.id,
      [
        { type: existing.type, measuredAt: existing.measuredAt },
        ...siblings.map((s) => ({ type: s.type, measuredAt: s.measuredAt })),
      ],
      { source: "manual" },
    );

    return apiSuccess({ deleted: true });
  },
);

function duplicateTimestamp(): Response {
  return apiError("A measurement with this timestamp already exists", 409, {
    errorCode: "measurement.duplicate_timestamp",
  });
}

/**
 * Write the edited fields; null when a sleep apnea figure was moved to a
 * night that has a value. A new time on a systolic or a diastolic moves the
 * rest of its reading too (`moved`), as a deletion takes it along: the rows
 * are one reading only as long as they share their instant.
 */
async function writeEdit(
  existing: Measurement,
  data: z.infer<typeof updateMeasurementSchema>,
  storedTimezone: string | null,
) {
  const updateRow = (
    client: Prisma.TransactionClient,
    night: Prisma.MeasurementUpdateInput = {},
  ) =>
    client.measurement.update({
      where: { id: existing.id },
      data: {
        ...(data.value !== undefined && { value: data.value }),
        ...(data.measuredAt !== undefined && { measuredAt: data.measuredAt }),
        ...night,
        ...(data.glucoseContext !== undefined && {
          glucoseContext: data.glucoseContext,
        }),
        // Write the note to the encrypted column; null the legacy plaintext
        // column. An explicit `null` clears the note.
        ...(data.notes !== undefined && {
          notes: null,
          notesEncrypted: encryptNote(data.notes),
        }),
        // Paired clients use the version for last-writer-wins. An edit that
        // changes nothing keeps it (the 0412 row trigger).
        syncVersion: { increment: 1 },
      },
      include: APPLE_HEALTH_MIRROR_INCLUDE,
    });
  const mark = correctedMark(existing, data);
  if (!isPapType(existing.type)) {
    const { measuredAt } = data;
    if (!measuredAt || measuredAt.getTime() === existing.measuredAt.getTime()) {
      return { measurement: await updateRow(prisma, mark), moved: [] };
    }
    return prisma.$transaction(async (tx) => {
      const moved = await lockedSiblings(tx, existing);
      for (const { type } of [existing, ...moved]) {
        await yieldDeletedReading(tx, {
          userId: existing.userId,
          type,
          source: existing.source,
          sleepStage: existing.sleepStage,
          measuredAt,
        });
      }
      if (moved.length > 0) {
        await tx.measurement.updateMany({
          where: { id: { in: moved.map((row) => row.id) }, deletedAt: null },
          data: { measuredAt, syncVersion: { increment: 1 } },
        });
      }
      return { measurement: await updateRow(tx, mark), moved };
    });
  }
  const tz = await resolveStoredTimezone(storedTimezone);
  return prisma.$transaction(async (tx) => {
    const night = await papNightColumns(tx, existing, data, tz);
    return night === "taken"
      ? null
      : { measurement: await updateRow(tx, night), moved: [] };
  });
}

/**
 * The live rows that move with `existing`. The whole reading is locked in one
 * order first: a client that corrects both halves sends two edits at once,
 * and each of them moves both rows.
 */
async function lockedSiblings(
  tx: Prisma.TransactionClient,
  existing: Measurement,
) {
  const found = await bloodPressureSiblings(
    tx,
    existing.userId,
    [existing],
    "live",
  );
  if (found.length === 0) return found;
  const ids = [existing.id, ...found.map((row) => row.id)];
  await tx.$queryRaw`SELECT id FROM measurements WHERE id = ANY(${ids}) ORDER BY id FOR UPDATE`;
  return found;
}

/**
 * openScale sends a weigh-in again on every full sync. One the person set
 * right by hand is marked, so the webhook leaves it alone (`verdictOf` in
 * `src/lib/ingest/openscale/write.ts`).
 */
function correctedMark(
  existing: Measurement,
  edit: { value?: number; measuredAt?: Date },
): Prisma.MeasurementUpdateInput {
  const corrected =
    (edit.value !== undefined && edit.value !== existing.value) ||
    (edit.measuredAt !== undefined &&
      edit.measuredAt.getTime() !== existing.measuredAt.getTime());
  return corrected &&
    existing.source === EXTERNAL_SOURCE &&
    existing.externalId?.startsWith(OPENSCALE_ID_PREFIX)
    ? { recordingMethod: "MANUAL" }
    : {};
}

/**
 * What an edit of a sleep apnea figure writes beyond the edited fields: the
 * night it moves to, and, on a row a script or a file wrote, that a person
 * has set it by hand. A script that sends the night again leaves such a row
 * alone (`writePapNight`). "taken" when the target night has a value.
 */
async function papNightColumns(
  tx: Prisma.TransactionClient,
  existing: Measurement,
  edit: { value?: number; measuredAt?: Date },
  tz: string,
): Promise<Prisma.MeasurementUpdateInput | "taken"> {
  const moved =
    edit.measuredAt !== undefined &&
    edit.measuredAt.getTime() !== existing.measuredAt.getTime();
  const night = moved
    ? await movePapNight(tx, existing, edit.measuredAt!, tz)
    : {};
  if (night === "taken") return night;
  const corrected =
    moved || (edit.value !== undefined && edit.value !== existing.value);
  return corrected && existing.source !== "MANUAL"
    ? { ...night, recordingMethod: "MANUAL" }
    : night;
}

/**
 * Whether a changed value may be written over `existing`, as the refusal to
 * answer when it may not; null when it may.
 */
function refuseValueEdit(
  existing: { source: string; type: MeasurementType },
  value: number,
  id: string,
): Response | null {
  // Server-owned rows first: a value attributed to a connector / import /
  // computed engine is the provider's reading — editing the number would
  // forge a source-attributed row the server never received. Timestamp
  // and note edits stay allowed — annotating a Withings reading is
  // legitimate.
  //
  // v1.38.x — gated on `USER_CORRECTABLE_MEASUREMENT_SOURCES` rather than
  // the write-side `WRITABLE_MEASUREMENT_SOURCES` the two once shared,
  // because `EXTERNAL` separates the questions. A client may not NAME that
  // source (it is resolved from the ingest credential, and the write
  // allowlist is published as `ingest.writeAllowlist`), but the hardware
  // behind the token is the user's own scale, so the rationale above —
  // "the value is the provider's" — does not reach it. Locking those rows
  // would also break the correctability the settings card and the Home
  // Assistant guide promise. This is the only site that reads the wider
  // set; re-merging the two constants silently value-locks bridge rows.
  if (
    !(USER_CORRECTABLE_MEASUREMENT_SOURCES as readonly string[]).includes(
      existing.source,
    )
  ) {
    annotate({
      action: { name: "measurements.update.server-owned-source" },
      meta: { measurement_id: id, source: existing.source },
    });
    return apiError("Values from a connected source cannot be edited", 409, {
      errorCode: "measurement.update.server_owned_source",
    });
  }

  // Range check against the row's OWN type (the edit body carries no
  // type). Returned through the standard multi-issue 422 envelope so the
  // edit sheet renders it like any other field error.
  const rangeCheck = z
    .object({
      value: z.number().superRefine((value, ctx) => {
        const rangeError = validateMeasurementRange(existing.type, value);
        if (rangeError) {
          ctx.addIssue({ code: "custom", message: rangeError });
        }
      }),
    })
    .safeParse({ value: value });
  if (!rangeCheck.success) {
    annotate({
      action: { name: "measurements.update.validation-failed" },
      meta: {
        issue_count: rangeCheck.error.issues.length,
        measurement_id: id,
        reason: "value_out_of_range",
      },
    });
    return returnAllZodIssues(rangeCheck.error, 422);
  }
  return null;
}
