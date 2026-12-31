/**
 * Ingest one bulk intake batch: `POST /api/medications/intake/bulk`.
 *
 * The route authenticates, meters its own bulk bucket, reads the body and
 * answers the size and schema refusals; the ownership read, the Apple mirror
 * gate, the batch pre-reads, the per-entry loop and every tail after it run
 * here, in the order they always ran. The outcome is the batch refusal the
 * route answers with `apiError`, or the always-200 batch envelope.
 */
import { createHash } from "node:crypto";

import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import type { SessionUser } from "@/lib/auth/session-user";
import { refusalFigures, type BatchCaller } from "@/lib/http/final-reasons";
import { markSyncCheckpoint } from "@/lib/sync/checkpoint";
import {
  BACKFILL_SYNC_TRIGGER,
  MEDICATION_DOSE_ARRIVAL_TYPE,
  recordHealthKitTypeArrivals,
  type HealthKitRequestSyncTrigger,
} from "@/lib/integrations/healthkit-type-sync";
import { invalidateUserMedications } from "@/lib/cache/invalidate";
import { refreshDoseDay } from "@/lib/medications/dose-day-refresh";
import { unstableExternalIdMeta } from "@/lib/validations/external-id";
import type { InjectionSiteValue } from "@/lib/validations/medication";
import { afterDoseChange } from "@/lib/medications/after-dose-change";
import { slotOfStoredRow } from "@/lib/medications/ad-hoc-intake";
import {
  createBatchState,
  type BatchState,
  type BulkIntakeEntry,
} from "./batch-state";
import {
  ingestEntry,
  OWNED_MEDICATION_SELECT,
  type BatchContext,
} from "./entry";
import { NOT_MERGED_AWAY } from "@/lib/medications/merge/not-merged";
import {
  loadMergeTargets,
  type MergeTargets,
} from "@/lib/medications/merge/targets";
import { settleMergedBatch } from "@/lib/medications/merge/sent-doses";
import {
  deletedInHealthLog,
  type TombstoneOrigin,
} from "@/lib/sync/tombstone-repost";

interface BatchInput {
  user: Pick<SessionUser, "id" | "timezone">;
  /**
   * A narrow, single-purpose credential (a bridge, an ingest token) is no
   * Apple Health sync, so it never writes the dose arrival record.
   */
  scoped: boolean;
  entries: BulkIntakeEntry[];
  syncTrigger: HealthKitRequestSyncTrigger | undefined;
  ipAddress: string | null;
  originDeviceToken: string | null;
  /** The request's Idempotency-Key, for entries without a key of their own. */
  requestKey?: string | null;
  /** The client behind the request, for the figures of refused entries. */
  caller?: BatchCaller;
}

export type BulkIntakeOutcome =
  | { kind: "refused"; message: string; errorCode: string }
  | {
      kind: "ingested";
      body: Pick<
        BatchState,
        "inserted" | "updated" | "duplicates" | "skipped"
      > & { processed: number; entries: BatchState["results"] };
    };

/**
 * Idempotent re-sync dedup: one read collects every row already carrying one
 * of the batch's external dose-event UUIDs. A live one answers its entry
 * `duplicate` (first-write-wins per Apple dose); fresh inserts register into
 * the same map so an intra-batch repeat of a UUID dedups too. The partial
 * `(user_id, external_id)` unique (migration 0239) is the race backstop.
 *
 * A deleted Apple Health dose with no live row under its UUID is a
 * tombstone. When its newest deletion was the person's, in HealthLog, the
 * entry is refused, `skipped` with reason `deleted_in_healthlog`, so a fresh install
 * reading the whole Apple Health history does not bring the dose back or take
 * its stock again (iOS #191). When the phone reported it deleted in Apple
 * Health, the re-post lands as a new dose (`tombstone-repost.ts`).
 */
