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
import { prisma } from "@/lib/db";

/** How far an entry may move off its instant: a second. */
const MAX_SHIFT_MS = 1_000;

export interface MoodIdentity {
  userId: string;
  source: string;
  externalId: string;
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
  return row?.source === own.source && row.externalId === own.externalId
    ? null
    : row;
}

/** The first instant after `at` that no other row of the account holds. */
export async function nextFreeMoodInstant(
  own: MoodIdentity,
  at: Date,
): Promise<Date> {
  const from = at.getTime();
  const held = await prisma.moodEntry.findMany({
    where: {
      userId: own.userId,
      moodLoggedAt: { gt: at, lt: new Date(from + MAX_SHIFT_MS) },
      NOT: { source: own.source, externalId: own.externalId },
    },
    select: { moodLoggedAt: true },
  });
  const taken = new Set(held.map((r) => r.moodLoggedAt.getTime()));
  let free = from + 1;
  while (taken.has(free)) free += 1;
  if (free >= from + MAX_SHIFT_MS) {
    throw new Error("No free instant for a mood entry within a second");
  }
  return new Date(free);
}
