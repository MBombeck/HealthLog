/**
 * The write of a planned workout batch, in one transaction: the manual
 * corrections, the new workouts, then their tracks and series and the
 * enrichments. Statuses are settled from what actually landed.
 */
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { lockPersonalRecordsForUser } from "@/lib/personal-records/pr-detection-worker";
import { UNWRITABLE_REASON } from "@/lib/prisma-errors";
import { storedOrRefused } from "@/lib/stored-or-refused";
import { encryptRouteGeometry } from "@/lib/workouts/route-geometry-cipher";
import { routeClimbM } from "@/lib/workouts/route-climb";
import { workoutSessionKey } from "@/lib/measurements/pick-canonical-workout-rows";
import {
  exportRowsOf,
  foldExportCopiesInto,
  healthKitRowOf,
  isHealthKitWorkout,
  readAppleHealthSessionRows,
} from "@/lib/workouts/export-healthkit-twins";

import type { EntryResult, PreparedWorkout } from "./entries";
import { MANUAL_OVERWRITE_FIELDS, type WritePlan } from "./plan";

const CHUNK = 100;

type Tx = Prisma.TransactionClient;

/** What the write reports back for the counters and the arrivals. */
export interface WriteOutcome {
  insertedCount: number;
  enrichedCount: number;
  updatedCount: number;
  /** Planned entries that ended as duplicates once the write had run. */
  duplicates: number;
  insertedIdByIndex: Map<number, string>;
  /** Workout ids of the manual edits this request actually wrote. */
  overwrittenIdByIndex: Map<number, string>;
  /**
   * Inserted HealthKit workouts an Apple Health export had already stored:
   * the export row folded into the new one (#1414). The session arrived
   * when the export stored it, so these raise no arrival.
   */
  foldedExportIndices: Set<number>;
}

export async function writeWorkoutPlan(
  userId: string,
  plan: WritePlan,
  results: EntryResult[],
): Promise<WriteOutcome> {
  const { toInsert, toEnrich, toOverwrite } = plan;
  const outcome: WriteOutcome = {
    insertedCount: 0,
    enrichedCount: 0,
    updatedCount: 0,
    duplicates: 0,
    insertedIdByIndex: new Map<number, string>(),
    overwrittenIdByIndex: new Map<number, string>(),
    foldedExportIndices: new Set<number>(),
  };
  if (!(toInsert.length > 0 || toEnrich.length > 0 || toOverwrite.length > 0)) {
    return outcome;
  }

  const landed = nothingLanded();
  /** Batch indices the database refused: a manual edit, or anything else. */
  const refused = new Set<number>();
  const refusedEdits = new Set<number>();
  await prisma.$transaction(async (tx) => {
    if (await writeTogether(tx, userId, plan, landed)) return;
    // The database refused one of them: each is written by itself, in the
    // same transaction, so only that one is left out.
    for (const { index, alone } of eachAlone(plan)) {
      if (await writeTogether(tx, userId, alone, landed)) continue;
      (alone.toOverwrite.length > 0 ? refusedEdits : refused).add(index);
    }
  });
  const {
    insertedIdByIndex,
    seriesLanded,
    routesLanded,
    figuresLanded,
    zonesLanded,
    overwritten,
  } = landed;
  outcome.insertedIdByIndex = insertedIdByIndex;
  outcome.foldedExportIndices = landed.foldedExportIndices;

  outcome.insertedCount = insertedIdByIndex.size;
  for (const p of toInsert) {
    if (refused.has(p.index)) {
      results[p.index] = {
        index: p.index,
        status: "skipped",
        reason: UNWRITABLE_REASON,
      };
    } else if (insertedIdByIndex.has(p.index)) {
      results[p.index] = { index: p.index, status: "inserted" };
    } else {
      results[p.index] = { index: p.index, status: "duplicate" };
      outcome.duplicates += 1;
    }
  }

  // What a stored workout gained: a part it lacked, a manual edit, or both
  // from one entry, which is answered and counted once. No row was inserted,
  // so it is still a duplicate for the top-level counters. When only one of
  // the two landed, the status names it and the reason says the other was
  // refused.
  const attached = new Set<number>();
  for (const e of toEnrich) {
    if (
      seriesLanded.has(e.workoutId) ||
      routesLanded.has(e.workoutId) ||
      figuresLanded.has(e.workoutId) ||
      zonesLanded.has(e.workoutId)
    ) {
      attached.add(e.index);
    }
  }
  for (const o of toOverwrite) {
    if (overwritten.has(o.index)) {
      outcome.overwrittenIdByIndex.set(o.index, o.workoutId);
    }
  }
  for (const index of new Set(
    [...toEnrich, ...toOverwrite].map((change) => change.index),
  )) {
    const left = refused.has(index) || refusedEdits.has(index);
    const status = overwritten.has(index)
      ? "updated"
      : attached.has(index)
        ? "enriched"
        : left
          ? "skipped"
          : "duplicate";
    results[index] = {
      index,
      status,
      ...(left && { reason: UNWRITABLE_REASON }),
    };
    if (status === "updated") outcome.updatedCount += 1;
    if (status === "enriched") outcome.enrichedCount += 1;
    if (status !== "skipped") outcome.duplicates += 1;
  }
  return outcome;
}

