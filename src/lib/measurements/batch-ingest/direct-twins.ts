/**
 * The Apple Health samples of a batch whose reading a direct integration
 * already delivered: found before the write, kept out of sight as its copy,
 * and retired where the store still shows them.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  directIntegrationOfBundle,
  RELAYED_SPOT_TYPES,
  type BundledIntegration,
} from "@/lib/integrations/direct-integrations";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import { refusedAmong } from "@/lib/stored-or-refused";
import { withoutExcludedReadings } from "@/lib/sync-exclusions/filter";
import { replacedCopyDeletion } from "@/lib/sync/tombstone-repost";
import type { StoredSampleIdentity } from "@/lib/measurements/batch-stored-rows";
import { originApp } from "@/lib/measurements/reading-origin";
import {
  retireRelayedCopies,
  type RetiredCopy,
} from "@/lib/measurements/relayed-copies";
import {
  findSameReadings,
  SAME_READING_REASON,
  sameShownValue,
} from "@/lib/measurements/same-reading";

import { desiredFor } from "./desired-row";
import {
  isStatsExternalId,
  type EntryResult,
  type PreparedEntry,
} from "./entries";

export interface DirectTwin {
  integration: BundledIntegration;
  /** The direct reading's row. */
  id: string;
  /** The person deleted the direct reading. */
  deleted: boolean;
}

/**
 * The samples an app of a directly connected maker wrote whose reading that
 * integration already delivered (`WITHINGS` beside the Withings app's copy).
 * The entry names its app, or the row stored for the sample does (an older app
 * build sends none); otherwise it is judged as before. Only what is really
 * stored counts: the app's id alone never keeps a sample out. A direct
 * reading the person deleted counts too, or the phone's copy would bring it
 * back; one hidden because the person ignores that range of the source does
 * not, since the rule says nothing about the phone's readings. Hiding it let
 * its copy go, so a stored sample still marked as replaced belongs to a
 * reading the person deleted, whatever range covers it since. A night's
 * stages, day totals and heart rate are no spot readings, and the read-time
 * ranking picks one source for them anyway.
 */
export async function readDirectTwins(
  userId: string,
  prepared: PreparedEntry[],
  storedSample: (p: PreparedEntry) => StoredSampleIdentity | undefined,
): Promise<Map<PreparedEntry, DirectTwin>> {
  const byIntegration = new Map<BundledIntegration, PreparedEntry[]>();
  for (const p of prepared) {
    const integration = directIntegrationOfBundle(
      p.entry.sourceBundleId ??
        originApp(storedSample(p)?.externalSourceVersion),
    );
    if (
      !integration ||
      p.row.source !== "APPLE_HEALTH" ||
      !RELAYED_SPOT_TYPES.has(p.row.type as MeasurementType) ||
      isStatsExternalId(p.row.externalId)
    ) {
      continue;
    }
    const entries = byIntegration.get(integration);
    if (entries) entries.push(p);
    else byIntegration.set(integration, [p]);
  }
  const twins = new Map<PreparedEntry, DirectTwin>();
  for (const [integration, entries] of byIntegration) {
    const found = await findSameReadings(
      prisma,
      userId,
      integration.source,
      entries.map((p) => ({
        type: p.row.type as MeasurementType,
        value: p.row.value as number,
        measuredAt: p.row.measuredAt as Date,
      })),
      { sameValue: sameShownValue, deletedByPerson: true },
    );
    const { kept } = await withoutExcludedReadings(
      prisma,
      [...found].filter(([, twin]) => twin.deletedAt !== null),
      ([, { type, measuredAt }]) => ({
        userId,
        source: integration.source,
        type,
        measuredAt,
      }),
    );
    const deleted = new Set(kept.map(([at]) => at));
    for (const [at, twin] of found) {
      const p = entries[at]!;
      const gone =
        twin.deletedAt !== null &&
        (deleted.has(at) || storedSample(p)?.replaced === true);
      if (twin.deletedAt === null || gone) {
        twins.set(p, { integration, id: twin.id, deleted: gone });
      }
    }
  }
  return twins;
}

/** A sample answered as the copy of a direct reading. */
export interface ReplacedCopy {
  p: PreparedEntry;
  twin: DirectTwin;
  /** The row at the sample's id, when there is one: never a live one. */
  stored: StoredSampleIdentity | undefined;
}

