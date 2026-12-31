/**
 * What an earlier address or key of the same SparkyFitness account wrote,
 * carried over to the connection in use.
 *
 * A meal's id is unique to its account, so a stored meal that comes back under
 * the new connection proves that the stamp it carries is an earlier one of
 * this account. Everything under that stamp then gets the new one, not only
 * the meals read again: a meal deleted, or water lowered, between the last
 * read with the old key and the first with the new one follows as well.
 * Another instance shares no id and keeps its rows. A plain number is no proof:
 * two instances that count their rows would both have it.
 */
import type { Prisma } from "@/generated/prisma/client";
import { NUTRIENT_SOURCE } from "@/lib/nutrients/sources";
import { MEAL_SOURCE } from "@/lib/nutrition/meals/shared";

export async function adoptEarlierStamps(
  tx: Prisma.TransactionClient,
  userId: string,
  stamp: string,
  seenExternalIds: ReadonlySet<string>,
): Promise<void> {
  const proof = [...seenExternalIds].filter((id) => !/^sf:\d+$/.test(id));
  if (proof.length === 0) return;
  // Null: stored before a connection had a stamp.
  const notOurs = [{ sourceApp: null }, { sourceApp: { not: stamp } }];
  const known = await tx.mealEntry.findMany({
    where: {
      userId,
      source: MEAL_SOURCE.SPARKYFITNESS,
      externalId: { in: proof },
      OR: notOurs,
    },
    select: { sourceApp: true },
    distinct: ["sourceApp"],
  });
  for (const { sourceApp } of known) {
    await tx.mealEntry.updateMany({
      where: { userId, source: MEAL_SOURCE.SPARKYFITNESS, sourceApp },
      data: { sourceApp: stamp },
    });
    await tx.nutrientIntakeDay.updateMany({
      where: {
        userId,
        source: NUTRIENT_SOURCE.SPARKYFITNESS,
        nutrient: "water",
        externalSourceVersion: sourceApp,
      },
      data: { externalSourceVersion: stamp },
    });
  }
}
