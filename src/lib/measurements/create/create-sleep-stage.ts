/**
 * `POST /api/measurements` with a named `sleepStage`: one segment, stored as
 * the batch route stores a HealthKit sleep sample.
 *
 * The same three steps as the batch route, in the same order: a same-reading
 * row of the opposite source (MANUAL against APPLE_HEALTH) makes this one a
 * duplicate; otherwise `reconcileExternalMeasurement` settles both unique
 * identities at once, reporting an exact external-id match as a duplicate
 * and adopting a row that only shares the natural identity. So a bridge that
 * re-posts the same segment gets one row, whichever path it used first.
 *
 * `201` with the stored row when it was inserted, `200` when it was already
 * there (`duplicate`) or was corrected in place (`updated`). The row carries
 * a `status` saying which. A segment the person deleted in HealthLog answers
 * `410` (`measurement.deleted_in_healthlog`) and stays deleted; one the
 * phone reported deleted in Apple Health is written again.
 */
import { SYNC_EXCLUDED_REASON } from "@/lib/sync-exclusions/filter";
import type { z } from "zod/v4";

import { prisma } from "@/lib/db";
import { EXTERNAL_SOURCE } from "@/lib/measurements/external-source";
import { annotate } from "@/lib/logging/context";
import { fireAndForget } from "@/lib/logging/fire-and-forget";
import { auditLog } from "@/lib/auth/audit";
import { apiError, apiSuccess } from "@/lib/api-response";
import { deletedInHealthLogRefusal } from "@/lib/sync/tombstone-repost-response";
import {
  getUnitForType,
  outOfRangeMessage,
} from "@/lib/validations/measurement";
import { shapeMeasurementNotes } from "@/lib/crypto/note-cipher";
import {
  APPLE_HEALTH_MIRROR_INCLUDE,
  withAppleHealthMirror,
} from "@/lib/measurements/apple-health-mirror";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import { emitInsertedMeasurementArrivals } from "@/lib/arrivals/measurement-emit";
import { maybeEnqueueMorningRefresh } from "@/lib/daily/morning-refresh-trigger";
import { satisfyAfterEntry } from "@/lib/measurement-reminders/satisfy-due";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import {
  toSleepStageSegment,
  type sleepStageEntrySchema,
} from "@/lib/validations/sleep-stage-entry";
import { REPLACEMENT_REFUSED, ReplacementRefused } from "./create-readings";
import { writeOnlyAnswer } from "@/lib/measurements/write-only-answer";
import { reconcileExternalMeasurement } from "@/lib/measurements/reconcile-external-measurement";
import { MeasurementReconciliationError } from "@/lib/measurements/reconcile-contract";
import {
  MEASURED_AT_TOLERANCE_MS,
  isMergeableSource,
  isSameReadingAcrossSource,
  oppositeMergeSource,
} from "@/lib/measurements/cross-source-merge";
import type {
  MeasurementSource,
  MeasurementType,
} from "@/generated/prisma/client";

