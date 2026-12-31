/**
 * The two marks a stored daily result can carry instead of the moment its
 * inputs were read. Both bring the day up on the next pass; they differ in
 * what that pass may do.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";

/** The person took a workout away: the result may be lowered or removed. */
export const STALE_STAMP = new Date(0);
/**
 * The day is to be read again, in another zone or with another profile. No
 * input was taken away, so a result that cannot be worked out again stays.
 */
export const LOOK_AGAIN_STAMP = new Date(1);

/** Whether a stamp is one of the marks and not a moment. */
export function isMark(at: number): boolean {
  return at <= LOOK_AGAIN_STAMP.getTime();
}

/**
 * Tell the refresh that a day lost a workout. A deleted workout leaves no row
 * behind whose date could say so, so the delete marks the impulse and the
 * score the day stored; the refresh then scores the day again. The UTC day
 * and both its neighbours, which hold the person's day in any zone.
 */
export async function markStrainDaysStale(
  db: Pick<PrismaClient, "strainTrimpCache" | "measurement">,
  userId: string,
  startedAts: readonly Date[],
): Promise<void> {
  if (startedAts.length === 0) return;
  const days = new Set(
    startedAts.flatMap((at) => {
      const key = userDayKey(at, "UTC");
      return [shiftDateKey(key, -1), key, shiftDateKey(key, 1)];
    }),
  );
  await db.strainTrimpCache.updateMany({
    where: { userId, day: { in: [...days] } },
    data: { updatedAt: STALE_STAMP },
  });
  await db.measurement.updateMany({
    where: {
      userId,
      type: "STRAIN_SCORE",
      source: "COMPUTED",
      externalId: { in: [...days].map((day) => `strain:${day}`) },
    },
    data: { statsComputedAt: STALE_STAMP },
  });
}
