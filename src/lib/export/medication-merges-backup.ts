/**
 * The merges of Apple Health medications (#2247) in a disaster-recovery file:
 * nested in the hidden medication, written back once every medication and
 * every dose has its row. A portable file leaves the hidden medication out.
 */
import type { Prisma } from "@/generated/prisma/client";
import { toJson } from "@/lib/db";
import type { RestoreContext } from "@/lib/export/restore-context";
import { parseHandedOver } from "@/lib/medications/merge/hand-over";

type MergeRow = Prisma.MedicationMergeGetPayload<{ include: { doses: true } }>;

export function serialiseMedicationMerge(merge: MergeRow | null) {
  if (!merge) return null;
  return {
    intoId: merge.intoId,
    mergedAt: merge.mergedAt.toISOString(),
    wasActive: merge.wasActive,
    handedOver: merge.handedOver,
    doses: merge.doses.map((dose) => ({
      id: dose.id,
      kind: dose.kind,
      originalId: dose.originalId,
      doseId: dose.doseId,
      replacedId: dose.replacedId,
      externalId: dose.externalId,
      takenAt: dose.takenAt?.toISOString() ?? null,
      scheduledFor: dose.scheduledFor?.toISOString() ?? null,
      doseTaken: dose.doseTaken,
      injectionSite: dose.injectionSite,
      filledDose: dose.filledDose,
      filledSite: dose.filledSite,
      healthDeletedAt: dose.healthDeletedAt?.toISOString() ?? null,
      createdAt: dose.createdAt.toISOString(),
    })),
  };
}

const dateOf = (value: string | null | undefined) =>
  value ? new Date(value) : null;

/**
 * After the medications and the doses. A merge whose other medication is not
 * in the file is left out, and the medication comes back as one of its own.
 */
export async function restoreMedicationMerges(
  ctx: RestoreContext,
): Promise<void> {
  const { tx, ownerId, payload, links } = ctx;
  for (const { id, mergedInto: merge } of payload.medications) {
    if (!id || !merge || !links.restoredMedicationIds.has(merge.intoId)) {
      continue;
    }
    await tx.medicationMerge.create({
      data: {
        medicationId: id,
        intoId: merge.intoId,
        userId: ownerId,
        mergedAt: new Date(merge.mergedAt),
        wasActive: merge.wasActive,
        handedOver: toJson(parseHandedOver(merge.handedOver)),
      },
    });
    await tx.medicationMergeDose.createMany({
      data: merge.doses.map((dose) => ({
        ...(dose.id ? { id: dose.id } : {}),
        medicationId: id,
        kind: dose.kind,
        originalId: dose.originalId ?? null,
        doseId: dose.doseId ?? null,
        replacedId: dose.replacedId ?? null,
        externalId: dose.externalId ?? null,
        takenAt: dateOf(dose.takenAt),
        scheduledFor: dateOf(dose.scheduledFor),
        doseTaken: dose.doseTaken ?? null,
        injectionSite: dose.injectionSite ?? null,
        filledDose: dose.filledDose ?? null,
        filledSite: dose.filledSite ?? null,
        healthDeletedAt: dateOf(dose.healthDeletedAt),
        ...(dose.createdAt ? { createdAt: new Date(dose.createdAt) } : {}),
      })),
    });
  }
}