export async function createNamedSleepStage(
  args: {
    userId: string;
    scoped: boolean;
    /** The bridge token, set exactly when `scoped` (#1272). */
    ingestTokenId: string | null;
    ipAddress: string | null;
    /** Whether a stored segment may be corrected in place (`ReadingWriter`). */
    mayReplace: boolean;
  },
  entry: z.output<typeof sleepStageEntrySchema>,
): Promise<Response | typeof REPLACEMENT_REFUSED> {
  const { userId, scoped } = args;
  const segment = toSleepStageSegment(entry);
  // Under a scoped credential the source is resolved from the credential,
  // as on the other arms of this route: the route already refused any body
  // that named one.
  const source = (scoped ? EXTERNAL_SOURCE : entry.source) as MeasurementSource;
  const type: MeasurementType = "SLEEP_DURATION";

  // Cross-source same reading, exactly as the batch route decides it.
  if (isMergeableSource(source)) {
    const candidates = await prisma.measurement.findMany({
      where: {
        userId,
        deletedAt: null,
        type,
        source: oppositeMergeSource(source),
        measuredAt: {
          gte: new Date(segment.end.getTime() - MEASURED_AT_TOLERANCE_MS),
          lte: new Date(segment.end.getTime() + MEASURED_AT_TOLERANCE_MS),
        },
      },
      select: {
        id: true,
        type: true,
        source: true,
        value: true,
        measuredAt: true,
      },
    });
    const twin = candidates.find((candidate) =>
      isSameReadingAcrossSource(
        { type, source, value: segment.minutes, measuredAt: segment.end },
        candidate,
      ),
    );
    if (twin) {
      return namedSleepStageResponse(twin.id, "duplicate", {
        stage: segment.stage,
        source,
        crossSource: true,
      });
    }
  }

  const verdict = await prisma
    .$transaction(async (tx) => {
      const settled = await reconcileExternalMeasurement(
        tx,
        {
          userId,
          type,
          value: segment.minutes,
          unit: getUnitForType(type),
          source,
          measuredAt: segment.end,
          externalId: segment.externalId,
          externalSourceVersion: null,
          sleepStage: segment.stage,
          deviceType: entry.deviceType ?? null,
          // The token an EXTERNAL row came from (#1272).
          ...(scoped && args.ingestTokenId
            ? { ingestTokenId: args.ingestTokenId }
            : {}),
        },
        { exactExternalMatch: "duplicate" },
      );
      if (
        !args.mayReplace &&
        (settled.status === "updated" || settled.status === "resurrected")
      ) {
        throw new ReplacementRefused();
      }
      return settled;
    })
    .catch((err: unknown) => {
      if (err instanceof ReplacementRefused) return REPLACEMENT_REFUSED;
      throw err;
    });

  if ("refused" in verdict) return verdict;

  if (verdict.status === "failed") {
    throw new MeasurementReconciliationError(verdict);
  }
  // A segment the person deleted in HealthLog stays deleted: the single
  // route's answer to the refusal the batch route gives per entry.
  if (verdict.status === "duplicate" && verdict.tombstoned === true) {
    return deletedInHealthLogRefusal("measurement", verdict.row.id);
  }
  // A stage the person keeps out of the source's sync: final, like a
  // reading deleted in HealthLog (410), so the app stops sending it.
  if (verdict.status === "excluded") {
    return apiError("This reading is kept out of the sync", 410, {
      errorCode: "measurement.excluded",
      reason: SYNC_EXCLUDED_REASON,
    });
  }
  if (verdict.status === "rejected_range") {
    // The schema applies the same band, so this is the two gates disagreeing.
    return apiError(outOfRangeMessage("SLEEP_DURATION"), 422, {
      errorCode: "measurement.create.invalid",
    });
  }

  const status =
    verdict.status === "inserted"
      ? "inserted"
      : verdict.status === "duplicate"
        ? "duplicate"
        : "updated";

  if (status !== "duplicate") {
    await auditLog("measurement.create", {
      userId,
      ipAddress: args.ipAddress,
      details: {
        type,
        measurementId: verdict.row.id,
        sleepStage: segment.stage,
        status,
      },
    });
    invalidateUserMeasurements(userId);
    await satisfyAfterEntry(userId);
    if (status === "inserted") {
      fireAndForget(
        () => emitInsertedMeasurementArrivals(userId, [verdict.row], "manual"),
        { action: "arrival.emit" },
      );
      fireAndForget(() => maybeEnqueueMorningRefresh(userId, [segment.end]), {
        action: "daily.morning_refresh.enqueue",
      });
    }
    await afterMeasurementMutation(
      userId,
      [{ type, measuredAt: segment.end }, ...(verdict.dirtyIdentities ?? [])],
      { source: "manual" },
    );
  }

  return namedSleepStageResponse(
    verdict.row.id,
    status,
    { stage: segment.stage, source, crossSource: false },
    // A stored segment can carry the person's note or an edited length.
    scoped && status !== "inserted"
      ? {
          value: segment.minutes,
          measuredAt: segment.end,
          deviceType: entry.deviceType,
          sleepStage: segment.stage,
          externalId: entry.externalId ?? null,
        }
      : null,
  );
}

async function namedSleepStageResponse(
  id: string,
  status: "inserted" | "updated" | "duplicate",
  meta: { stage: string; source: string; crossSource: boolean },
  /** What a write-only token sent, when it may not be shown the row. */
  sent:
    | (Parameters<typeof writeOnlyAnswer>[1] & {
        sleepStage: string;
        externalId: string | null;
      })
    | null = null,
): Promise<Response> {
  annotate({
    action: {
      name: "measurement.create.sleep-stage",
      entity_type: "measurement",
      entity_id: id,
    },
    meta: {
      status,
      source: meta.source,
      cross_source_merge: meta.crossSource,
    },
  });
  const row = await prisma.measurement.findUniqueOrThrow({
    where: { id },
    include: APPLE_HEALTH_MIRROR_INCLUDE,
  });
  if (sent) {
    return apiSuccess({
      ...writeOnlyAnswer(row, sent),
      sleepStage: sent.sleepStage,
      externalId: sent.externalId,
      status,
    });
  }
  return apiSuccess(
    { ...withAppleHealthMirror(shapeMeasurementNotes(row)), status },
    status === "inserted" ? 201 : 200,
  );
}
