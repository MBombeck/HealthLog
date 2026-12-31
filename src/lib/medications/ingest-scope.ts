/**
 * The scope an ingest token carries for one medication.
 *
 * A token minted for an Apple Health medication that was merged since (#2247)
 * keeps its scope. It then stands for the medication that stays: it records
 * there, and the switch and the deletion of that medication count it in.
 */
import { prisma } from "@/lib/db";

export function ingestScope(medicationId: string): string {
  return `medication:${medicationId}:ingest`;
}

/** Every scope that records on this medication. */
export async function ingestScopesOf(
  userId: string,
  medicationId: string,
): Promise<string[]> {
  const merges = await prisma.medicationMerge.findMany({
    where: { userId, intoId: medicationId },
    select: { medicationId: true },
  });
  return [medicationId, ...merges.map((m) => m.medicationId)].map(ingestScope);
}
