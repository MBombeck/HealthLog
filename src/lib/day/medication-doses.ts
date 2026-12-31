/**
 * The dose changes the day page needs: the ones on that day, and the dose of
 * each medication in effect then. A merged Apple Health medication is left
 * out, like everywhere (#2247).
 */
import { prisma } from "@/lib/db";
import { NOT_MERGED_AWAY } from "@/lib/medications/merge/not-merged";

/** Dose changes that took effect within the day. */
export function readDoseChangesOn(userId: string, from: Date, to: Date) {
  return prisma.medicationDoseChange.findMany({
    where: {
      medication: { userId, ...NOT_MERGED_AWAY },
      effectiveFrom: { gte: from, lt: to },
    },
    select: {
      id: true,
      medicationId: true,
      effectiveFrom: true,
      doseValue: true,
      doseUnit: true,
      note: true,
      noteEncrypted: true,
      medication: { select: { name: true } },
    },
  });
}

/** Each medication's dose at an instant: its last change before it. */
export function readDosesInEffect(userId: string, before: Date) {
  return prisma.medicationDoseChange.findMany({
    where: {
      medication: { userId, ...NOT_MERGED_AWAY },
      effectiveFrom: { lt: before },
    },
    select: { medicationId: true, doseValue: true, doseUnit: true },
    orderBy: [{ effectiveFrom: "desc" }, { id: "desc" }],
    distinct: ["medicationId"],
  });
}
