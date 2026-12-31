/**
 * The links of a merged Apple Health medication (#2247): which of them go to
 * the medication that stays, and moving them there or back. A link that one
 * has already is not listed and stays where it is.
 */
import type { Prisma } from "@/generated/prisma/client";

export interface MedicationLinkIds {
  documentLinks: string[];
  encounterLinks: string[];
  conditionLinks: string[];
}

const idsOf = (rows: { id: string }[]) => rows.map((row) => row.id);

export async function listMovableMedicationLinks(
  tx: Prisma.TransactionClient,
  fromId: string,
  intoId: string,
): Promise<MedicationLinkIds> {
  const from = { medicationId: fromId };
  const unlinked = { medicationLinks: { none: { medicationId: intoId } } };
  const read = { select: { id: true }, orderBy: { id: "asc" } } as const;
  return {
    documentLinks: idsOf(
      await tx.medicationDocumentLink.findMany({
        where: { ...from, document: unlinked },
        ...read,
      }),
    ),
    encounterLinks: idsOf(
      await tx.encounterMedicationLink.findMany({
        where: { ...from, encounter: unlinked },
        ...read,
      }),
    ),
    conditionLinks: idsOf(
      await tx.medicationConditionLink.findMany({
        where: { ...from, episode: unlinked },
        ...read,
      }),
    ),
  };
}

export async function moveMedicationLinks(
  tx: Prisma.TransactionClient,
  links: MedicationLinkIds,
  fromId: string,
  toId: string,
): Promise<void> {
  const of = (ids: string[]) => ({
    where: { id: { in: ids }, medicationId: fromId },
    data: { medicationId: toId },
  });
  await tx.medicationDocumentLink.updateMany(of(links.documentLinks));
  await tx.encounterMedicationLink.updateMany(of(links.encounterLinks));
  await tx.medicationConditionLink.updateMany(of(links.conditionLinks));
}
