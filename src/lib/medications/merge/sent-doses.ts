/**
 * What the phone sends for a merged medication after the merge (#2247), noted
 * as it was sent. Separating gives each dose back from here, a dose that
 * joined one recorded in HealthLog hands on what only it knew, and an edit in
 * Apple Health is told from another dose.
 */
import type {
  InjectionSite,
  MedicationIntakeEvent,
  Prisma,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type {
  BulkIntakeEntry,
  EntryResult,
} from "@/lib/medications/intake-bulk/batch-state";
import { INTAKE_NOT_TRACKED_REASON } from "@/lib/medications/intake-tracking";
import { takenInHealthLog } from "@/lib/medications/scheduling/dose-rule";
import {
  anotherDoseThan,
  DOUBLE_ENTRY_TOLERANCE_MS,
} from "@/lib/medications/scheduling/extra-dose";
import { appleHealthDeletion } from "@/lib/sync/tombstone-repost";

import { carryStragglers } from "./merge";
import { namedTime } from "./plan-doses";
import { detailsConflict } from "./strength";
import type { MergeTargets } from "./targets";

/** The time the phone named for a record it sent earlier. */
async function sentTime(userId: string, externalId: string) {
  const sent = await prisma.medicationMergeDose.findFirst({
    where: { externalId, merge: { userId } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { scheduledFor: true },
  });
  return sent?.scheduledFor ?? null;
}

/**
 * Whether the take on a slot is another dose than the one the phone sends.
 * Two Apple Health records are one dose only when both were sent for the same
 * time: an edit in Health is a new record with the old scheduled time.
 */
export async function anotherMergedDose(input: {
  userId: string;
  userTz: string;
  slot: Date;
  entry: BulkIntakeEntry & { externalId: string };
}) {
  const { userId, slot, entry } = input;
  const held = await prisma.medicationIntakeEvent.findFirst({
    where: {
      userId,
      medicationId: entry.medicationId,
      scheduledFor: slot,
      deletedAt: null,
      externalId: { not: null },
    },
    orderBy: { id: "asc" },
    select: { externalId: true },
  });
  const heldTime =
    held?.externalId && held.externalId !== entry.externalId
      ? await sentTime(userId, held.externalId)
      : null;
  const time = entry.scheduledFor ?? entry.takenAt;
  const edit =
    heldTime !== null &&
    time !== undefined &&
    Math.abs(heldTime.getTime() - time.getTime()) <= DOUBLE_ENTRY_TOLERANCE_MS;
  const { takenAt } = entry;
  const another =
    takenAt && !entry.skipped
      ? anotherDoseThan({
          canonicalSlot: slot,
          takenAt,
          externalId: entry.externalId,
          scheduledFor: namedTime(takenAt, entry.scheduledFor ?? null, slot),
          userTz: input.userTz,
        })
      : () => false;
  return (row: MedicationIntakeEvent): boolean => {
    if (row.externalId === entry.externalId) return false;
    if (row.externalId !== null) {
      return !(edit && row.externalId === held?.externalId);
    }
    return (
      another(row) || (takenInHealthLog(row) && detailsConflict(row, entry))
    );
  };
}

/** Write what only the phone knew into the empty fields of a joined dose. */
async function fillJoined(
  row: { id: string; syncVersion: number },
  dose: { doseTaken: string | null; injectionSite: InjectionSite | null },
): Promise<boolean> {
  if (dose.doseTaken === null && dose.injectionSite === null) return false;
  const { count } = await prisma.medicationIntakeEvent.updateMany({
    where: { id: row.id, syncVersion: row.syncVersion, deletedAt: null },
    data: {
      ...(dose.doseTaken !== null && { doseTaken: dose.doseTaken }),
      ...(dose.injectionSite !== null && { injectionSite: dose.injectionSite }),
      syncVersion: { increment: 1 },
    },
  });
  return count === 1;
}

/**
 * After a bulk batch: note what the phone sent for a merged medication, and
 * send on what reached a medication that was merged while the batch ran.
 */
export async function settleMergedBatch(input: {
  user: { id: string; timezone: string | null };
  targets: MergeTargets;
  /** The entries as the phone sent them. */
  entries: readonly BulkIntakeEntry[];
  results: readonly EntryResult[];
}): Promise<void> {
  const { targets, entries, user } = input;
  const landed = input.results.flatMap(({ index, id, status, reason }) => {
    const entry = entries[index];
    const merge = entry && targets.mergeOf(entry.medicationId);
    const { externalId } = entry ?? {};
    if (!merge || externalId === undefined) return [];
    // A medication kept for its history only refuses the dose; the Apple
    // Health one would have taken it, so it is noted all the same.
    if (id === undefined && reason !== INTAKE_NOT_TRACKED_REASON) return [];
    return [{ entry, externalId, id: id ?? null, status, merge }];
  });
  if (landed.length > 0) {
    const byId = new Map(
      (
        await prisma.medicationIntakeEvent.findMany({
          where: {
            userId: user.id,
            id: { in: landed.flatMap((l) => l.id ?? []) },
          },
          orderBy: { id: "asc" },
        })
      ).map((row) => [row.id, row]),
    );
    const noted = await prisma.medicationMergeDose.findMany({
      where: {
        merge: { userId: user.id },
        externalId: { in: landed.map((l) => l.externalId) },
        healthDeletedAt: null,
      },
      select: { externalId: true, kind: true },
      orderBy: { id: "asc" },
    });
    const kindOf = new Map(noted.map((n) => [n.externalId, n.kind]));
    const arrivals = new Map<
      string,
      Prisma.MedicationMergeDoseCreateManyInput
    >();
    for (const { entry, externalId, id, status, merge } of landed) {
      const kind = kindOf.get(externalId);
      // Moved or joined at the merge, or sent again.
      if (kind && (kind !== "arrived" || status === "duplicate")) continue;
      const row = byId.get(id ?? "");
      const taken = !entry.skipped && entry.takenAt !== undefined;
      const sent = {
        doseTaken: (taken && entry.doseTaken) || null,
        injectionSite: (taken && entry.injectionSite) || null,
      };
      let filled = {
        doseTaken: null as string | null,
        injectionSite: null as InjectionSite | null,
      };
      if (row && taken && row.externalId === externalId) {
        if (takenInHealthLog(row)) {
          const empty = {
            doseTaken: row.doseTaken === null ? sent.doseTaken : null,
            injectionSite:
              row.injectionSite === null ? sent.injectionSite : null,
          };
          if (await fillJoined(row, empty)) filled = empty;
        } else if (sent.doseTaken === null) {
          filled.doseTaken = row.doseTaken;
        }
      }
      arrivals.set(externalId, {
        medicationId: merge.medicationId,
        kind: "arrived",
        doseId: id,
        externalId,
        takenAt: taken ? entry.takenAt : null,
        scheduledFor: entry.scheduledFor ?? entry.takenAt ?? null,
        ...sent,
        filledDose: filled.doseTaken,
        filledSite: filled.injectionSite,
      });
    }
    if (arrivals.size > 0) {
      await prisma.$transaction([
        prisma.medicationMergeDose.deleteMany({
          where: {
            merge: { userId: user.id },
            kind: "arrived",
            externalId: { in: [...arrivals.keys()] },
          },
        }),
        prisma.medicationMergeDose.createMany({ data: [...arrivals.values()] }),
      ]);
    }
  }
  await carryStragglers(user);
}

/**
 * The phone reports records deleted in Apple Health. A dose that only joined
 * another one has no row under its id any more, so the merge keeps the
 * report, and separating leaves the dose deleted.
 */
export async function noteHealthDeletions(
  userId: string,
  externalIds: readonly string[],
): Promise<void> {
  const doses = await prisma.medicationMergeDose.findMany({
    where: {
      merge: { userId },
      externalId: { in: [...externalIds] },
      healthDeletedAt: null,
    },
    select: { id: true, originalId: true },
    orderBy: { id: "asc" },
  });
  if (doses.length === 0) return;
  const now = new Date();
  await prisma.$transaction([
    prisma.medicationMergeDose.updateMany({
      where: { id: { in: doses.map((d) => d.id) } },
      data: { healthDeletedAt: now },
    }),
    prisma.medicationIntakeEvent.updateMany({
      where: {
        userId,
        id: { in: doses.flatMap((d) => (d.originalId ? [d.originalId] : [])) },
        deletedAt: { not: null },
      },
      data: { ...appleHealthDeletion(now), syncVersion: { increment: 1 } },
    }),
  ]);
}
