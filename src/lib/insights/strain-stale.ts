/**
 * The two marks a stored daily result can carry instead of the moment its
 * inputs were read. Both bring the day up on the next pass; they differ in
 * what that pass may do.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { readingDayKey } from "@/lib/tz/reading-zone";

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
 * The zone whose day a stored score describes. Before 1.51 every score was
 * filed under the UTC day, and its row names no zone.
 */
export function filedZone(row: { timeZone: string | null } | null): string {
  return row?.timeZone ?? "UTC";
}

/**
 * Tell the refresh that a day lost a workout. A deleted workout leaves no row
 * behind whose date could say so, so the delete marks the impulse and the
 * score of the one day that held it. The days beside it lost nothing. They
 * are only read again, because a copy of the workout from another source may
 * lie across midnight and count there now.
 */
export async function markStrainDaysStale(
  db: Pick<PrismaClient, "strainTrimpCache" | "measurement">,
  userId: string,
  startedAts: readonly Date[],
): Promise<void> {
  if (startedAts.length === 0) return;
  // The UTC day and both its neighbours hold the person's day in any zone.
  const days = [
    ...new Set(
      startedAts.flatMap((at) => {
        const key = userDayKey(at, "UTC");
        return [shiftDateKey(key, -1), key, shiftDateKey(key, 1)];
      }),
    ),
  ];
  const score = {
    userId,
    type: "STRAIN_SCORE" as const,
    source: "COMPUTED" as const,
  };
  const idOf = (day: string) => `strain:${day}`;
  const rows = await db.measurement.findMany({
    where: { ...score, externalId: { in: days.map(idOf) } },
    select: { externalId: true, timeZone: true },
  });
  const stale = days.filter((day) => {
    const row = rows.find((r) => r.externalId === idOf(day));
    return (
      row !== undefined &&
      startedAts.some((at) => readingDayKey(at, row.timeZone, "UTC") === day)
    );
  });
  if (stale.length > 0) {
    await db.strainTrimpCache.updateMany({
      where: { userId, day: { in: stale } },
      data: { updatedAt: STALE_STAMP },
    });
    await db.measurement.updateMany({
      where: { ...score, externalId: { in: stale.map(idOf) } },
      data: { statsComputedAt: STALE_STAMP },
    });
  }
  await db.measurement.updateMany({
    where: {
      ...score,
      externalId: {
        in: days.filter((day) => !stale.includes(day)).map(idOf),
      },
      // A deletion's mark says more than this one.
      statsComputedAt: { gt: LOOK_AGAIN_STAMP },
    },
    data: { statsComputedAt: LOOK_AGAIN_STAMP },
  });
}