/**
 * Keep the copy of a reading the integration delivered first, as it would be
 * kept had the phone been faster: as a tombstone marked replaced. The phone
 * counts `duplicate` as settled, so without this row nothing could stand in
 * for the direct reading once the person ignores its range. A copy the
 * database refuses is not kept; the reading itself is stored.
 *
 * `kept`: samples not known before. `alone`: samples whose direct reading
 * went since the batch was compared; they are written like any other.
 */
export async function keepReplacedCopies(
  userId: string,
  copies: readonly ReplacedCopy[],
): Promise<{ kept: Set<PreparedEntry>; alone: PreparedEntry[] }> {
  const kept = new Set<PreparedEntry>();
  // Known already, or deleted by the person: nothing to write.
  const open = copies.filter(
    ({ stored }) => !stored || (!stored.replaced && !stored.refused),
  );
  if (open.length === 0) return { kept, alone: [] };
  return underMeasurementLock(prisma, userId, async (tx) => {
    const standing = new Set(
      (
        await tx.measurement.findMany({
          where: { id: { in: open.map((c) => c.twin.id) }, deletedAt: null },
          select: { id: true },
        })
      ).map((row) => row.id),
    );
    const beside = open.filter((c) => standing.has(c.twin.id));
    const deletion = replacedCopyDeletion();
    await refusedAmong(
      tx,
      beside.filter((c) => !c.stored).map((c) => c.p),
      async (some) => {
        const rows = await tx.measurement.createManyAndReturn({
          data: some.map((p) => ({
            ...desiredFor(userId, p),
            sleepStage: null,
            ...deletion,
          })),
          skipDuplicates: true,
          select: { type: true, externalId: true },
        });
        const landed = new Set(rows.map((r) => `${r.type}|${r.externalId}`));
        for (const p of some) {
          if (landed.has(`${p.row.type}|${p.row.externalId}`)) kept.add(p);
        }
      },
    );
    // Deleted in Apple Health once and back there now.
    for (const { p, stored } of beside) {
      if (!stored || !p.entry.sourceBundleId) continue;
      await tx.measurement.updateMany({
        where: { id: stored.id, deletedAt: { not: null } },
        data: {
          ...deletion,
          externalSourceVersion: p.row.externalSourceVersion,
        },
      });
    }
    return {
      kept,
      alone: open.filter((c) => !standing.has(c.twin.id)).map((c) => c.p),
    };
  });
}

/**
 * A stored sample beside its direct reading, sent again with the app that
 * wrote it: the row has just learned its origin, so it goes as it would have
 * gone when the provider wrote the reading. No later provider write would
 * find it, since an unchanged old reading is not written again. Answers the
 * rows that went, for the days they lie on.
 */
export async function retireNamedCopies(
  userId: string,
  twins: ReadonlyMap<PreparedEntry, DirectTwin>,
  storedSample: (p: PreparedEntry) => StoredSampleIdentity | undefined,
  results: EntryResult[],
): Promise<RetiredCopy[]> {
  const byIntegration = new Map<BundledIntegration, PreparedEntry[]>();
  for (const [p, { integration, deleted }] of twins) {
    if (deleted || storedSample(p)?.deleted !== false) continue;
    if (results[p.index]?.status !== "duplicate") continue;
    const entries = byIntegration.get(integration);
    if (entries) entries.push(p);
    else byIntegration.set(integration, [p]);
  }
  const out: RetiredCopy[] = [];
  for (const [integration, entries] of byIntegration) {
    const times = entries.map((p) => (p.row.measuredAt as Date).getTime());
    const retired = await retireRelayedCopies(userId, integration, {
      types: entries.map((p) => p.row.type as MeasurementType),
      from: new Date(Math.min(...times)),
      to: new Date(Math.max(...times)),
    });
    out.push(...retired);
    const gone = new Set(retired.map((copy) => copy.id));
    for (const p of entries) {
      if (!gone.has(storedSample(p)!.id)) continue;
      results[p.index] = {
        index: p.index,
        status: "duplicate",
        reason: SAME_READING_REASON,
      };
    }
  }
  return out;
}