/** What a write of the plan, or of a part of it, actually put down. */
interface Landed {
  insertedIdByIndex: Map<number, string>;
  /** Workout ids whose series row this request actually wrote. */
  seriesLanded: Set<string>;
  /** Workout ids whose track row this request actually wrote. */
  routesLanded: Set<string>;
  /** Workout ids whose performance figures this request actually merged. */
  figuresLanded: Set<string>;
  /** Workout ids whose Apple zones this request actually wrote. */
  zonesLanded: Set<string>;
  /** Batch indices whose manual edit this request actually wrote. */
  overwritten: Set<number>;
  foldedExportIndices: Set<number>;
}

function nothingLanded(): Landed {
  return {
    insertedIdByIndex: new Map(),
    seriesLanded: new Set(),
    routesLanded: new Set(),
    figuresLanded: new Set(),
    zonesLanded: new Set(),
    overwritten: new Set(),
    foldedExportIndices: new Set(),
  };
}

/** The plan as plans of one entry each. */
function eachAlone(
  plan: WritePlan,
): Array<{ index: number; alone: WritePlan }> {
  const none = { ...plan, toInsert: [], toEnrich: [], toOverwrite: [] };
  return [
    ...plan.toOverwrite.map((o) => ({
      index: o.index,
      alone: { ...none, toOverwrite: [o] },
    })),
    ...plan.toInsert.map((p) => ({
      index: p.index,
      alone: { ...none, toInsert: [p] },
    })),
    ...plan.toEnrich.map((e) => ({
      index: e.index,
      alone: { ...none, toEnrich: [e] },
    })),
  ];
}

/**
 * Write these entries in one go and note what landed. False, with nothing
 * written, when the database refused one of them (`storedOrRefused`).
 */
async function writeTogether(
  tx: Tx,
  userId: string,
  plan: WritePlan,
  landed: Landed,
): Promise<boolean> {
  const { toInsert, toEnrich, toOverwrite } = plan;
  const now = nothingLanded();
  const { insertedIdByIndex, routesLanded } = now;
  const stored = await storedOrRefused(tx, async () => {
    await overwriteManualWorkouts(tx, userId, toOverwrite, now.overwritten);
    await insertWorkouts(tx, toInsert, insertedIdByIndex);
    await insertChildren(tx, plan, insertedIdByIndex, now);
    await fillClimbFromAttachedRoutes(tx, userId, toEnrich, routesLanded);
    await mergePerformanceFigures(tx, userId, toEnrich, now.figuresLanded);
    await attachZones(tx, userId, toEnrich, now.zonesLanded);
    await foldExportCopiesIntoInserted(
      tx,
      userId,
      toInsert,
      insertedIdByIndex,
      now.foldedExportIndices,
    );
  });
  if (!stored) return false;
  for (const [index, id] of insertedIdByIndex) {
    landed.insertedIdByIndex.set(index, id);
  }
  for (const id of now.seriesLanded) landed.seriesLanded.add(id);
  for (const id of routesLanded) landed.routesLanded.add(id);
  for (const id of now.figuresLanded) landed.figuresLanded.add(id);
  for (const id of now.zonesLanded) landed.zonesLanded.add(id);
  for (const index of now.overwritten) landed.overwritten.add(index);
  for (const i of now.foldedExportIndices) landed.foldedExportIndices.add(i);
  return true;
}

