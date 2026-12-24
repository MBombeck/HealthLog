/**
 * What a re-sent sample adds to the row it duplicates.
 *
 * The reading itself never changes: the entry stays a `duplicate`. But an app
 * that has learned to name the app and device behind a sample, how it came
 * about, or a glucose reading's meal time meets rows stored before it did.
 * Each such column is filled where it is empty, never replaced, and a row
 * deleted in HealthLog is left alone.
 *
 * The origin and the method say nothing about the value, so the row's sync
 * version stays, as on the Health Connect path. The meal context changes what
 * the reading states, so it raises the version, and it is only written to a
 * row nobody has touched since it arrived (version 1): a person who cleared
 * the context meant it.
 */
import type {
  Prisma,
  PrismaClient,
  RecordingMethod,
} from "@/generated/prisma/client";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import {
  externalKeyOf,
  type StoredSampleIdentity,
} from "@/lib/measurements/batch-stored-rows";
import {
  fillRecordingMethods,
  OriginCompletions,
} from "@/lib/measurements/origin-completions";
import { completedAppleHealthOrigin } from "@/lib/measurements/reading-origin";

import {
  isStatsExternalId,
  type EntryResult,
  type PreparedEntry,
} from "./entries";

/** Fill the rows behind this batch's duplicates; whether a context landed. */
export async function completeDuplicates(
  db: Pick<PrismaClient, "$transaction">,
  userId: string,
  prepared: readonly PreparedEntry[],
  results: readonly EntryResult[],
  stored: ReadonlyMap<string, StoredSampleIdentity>,
): Promise<{ contextsFilled: number }> {
  const origins = new OriginCompletions(completedAppleHealthOrigin);
  const methods: Array<{ id: string; method: RecordingMethod }> = [];
  const contexts: string[] = [];
  for (const { index, row } of prepared) {
    if (results[index]?.status !== "duplicate") continue;
    if (isStatsExternalId(row.externalId)) continue;
    const prior = stored.get(
      externalKeyOf(row.type, row.source, row.externalId),
    );
    if (!prior || prior.deleted) continue;
    if (row.source === "APPLE_HEALTH") {
      origins.add(
        prior.id,
        prior.externalSourceVersion,
        row.externalSourceVersion,
      );
      if (row.recordingMethod && prior.recordingMethod === null) {
        methods.push({ id: prior.id, method: row.recordingMethod });
      }
    }
    if (
      row.glucoseContext &&
      prior.glucoseContext === null &&
      prior.syncVersion === 1 &&
      // Another bridge's row stays that bridge's.
      prior.ingestTokenId === (row.ingestTokenId ?? null)
    ) {
      contexts.push(prior.id);
    }
  }
  await origins.write(({ where, data }) =>
    underMeasurementLock(db, userId, (tx) =>
      tx.measurement.updateMany({ where: { ...where, deletedAt: null }, data }),
    ),
  );
  if (methods.length > 0) {
    await underMeasurementLock(db, userId, (tx) =>
      fillRecordingMethods(tx, methods),
    );
  }
  if (contexts.length === 0) return { contextsFilled: 0 };
  const filled = await underMeasurementLock(db, userId, (tx) =>
    tx.measurement.updateMany({
      where: {
        id: { in: contexts },
        glucoseContext: null,
        syncVersion: 1,
        deletedAt: null,
      } satisfies Prisma.MeasurementWhereInput,
      data: { glucoseContext: "POSTPRANDIAL", syncVersion: { increment: 1 } },
    }),
  );
  return { contextsFilled: filled.count };
}
