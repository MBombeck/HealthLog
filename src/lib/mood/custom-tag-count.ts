/**
 * How many custom mood tags a person holds, the one count every limit in
 * `custom-tag-limits.ts` is checked against: their own active tags, of any
 * kind. The hand-made route, the Daylio import and the JSON import all count
 * this way, and the imports take `lockOwnCustomTags` around the count and
 * the write, so two imports at once cannot both pass the same ceiling.
 */
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

type Db = Prisma.TransactionClient | typeof prisma;

export function countOwnCustomTags(userId: string, db: Db = prisma) {
  return db.moodTag.count({ where: { userId, isActive: true } });
}

/** Holds the person's custom-tag writes until the transaction ends. */
export async function lockOwnCustomTags(
  userId: string,
  tx: Prisma.TransactionClient,
): Promise<void> {
  await tx.$queryRaw(
    Prisma.sql`SELECT 1 AS "locked" FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`mood-tags|${userId}`}, 0))) AS lock`,
  );
}
