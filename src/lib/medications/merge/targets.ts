/**
 * Where a write for a merged Apple Health medication goes (#2247).
 *
 * A phone keeps the id of the hidden medication until its next sync, and the
 * stored answer of a create can repeat it for a day. Every write that records
 * a dose therefore asks here first, and the dose lands on the medication that
 * stays, with the amount it was of. A read of the hidden id answers like a
 * deleted medication.
 */
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { BulkIntakeEntry } from "@/lib/medications/intake-bulk/batch-state";

import { impliedDose } from "./strength";

const MERGE_SELECT = {
  medicationId: true,
  intoId: true,
  medication: { select: { name: true, dose: true } },
  into: { select: { name: true, dose: true } },
} satisfies Prisma.MedicationMergeSelect;

type Merge = Prisma.MedicationMergeGetPayload<{ select: typeof MERGE_SELECT }>;

export class MergeTargets {
  constructor(private readonly merges: readonly Merge[]) {}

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

  /** The merge a dose of the phone belongs to, by either id. */
  mergeOf(medicationId: string): Merge | undefined {
    return this.merges.find(
      (m) => m.medicationId === medicationId || m.intoId === medicationId,
    );
  }

  /** The amount of a dose of the hidden medication sent without one. */
  impliedDose(entry: BulkIntakeEntry): string | undefined {
    if (entry.skipped || !entry.takenAt || entry.doseTaken) return undefined;
    const merge = this.mergeOf(entry.medicationId);
    const hidden =
      entry.source === "APPLE_HEALTH" ||
      entry.medicationId === merge?.medicationId;
    return merge && hidden
      ? (impliedDose(merge.medication, merge.into) ?? undefined)
      : undefined;
  }
}

export async function loadMergeTargets(userId: string): Promise<MergeTargets> {
  return new MergeTargets(
    await prisma.medicationMerge.findMany({
      where: { userId },
      select: MERGE_SELECT,
      orderBy: { medicationId: "asc" },
    }),
  );
}

/** {@link MergeTargets.resolve} for a single id, in one indexed read. */
export async function resolveMergeTarget(
  userId: string,
  medicationId: string,
): Promise<{ medicationId: string; impliedDose: string | null }> {
  const merge = await prisma.medicationMerge.findFirst({
    where: { medicationId, userId },
    select: MERGE_SELECT,
  });
  return merge
    ? {
        medicationId: merge.intoId,
        impliedDose: impliedDose(merge.medication, merge.into),
      }
    : { medicationId, impliedDose: null };
}
