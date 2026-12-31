/**
 * A dose Apple Health sends for a medication the person also logs here
 * (#2247), taken on no slot: an as-needed dose, or an extra one. When it was
 * logged in HealthLog as well, within the five minutes that make two records
 * one dose (`extra-dose.ts`), its Apple Health id joins that dose, unless the
 * two name different amounts or injection sites. On a slot the slot write
 * decides the same (`dose-rule.ts`).
 */
import type { InjectionSite } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { slotOfStoredRow } from "@/lib/medications/ad-hoc-intake";
import { detailsConflict } from "@/lib/medications/merge/strength";
import { takenInHealthLog } from "@/lib/medications/scheduling/dose-rule";
import { UNSCHEDULED_SAME_DOSE_MS } from "@/lib/medications/scheduling/extra-dose";

export async function joinUnscheduledTake(input: {
  userId: string;
  medicationId: string;
  takenAt: Date;
  externalId: string;
  doseTaken?: string;
  injectionSite?: InjectionSite;
}): Promise<{ id: string; scheduledFor: Date } | null> {
  const { userId, medicationId, externalId } = input;
  const at = input.takenAt.getTime();
  const near = await prisma.medicationIntakeEvent.findMany({
    where: {
      userId,
      medicationId,
      deletedAt: null,
      externalId: null,
      skipped: false,
      takenAt: {
        gte: new Date(at - UNSCHEDULED_SAME_DOSE_MS),
        lte: new Date(at + UNSCHEDULED_SAME_DOSE_MS),
      },
    },
    orderBy: { id: "asc" },
  });
  const gap = (row: { takenAt: Date | null }) =>
    Math.abs(row.takenAt!.getTime() - at);
  const [same] = near
    .filter(
      (row) =>
        takenInHealthLog(row) &&
        slotOfStoredRow(row) === null &&
        !detailsConflict(row, input),
    )
    .sort((a, b) => gap(a) - gap(b));
  if (!same) return null;
  const { count } = await prisma.medicationIntakeEvent.updateMany({
    where: {
      id: same.id,
      syncVersion: same.syncVersion,
      deletedAt: null,
      externalId: null,
    },
    data: { externalId, syncVersion: { increment: 1 } },
  });
  return count === 1 ? same : null;
}