/**
 * A HealthKit workout this request inserted whose session an Apple Health
 * export had already stored takes the export row over: the export's data
 * fills what the new row leaves empty, its track, series and insight move
 * when the new row has none, its personal records follow, and the export
 * row goes (`foldExportCopiesInto`). The HealthKit UUID stays the identity,
 * so a deletion the phone reports later still finds the workout. After the
 * children, so a track or series this entry carried is the one kept.
 */
async function foldExportCopiesIntoInserted(
  tx: Tx,
  userId: string,
  toInsert: readonly PreparedWorkout[],
  insertedIdByIndex: ReadonlyMap<number, string>,
  folded: Set<number>,
): Promise<void> {
  const inserted = toInsert.filter(
    (p) =>
      insertedIdByIndex.has(p.index) &&
      isHealthKitWorkout({
        source: p.row.source ?? "MANUAL",
        externalId: p.row.externalId,
      }),
  );
  if (inserted.length === 0) return;
  const sessionOf = (p: PreparedWorkout) => ({
    source: p.row.source ?? ("MANUAL" as const),
    sportType: p.row.sportType,
    startedAt: p.row.startedAt as Date,
    durationSec: p.row.durationSec,
    metadata: p.row.metadata,
  });
  const stored = await readAppleHealthSessionRows(
    tx,
    userId,
    inserted.map(sessionOf),
  );
  let locked = false;
  for (const p of inserted) {
    const group = stored.get(workoutSessionKey(sessionOf(p)) ?? "");
    const copies = exportRowsOf(group);
    // The oldest HealthKit row of the session, as the export importer and
    // migration 0562 choose it: this one, unless the phone stored the
    // session earlier under another UUID.
    const kept = healthKitRowOf(group);
    if (!kept || copies.length === 0) continue;
    if (!locked) {
      // The copies' personal records are re-pointed; the detector must not
      // write one against a copy in the meantime.
      await lockPersonalRecordsForUser(tx, userId);
      locked = true;
    }
    await foldExportCopiesInto(tx, userId, kept, copies);
    folded.add(p.index);
    // Spent: a second HealthKit row of the session in this batch finds no
    // copy left.
    stored.set(workoutSessionKey(sessionOf(p)) ?? "", [kept]);
  }
}

/**
 * A hand-entered workout sent again with other values. Columns are copied
 * one by one from the validated entry; the records the old values set go
 * with them and the detection pass re-derives the honest best, as the
 * DELETE does.
 */
async function overwriteManualWorkouts(
  tx: Tx,
  userId: string,
  toOverwrite: WritePlan["toOverwrite"],
  overwritten: Set<number>,
): Promise<void> {
  if (toOverwrite.length > 0) {
    await lockPersonalRecordsForUser(tx, userId);
  }
  for (const o of toOverwrite) {
    const data: Prisma.WorkoutUpdateManyMutationInput = {};
    for (const field of MANUAL_OVERWRITE_FIELDS) {
      if (field in o.changes) {
        (data as Record<string, unknown>)[field] = o.changes[field];
      }
    }
    const written = await tx.workout.updateMany({
      where: { id: o.workoutId, userId, source: "MANUAL" },
      data,
    });
    if (written.count === 1) {
      overwritten.add(o.index);
      await tx.personalRecord.deleteMany({
        where: {
          userId,
          source: "MANUAL",
          metricSlot: { not: null },
          externalId: o.externalId,
        },
      });
      // The paragraph described the old values (a 12 km run corrected
      // to 1.2 km must not keep its 12 km story). It goes with them,
      // and the claim is let go of its workout the way a delete does
      // (`ON DELETE SET NULL`): the row stays as the day's ledger, so
      // the edit buys no slot back, and the arrival emitted afterwards can
      // claim a fresh one through the ordinary path, under the same cap.
      await tx.workoutInsight.deleteMany({
        where: { userId, workoutId: o.workoutId },
      });
      await tx.workoutInsightGenerationClaim.updateMany({
        where: { userId, workoutId: o.workoutId },
        data: { workoutId: null },
      });
    }
  }
}

