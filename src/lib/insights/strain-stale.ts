/** How a deleted workout reaches the strain already stored for its day. */
import type { PrismaClient } from "@/generated/prisma/client";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";

/** The stamp of a stored impulse that no longer matches its day. */
export const STALE_STAMP = new Date(0);

/**
 * Tell the refresh that a day lost a workout. A deleted workout leaves no row
 * behind whose date could say so, so the delete takes the stamp off the
 * impulse the day stored; the refresh then scores the day again. The UTC day
 * and both its neighbours, which hold the person's day in any zone.
 */
export async function markStrainDaysStale(
  db: Pick<PrismaClient, "strainTrimpCache">,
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
}
