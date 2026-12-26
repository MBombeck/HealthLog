/**
 * The keys of meals the person deleted, kept once their rows are gone
 * (`MealImportKey`), as `@/lib/labs/fhir-import/import-keys` keeps them for
 * lab results.
 *
 * A deleted meal first waits as a tombstone, which refuses its source's
 * re-post by itself. The nightly purge takes the tombstone, and
 * {@link retireMealKeys} moves the key here in the same transaction. A meal
 * its source deleted leaves no key: the source may create it again. So does a
 * tombstone nobody can place (`deletedByPersonAt` null).
 */
import type { PrismaClient } from "@/generated/prisma/client";

/** Tombstone columns of a deletion the person makes, the same instant in both. */
export function mealDeletionByPerson(now: Date = new Date()): {
  deletedAt: Date;
  deletedByPersonAt: Date;
} {
  return { deletedAt: now, deletedByPersonAt: now };
}

/** Remember the meals among `ids` the person deleted, before they are purged. */
export async function retireMealKeys(
  tx: Pick<PrismaClient, "mealEntry" | "mealImportKey">,
  { ids, userId, cutoff }: { ids: string[]; userId: string; cutoff: Date },
): Promise<void> {
  const rows = await tx.mealEntry.findMany({
    where: {
      id: { in: ids },
      userId,
      deletedAt: { not: null, lt: cutoff },
      deletedByPersonAt: { not: null },
    },
    select: {
      source: true,
      externalId: true,
      deletedAt: true,
      deletedByPersonAt: true,
    },
  });
  const data = rows.flatMap((row) =>
    row.deletedByPersonAt?.getTime() === row.deletedAt?.getTime()
      ? [
          {
            userId,
            source: row.source,
            externalId: row.externalId,
            createdAt: row.deletedByPersonAt!,
          },
        ]
      : [],
  );
  if (data.length === 0) return;
  await tx.mealImportKey.createMany({ data, skipDuplicates: true });
}

/** The ids among `externalIds` the person deleted and whose rows are gone. */
export async function heldMealKeys(
  db: Pick<PrismaClient, "mealImportKey">,
  userId: string,
  source: string,
  externalIds: readonly string[],
): Promise<Set<string>> {
  if (externalIds.length === 0) return new Set();
  const rows = await db.mealImportKey.findMany({
    where: { userId, source, externalId: { in: [...externalIds] } },
    select: { externalId: true },
  });
  return new Set(rows.map((row) => row.externalId));
}