async function insertWorkouts(
  tx: Tx,
  toInsert: PreparedWorkout[],
  insertedIdByIndex: Map<number, string>,
): Promise<void> {
  const withExternalId = toInsert.filter((p) => p.dedupKey !== null);
  const withoutExternalId = toInsert.filter((p) => p.dedupKey === null);

  // PostgreSQL RETURNING is the only reliable way to identify the exact
  // winner when another request races the same unique key.
  for (let i = 0; i < withExternalId.length; i += CHUNK) {
    const slice = withExternalId.slice(i, i + CHUNK);
    const pendingByKey = new Map<string, PreparedWorkout[]>();
    for (const p of slice) {
      const key = `${p.dedupKey!.source}::${p.dedupKey!.externalId}`;
      const pending = pendingByKey.get(key);
      if (pending) pending.push(p);
      else pendingByKey.set(key, [p]);
    }

    const inserted = await tx.workout.createManyAndReturn({
      data: slice.map((p) => p.row),
      skipDuplicates: true,
      select: { id: true, source: true, externalId: true },
    });
    for (const row of inserted) {
      if (row.externalId === null) continue;
      const key = `${row.source}::${row.externalId}`;
      const preparedRow = pendingByKey.get(key)?.shift();
      if (preparedRow) insertedIdByIndex.set(preparedRow.index, row.id);
    }
  }

  // NULL external ids are intentionally distinct in PostgreSQL. Insert
  // them one at a time so a route/HR series can never attach to a
  // different otherwise-identical manual workout.
  for (const p of withoutExternalId) {
    const inserted = await tx.workout.createManyAndReturn({
      data: p.row,
      select: { id: true },
    });
    const row = inserted[0];
    if (row) insertedIdByIndex.set(p.index, row.id);
  }
}

/** One track row, the same for a new workout and a stored one. */
function routeRow(
  workoutId: string,
  route: NonNullable<PreparedWorkout["route"]>,
): Prisma.WorkoutRouteCreateManyInput {
  return {
    workoutId,
    // The GPS track is stored sealed only; the readable `geometry`
    // column stays NULL.
    geometryEncrypted: encryptRouteGeometry(route.geometry),
    sampleTimestamps:
      route.sampleTimestamps === null
        ? Prisma.JsonNull
        : (route.sampleTimestamps as Prisma.InputJsonValue),
  };
}

