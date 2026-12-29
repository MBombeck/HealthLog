/**
 * The one order in which a transaction locks a visit and its reminder: the
 * visit's row first, the reminder second.
 *
 * Two transactions that take the two rows in different orders wait for each
 * other until Postgres throws one of them out, which reached the person as a
 * 500. Three kinds of write reach the pair from the reminder's side and take
 * the visit here before they start:
 *
 *   - deleting a visit, which retires its reminder first;
 *   - deleting a reminder outright (its own route, the tombstone purge):
 *     `encounters.reminder_id` is set to NULL by the foreign key, an update of
 *     the visit after the reminder is held;
 *   - replacing or erasing the whole account (restore, both data wipes,
 *     account deletion), which goes through the tables in its own order.
 *
 * Writes that touch only the reminder (the reminder job, satisfying, snoozing)
 * hold no visit and need nothing here.
 *
 * `FOR NO KEY UPDATE`, the lock an ordinary update takes: writers of one visit
 * still take turns, and filing a dose, a document or a question against the
 * visit, whose foreign key only asks that the visit exists, never waits.
 * What that leaves open: a dose filed at a visit that then settles the visit's
 * own reminder can still meet a wipe or a restore, and one of the two rolls
 * back. `FOR UPDATE` in `lockAccountVisits` would close it, and would make
 * every row filed at a visit wait for the whole wipe and then fail.
 */
import type { EncounterStatus, Prisma } from "@/generated/prisma/client";

type LockClient = Pick<Prisma.TransactionClient, "$queryRaw">;

/** Lock the caller's live visit; null when there is none. */
export async function lockVisit(
  tx: LockClient,
  { userId, encounterId }: { userId: string; encounterId: string },
): Promise<{ status: EncounterStatus; occurredAt: Date } | null> {
  const [visit] = await tx.$queryRaw<
    Array<{ status: EncounterStatus; occurredAt: Date }>
  >`
    SELECT "status"::text AS "status", "occurred_at" AS "occurredAt"
      FROM "encounters"
     WHERE "id" = ${encounterId}
       AND "user_id" = ${userId}
       AND "deleted_at" IS NULL
       FOR NO KEY UPDATE`;
  return visit ?? null;
}

/** Lock every visit that names one of these reminders, deleted ones too. */
export async function lockVisitsOfReminders(
  tx: LockClient,
  userId: string,
  reminderIds: readonly string[],
): Promise<void> {
  await tx.$queryRaw`
    SELECT 1 AS "locked"
      FROM "encounters"
     WHERE "user_id" = ${userId}
       AND "reminder_id" = ANY(${[...reminderIds]}::text[])
     ORDER BY "id"
       FOR NO KEY UPDATE`;
}

/** Lock every visit of the account, deleted ones too. */
export async function lockAccountVisits(
  tx: LockClient,
  userId: string,
): Promise<void> {
  await tx.$queryRaw`
    SELECT 1 AS "locked"
      FROM "encounters"
     WHERE "user_id" = ${userId}
     ORDER BY "id"
       FOR NO KEY UPDATE`;
}
