/**
 * A `stats:` total sent again unchanged: the row keeps everything but takes
 * the later time, or a total computed between the two and delivered late would
 * replace the confirmed one. The time is bookkeeping no client reads, so
 * `sync_version` and `updated_at` stay, and nothing downstream wakes up.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { clockHorizon } from "@/lib/measurements/computed-at";

export interface ConfirmedTotal {
  id: string;
  /** The stored value; a row that holds another one by now is left alone. */
  value: number;
  /** The time the row holds. */
  stored: Date | null;
  /** The time it was sent with now, if any. */
  sent: Date | string | null | undefined;
}

export async function confirmComputedAt(
  db: PrismaClient | Prisma.TransactionClient,
  userId: string,
  totals: readonly ConfirmedTotal[],
): Promise<void> {
  const later = totals.filter(
    (t): t is ConfirmedTotal & { sent: Date } =>
      t.sent instanceof Date && t.stored?.getTime() !== t.sent.getTime(),
  );
  if (later.length === 0) return;
  await db.$executeRaw`
    UPDATE "measurements" AS m
       SET "stats_computed_at" = u."at"::timestamp(3)
      FROM unnest(
             ${later.map((t) => t.id)}::text[],
             ${later.map((t) => t.value)}::float8[],
             ${later.map((t) => t.sent.toISOString())}::text[]
           ) AS u("id", "value", "at")
     WHERE m."id" = u."id"
       AND m."user_id" = ${userId}
       AND m."value" = u."value"
       AND (m."stats_computed_at" IS NULL
         OR m."stats_computed_at" < u."at"::timestamp(3)
         OR m."stats_computed_at" > ${clockHorizon().toISOString()}::timestamp(3))`;
}