async function insertChildren(
  tx: Tx,
  plan: WritePlan,
  insertedIdByIndex: Map<number, string>,
  landed: { seriesLanded: Set<string>; routesLanded: Set<string> },
): Promise<void> {
  const { seriesLanded, routesLanded } = landed;
  const routesToInsert: Prisma.WorkoutRouteCreateManyInput[] = [];
  const samplesToInsert: Prisma.WorkoutSamplesCreateManyInput[] = [];
  for (const p of plan.toInsert) {
    const id = insertedIdByIndex.get(p.index);
    if (!id) continue;
    if (p.route) routesToInsert.push(routeRow(id, p.route));
    if (p.samples) {
      samplesToInsert.push({
        workoutId: id,
        samples: p.samples.samples as Prisma.InputJsonValue,
        sampleCount: p.samples.sampleCount,
      });
    }
  }

  // Enrichment rides the SAME child writes as a fresh workout's
  // series and track — one mechanism, one place where each is stored.
  // The only difference is where the `workoutId` came from: the
  // pre-flight probe instead of this request's INSERT ... RETURNING.
  // Nothing here writes to the workout row.
  for (const e of plan.toEnrich) {
    if (e.samples) {
      samplesToInsert.push({
        workoutId: e.workoutId,
        samples: e.samples.samples as Prisma.InputJsonValue,
        sampleCount: e.samples.sampleCount,
      });
    }
    if (e.route) routesToInsert.push(routeRow(e.workoutId, e.route));
  }

  for (let i = 0; i < routesToInsert.length; i += CHUNK) {
    // `workoutId` is unique here too: a workout that gained a track
    // between the probe and this write (a concurrent batch, the Apple
    // Health import) keeps it, and RETURNING leaves this one out.
    const landedRoutes = await tx.workoutRoute.createManyAndReturn({
      data: routesToInsert.slice(i, i + CHUNK),
      skipDuplicates: true,
      select: { workoutId: true },
    });
    for (const row of landedRoutes) routesLanded.add(row.workoutId);
  }
  for (let i = 0; i < samplesToInsert.length; i += CHUNK) {
    // RETURNING names the rows that actually landed. `workoutId` is
    // unique, so a workout that gained a series between the probe
    // and this write is skipped here and reports as a duplicate —
    // the re-post stays a no-op and never overwrites a stored curve.
    const landed = await tx.workoutSamples.createManyAndReturn({
      data: samplesToInsert.slice(i, i + CHUNK),
      skipDuplicates: true,
      select: { workoutId: true },
    });
    for (const row of landed) seriesLanded.add(row.workoutId);
  }
}

/**
 * A track attached to a stored workout fills its climb the way a new
 * workout's does (`preparedFor`), because the readers take the climb from
 * the workout row and never open the track for it. Only where the column
 * is still empty: an elevation the source sent stays.
 */
async function fillClimbFromAttachedRoutes(
  tx: Tx,
  userId: string,
  toEnrich: WritePlan["toEnrich"],
  routesLanded: ReadonlySet<string>,
): Promise<void> {
  for (const e of toEnrich) {
    if (!e.route || !routesLanded.has(e.workoutId)) continue;
    const climb = routeClimbM(e.route.geometry);
    if (climb === null) continue;
    await tx.workout.updateMany({
      where: { id: e.workoutId, userId, elevationM: null },
      data: { elevationM: climb },
    });
  }
}

/**
 * Hand a stored workout the performance figures it lacks. `||` keeps the
 * right-hand side on a shared key, so the stored metadata wins: a figure its
 * own source wrote, or one a concurrent writer merged first, is never
 * replaced. The keys come from the closed list in `performance-metrics.ts`
 * and the values are plausibility-checked numbers.
 */
async function mergePerformanceFigures(
  tx: Tx,
  userId: string,
  toEnrich: WritePlan["toEnrich"],
  figuresLanded: Set<string>,
): Promise<void> {
  for (const e of toEnrich) {
    if (!e.figures) continue;
    const merged = await tx.$executeRaw`
      UPDATE "workouts"
         SET "metadata" = ${JSON.stringify(e.figures)}::jsonb
                          || COALESCE("metadata", '{}'::jsonb),
             "updated_at" = ${new Date()}
       WHERE "id" = ${e.workoutId} AND "user_id" = ${userId}`;
    if (merged > 0) figuresLanded.add(e.workoutId);
  }
}

/**
 * Hand a stored workout Apple's own zones. Only while it has none, checked in
 * the write itself: the first zones stand, as the first series and track do.
 */
async function attachZones(
  tx: Tx,
  userId: string,
  toEnrich: WritePlan["toEnrich"],
  zonesLanded: Set<string>,
): Promise<void> {
  for (const e of toEnrich) {
    if (!e.zones) continue;
    const written = await tx.workout.updateMany({
      where: {
        id: e.workoutId,
        userId,
        heartRateZones: { equals: Prisma.DbNull },
      },
      data: { heartRateZones: e.zones },
    });
    if (written.count > 0) zonesLanded.add(e.workoutId);
  }
}