async function loadKnownExternalIds(
  userId: string,
  entries: BulkIntakeEntry[],
): Promise<{
  rowIdByExternalId: Map<string, string>;
  tombstoned: Set<string>;
}> {
  const batchExternalIds = Array.from(
    new Set(
      entries
        .map((e) => e.externalId)
        .filter((id): id is string => id !== undefined),
    ),
  );
  const rowIdByExternalId = new Map<string, string>();
  const deleted = new Set<string>();
  if (batchExternalIds.length > 0) {
    const existingExternalRows = await prisma.medicationIntakeEvent.findMany({
      where: {
        userId,
        // Every row of either kind, whatever its `source`: an Apple Health
        // dose that converged onto a pre-minted slot row keeps that row's
        // source and takes the dose-event id, and it is an Apple Health dose
        // all the same. Only Apple Health entries carry an `externalId`.
        externalId: { in: batchExternalIds },
      },
      select: {
        id: true,
        externalId: true,
        deletedAt: true,
        appleHealthDeletedAt: true,
      },
    });
    const newestTombstone = new Map<string, TombstoneOrigin>();
    for (const row of existingExternalRows) {
      if (!row.externalId) continue;
      if (!row.deletedAt) {
        rowIdByExternalId.set(row.externalId, row.id);
        continue;
      }
      const held = newestTombstone.get(row.externalId);
      if (!held || held.deletedAt!.getTime() < row.deletedAt.getTime()) {
        newestTombstone.set(row.externalId, row);
      }
    }
    for (const [externalId, row] of newestTombstone) {
      if (deletedInHealthLog(row)) deleted.add(externalId);
    }
  }
  const tombstoned = new Set(
    [...deleted].filter((id) => !rowIdByExternalId.has(id)),
  );
  return { rowIdByExternalId, tombstoned };
}

/**
 * The user's global exclusion deny-list, loaded once for the whole batch (it
 * is user-scoped, not per-medication). Only read when at least one entry
 * actually carries an `injectionSite`, so the hot sync path (no site) pays
 * for zero extra round-trips.
 */
async function loadGlobalExcluded(
  userId: string,
  entries: BulkIntakeEntry[],
): Promise<InjectionSiteValue[]> {
  const batchHasInjectionSite = entries.some(
    (e) => e.injectionSite !== undefined,
  );
  let globalExcluded: InjectionSiteValue[] = [];
  if (batchHasInjectionSite) {
    const userRow = await prisma.user.findUnique({
      where: { id: userId },
      select: { globalExcludedInjectionSites: true },
    });
    globalExcluded = (userRow?.globalExcludedInjectionSites ??
      []) as InjectionSiteValue[];
  }
  return globalExcluded;
}

/**
 * The entry with a key of its own to be recognised by when the batch is sent
 * again. A dose on no slot that carries neither `idempotencyKey` nor
 * `externalId` would be stored a second time then; the request's
 * Idempotency-Key names it instead, together with its content, since a client
 * may reuse that key for another request.
 */
function withReplayKey(input: BatchInput, i: number): BulkIntakeEntry {
  const entry = input.entries[i]!;
  if (!input.requestKey || entry.idempotencyKey || entry.externalId) {
    return entry;
  }
  const idempotencyKey = createHash("sha256")
    .update(JSON.stringify([input.requestKey, i, entry]))
    .digest("hex");
  return { ...entry, idempotencyKey };
}

/** The audit row and the event of the batch. */
async function recordBatch(input: BatchInput, state: BatchState) {
  const { entries } = input;
  const { inserted, updated, duplicates, skipped, unstableShapes } = state;
  const refusals = refusalFigures(input.caller, skipped);
  await auditLog("medications.intake.bulk.ingest", {
    userId: input.user.id,
    ipAddress: input.ipAddress,
    details: {
      processed: entries.length,
      inserted,
      updated,
      duplicates,
      skipped: skipped.length,
      ...refusals,
    },
  });

  annotate({
    action: { name: "medications.intake.bulk.ingest" },
    meta: {
      processed: entries.length,
      inserted,
      updated,
      duplicates,
      skipped: skipped.length,
      ...refusals,
      extra_doses_unscheduled: state.extraDosesUnscheduled,
      ...(unstableShapes.length > 0
        ? unstableExternalIdMeta("medication.intake.bulk", unstableShapes)
        : {}),
    },
  });
}

/**
 * The caches, the dose days, the snooze, and the cross-device and web-push
 * tails of the rows the batch landed.
 */
