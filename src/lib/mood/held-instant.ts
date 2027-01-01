/**
 * Two mood entries on one instant.
 *
 * One row holds a `(userId, date, moodLoggedAt)`. An entry with an id of its
 * own (`externalId`) that names an instant another row holds is either that
 * same mood under another id, or a second mood logged in the same moment,
 * which used to be answered `duplicate` without an id and was stored nowhere.
 * The second one moves forward to the first free millisecond, as an ad-hoc
 * dose does (`medications/ad-hoc-intake.ts`); no reader shows a millisecond.
 */
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

/** How far an entry may move off its instant: a second. */
const MAX_SHIFT_MS = 1_000;

export interface MoodIdentity {
  userId: string;
  source: string;
  externalId: string | null;
}

function isOwn(
  own: MoodIdentity,
  row: { source: string; externalId: string | null },
): boolean {
  return row.source === own.source && row.externalId === own.externalId;
}

/** The row on this instant, unless it is the entry's own. */
export async function otherMoodAt(
  own: MoodIdentity,
  at: { date: string; moodLoggedAt: Date },
) {
  const row = await prisma.moodEntry.findUnique({
    where: { userId_date_moodLoggedAt: { userId: own.userId, ...at } },
    select: {
      id: true,
      mood: true,
      source: true,
      externalId: true,
      deletedAt: true,
      appleHealthDeletedAt: true,
    },
  });
  return row && isOwn(own, row) ? null : row;
}

/** The first instant after `at` that no other row of the account holds. */
export async function nextFreeMoodInstant(
  own: MoodIdentity,
  at: Date,
  client: Prisma.TransactionClient = prisma,
): Promise<Date> {
  const from = at.getTime();
  const held = await client.moodEntry.findMany({
    where: {
      userId: own.userId,
      moodLoggedAt: { gt: at, lt: new Date(from + MAX_SHIFT_MS) },
    },
    select: { moodLoggedAt: true, source: true, externalId: true },
  });
  // Left out here and not in the query: SQL answers neither true nor false
  // for `NOT (source, externalId)` on a row whose id is null.
  const taken = new Set(
    held.filter((r) => !isOwn(own, r)).map((r) => r.moodLoggedAt.getTime()),
  );
  let free = from + 1;
  while (taken.has(free)) free += 1;
  if (free >= from + MAX_SHIFT_MS) {
    throw new Error("No free instant for a mood entry within a second");
  }
  return new Date(free);
}

/**
 * A deleted entry gives up its instant to a live one moved onto it or logged
 * on it: an edit and a create call this first. The key holds for deleted rows
 * too, so the write was refused by an entry nobody can see. It stays deleted,
 * one free millisecond on.
 */
export async function yieldDeletedMood(
  tx: Prisma.TransactionClient,
  userId: string,
  entry: { date?: unknown; moodLoggedAt?: unknown },
): Promise<void> {
  const { date, moodLoggedAt: at } = entry;
  if (typeof date !== "string" || !(at instanceof Date)) return;
  const deleted = await tx.moodEntry.findFirst({
    where: { userId, date, moodLoggedAt: at, deletedAt: { not: null } },
    select: { id: true, source: true, externalId: true },
  });
  if (!deleted) return;
  const moodLoggedAt = await nextFreeMoodInstant(
    { ...deleted, userId },
    at,
    tx,
  );
  await tx.moodEntry.update({
    where: { id: deleted.id },
    data: { moodLoggedAt },
  });
}
