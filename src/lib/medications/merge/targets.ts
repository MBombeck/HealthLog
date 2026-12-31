/**
 * Where a write for a merged Apple Health medication goes (#2247).
 *
 * A phone keeps the id of the hidden medication until its next sync, and the
 * stored answer of a create can repeat it for a day. Every write that records
 * a dose therefore asks here first, and the dose lands on the medication that
 * stays. A read of the hidden id answers like a deleted medication.
 */
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

import type {
  BulkIntakeEntry,
  EntryResult,
} from "@/lib/medications/intake-bulk/batch-state";

import { carryStragglers, separableUntil } from "./merge";

export class MergeTargets {
  constructor(
    private readonly merges: readonly {
      medicationId: string;
      intoId: string;
      mergedAt: Date;
    }[],
  ) {}

  /** The medication a dose for this id is recorded on. */
  resolve(medicationId: string): string {
    return (
      this.merges.find((m) => m.medicationId === medicationId)?.intoId ??
      medicationId
    );
  }

  /** An Apple Health medication stands for this one, so it takes its doses. */
  takesAppleHealth(medicationId: string): boolean {
    return this.merges.some((m) => m.intoId === medicationId);
  }

  /**
   * Which hidden medication a dose of the phone was for: the one it names, or
   * the only one merged into the medication it names. Null when that is not
   * clear, or the merge can no longer be taken back.
   */
  sentFor(medicationId: string): string | null {
    const into = this.merges.filter((m) => m.intoId === medicationId);
    const merge =
      this.merges.find((m) => m.medicationId === medicationId) ??
      (into.length === 1 ? into[0] : undefined);
    return merge && separableUntil(merge.mergedAt) > new Date()
      ? merge.medicationId
      : null;
  }
}

export async function loadMergeTargets(userId: string): Promise<MergeTargets> {
  return new MergeTargets(
    await prisma.medicationMerge.findMany({
      where: { userId },
      select: { medicationId: true, intoId: true, mergedAt: true },
      orderBy: { medicationId: "asc" },
    }),
  );
}

/** {@link MergeTargets.resolve} for a single id, in one indexed read. */
export async function resolveMergeTarget(
  userId: string,
  medicationId: string,
): Promise<string> {
  const merge = await prisma.medicationMerge.findFirst({
    where: { medicationId, userId },
    select: { intoId: true },
  });
  return merge?.intoId ?? medicationId;
}

/**
 * After a bulk batch: remember which merge the phone's new doses belong to,
 * so separating can give them back, and send on what reached a medication
 * that was merged while the batch ran.
 */
export async function settleMergedBatch(input: {
  user: { id: string; timezone: string | null };
  targets: MergeTargets;
  /** The entries as the phone sent them. */
  entries: readonly BulkIntakeEntry[];
  results: readonly EntryResult[];
}): Promise<void> {
  const { targets, entries } = input;
  const arrivals: Prisma.MedicationMergeDoseCreateManyInput[] = [];
  for (const { index, id, status } of input.results) {
    const entry = entries[index];
    if (entry?.externalId === undefined || id === undefined) continue;
    if (status !== "inserted" && status !== "updated") continue;
    const medicationId = targets.sentFor(entry.medicationId);
    if (medicationId === null) continue;
    arrivals.push({
      medicationId,
      kind: "arrived",
      doseId: id,
      externalId: entry.externalId,
      takenAt: entry.skipped ? null : (entry.takenAt ?? null),
      scheduledFor: entry.scheduledFor ?? entry.takenAt ?? null,
    });
  }
  if (arrivals.length > 0) {
    await prisma.medicationMergeDose.createMany({ data: arrivals });
  }
  await carryStragglers(input.user);
}