async function settleLandedRows(
  input: BatchInput,
  state: BatchState,
  targets: MergeTargets,
) {
  const { user } = input;
  await settleMergedBatch({
    user,
    targets,
    entries: input.entries,
    results: state.results,
  });
  // Bust per-user medications + compliance + achievement caches when at
  // least one row landed so the next read reflects the ingested batch.
  // The invalidation deletes, so the very next read shows the dose taken
  // or skipped on the phone.
  if (state.inserted > 0 || state.updated > 0) {
    invalidateUserMedications(user.id);
  }

  // Refresh the derived rows of each distinct `(medicationId, dayKey)` the
  // batch touched. Best-effort: the refresh reports its own failures and
  // never fails the ingest.
  for (const { medicationId, dayKey } of state.touchedDays.values()) {
    await refreshDoseDay({
      userId: user.id,
      medicationId,
      dayKey,
      tz: user.timezone,
    });
  }

  // Silent cross-device intake sync (#22). ONE queued fan-out
  // for the whole batch regardless of how many slots it touched (the
  // per-user coalescer folds bursts further), excluding the originating
  // device (`X-Device-Id` = registered `Device.token`). APNs-only,
  // best-effort, fire-and-forget: the canonical rows are already
  // persisted, so a sync-push miss never affects the batch response.
  // The single-intake routes reset a medication's snooze on every recorded
  // take; a drained offline batch must quiet the snooze the same way, or a
  // dose synced in later keeps counting as snoozed although it was taken.
  if (state.snoozeClearIds.size > 0) {
    await prisma.medication.updateMany({
      where: { id: { in: [...state.snoozeClearIds] }, userId: user.id },
      data: { snoozedUntil: null },
    });
  }

  if (state.syncSlots.size > 0) {
    // One sync per batch, and the visible confirmation once per recorded
    // slot (`medication-intake-recorded.ts`).
    afterDoseChange({
      scope: "intakes",
      userId: user.id,
      originDeviceToken: input.originDeviceToken,
      recorded: [...state.syncSlots.values()].flatMap((slot) =>
        slot.recorded ? [slot.recorded] : [],
      ),
    });
  }
}

/**
 * Apple Health doses get the per-type arrival record the measurement batch
 * keeps for its types: when they last arrived, under which trigger, when a
 * sync last brought a new or changed dose, and when a background sync last
 * carried them. Entries sent with `source: "APPLE_HEALTH"` only; a dose taken
 * in the app is not an Apple Health arrival. Replays answered `duplicate`
 * alone are not one (#1259), the same rule as the batch route. Then the
 * SyncMode checkpoint, which belongs to the push that moved the data, not to
 * the `/api/sync/state` handshake that reports it. This endpoint is one of
 * the three domains that handshake summarises, so an intake drain advances
 * it. A `backfill` catch-up does not: it is history, not a sync.
 */
async function recordSyncArrival(input: BatchInput, state: BatchState) {
  const { user, entries, syncTrigger } = input;
  const doseArrival = { accepted: 0, newSamples: 0 };
  for (const result of state.results) {
    if (entries[result.index]?.source !== "APPLE_HEALTH") continue;
    if (result.status === "skipped") continue;
    doseArrival.accepted += 1;
    if (result.status !== "duplicate") doseArrival.newSamples += 1;
  }
  if (doseArrival.accepted > 0 && !input.scoped) {
    await recordHealthKitTypeArrivals(prisma, {
      userId: user.id,
      counts: new Map([[MEDICATION_DOSE_ARRIVAL_TYPE, doseArrival]]),
      trigger: syncTrigger ?? null,
    });
  }

  if (syncTrigger !== BACKFILL_SYNC_TRIGGER) {
    await markSyncCheckpoint(user.id);
  }
}

/**
 * Every landed entry carries its row's current `syncVersion`, read once after
 * the batch settled (a later entry or the dedup pass may have moved it), so
 * an undo with `expectedSyncVersion` matches what the client was told.
 *
 * Every entry also carries `slotInstant`. The write knew it where it wrote;
 * an entry answered by a row it did not write (a replay, a known Apple dose)
 * reads it off that row: a row on its own instant (`scheduledFor = takenAt`,
 * the ad-hoc marker, `ad-hoc-intake.ts`) is on no slot, any other row is on
 * its `scheduledFor`. An entry that stored nothing is on none.
 */
async function stampSyncVersions(userId: string, state: BatchState) {
  const ids = [...new Set(state.results.flatMap((r) => (r.id ? [r.id] : [])))];
  const rows =
    ids.length === 0
      ? []
      : await prisma.medicationIntakeEvent.findMany({
          where: { id: { in: ids }, userId },
          select: {
            id: true,
            syncVersion: true,
            scheduledFor: true,
            takenAt: true,
          },
        });
  const rowById = new Map(rows.map((r) => [r.id, r]));
  for (const result of state.results) {
    const row = result.id ? rowById.get(result.id) : undefined;
    if (result.slotInstant === undefined) {
      result.slotInstant = row
        ? (slotOfStoredRow(row)?.toISOString() ?? null)
        : null;
    }
    if (!row) continue;
    result.syncVersion = row.syncVersion;
    if (result.intake)
      result.intake = { ...result.intake, syncVersion: row.syncVersion };
  }
}

export async function ingestBulkIntake(
  input: BatchInput,
): Promise<BulkIntakeOutcome> {
  const { user } = input;

  // An Apple Health medication the person said is one they already track
  // (#2247): its doses are recorded on that one, whichever id the phone holds.
  const targets = await loadMergeTargets(user.id);
  const entries = input.entries.map((entry) => ({
    ...entry,
    medicationId: targets.resolve(entry.medicationId),
    impliedDose: targets.impliedDose(entry),
  }));

  // Up-front ownership check — the user can only POST intake events
  // against medications they own. One read covers every medicationId
  // in the batch.
  const medicationIds = Array.from(new Set(entries.map((e) => e.medicationId)));
  const ownedMedications = await prisma.medication.findMany({
    where: { id: { in: medicationIds }, userId: user.id, ...NOT_MERGED_AWAY },
    select: OWNED_MEDICATION_SELECT,
  });
  const ownedSet = new Set(ownedMedications.map((m) => m.id));
  const medById = new Map(ownedMedications.map((m) => [m.id, m]));

  // Source-exclusive Apple-mirrored medications: an APPLE_HEALTH
  // dose event may only attach to a medication mirrored from Apple Health
  // (`Medication.externalSource === "APPLE_HEALTH"`). Targeting a native
  // medication is a client contract violation (the iOS sync maps HK dose
  // events onto the meds it mirrored itself), not a per-entry data
  // problem, so the whole batch 422s with a stable errorCode the client
  // can branch on. Unowned medicationIds keep the per-entry
  // `medication_not_found` skip.
  const appleMismatch = entries.some(
    (e) =>
      e.source === "APPLE_HEALTH" &&
      ownedSet.has(e.medicationId) &&
      medById.get(e.medicationId)?.externalSource !== "APPLE_HEALTH" &&
      !targets.takesAppleHealth(e.medicationId),
  );
  if (appleMismatch) {
    return {
      kind: "refused",
      message:
        "An APPLE_HEALTH entry may only target a medication mirrored from Apple Health",
      errorCode: "medications.intake.bulk.apple_health_not_mirrored",
    };
  }

  const known = await loadKnownExternalIds(user.id, entries);
  const state = createBatchState(known.rowIdByExternalId, known.tombstoned);
  const ctx: BatchContext = {
    user,
    ownedSet,
    medById,
    globalExcluded: await loadGlobalExcluded(user.id, entries),
    targets,
  };

  // A failure that is not the dose's ends the batch: what landed is settled,
  // then the request fails, and the phone sends the batch again. The doses
  // stored by then answer it as replays.
  let failure: { cause: unknown } | null = null;
  for (let i = 0; i < entries.length && !failure; i++) {
    try {
      const { medicationId, impliedDose } = entries[i]!;
      const entry = { ...withReplayKey(input, i), medicationId, impliedDose };
      await ingestEntry(ctx, state, entry, i);
    } catch (cause: unknown) {
      failure = { cause };
    }
  }

  await recordBatch(input, state);
  await settleLandedRows(input, state, targets);
  if (failure) throw failure.cause;
  await recordSyncArrival(input, state);
  await stampSyncVersions(user.id, state);

  return {
    kind: "ingested",
    body: {
      processed: entries.length,
      inserted: state.inserted,
      updated: state.updated,
      duplicates: state.duplicates,
      skipped: state.skipped,
      entries: state.results,
    },
  };
}
