/**
 * Which stored nights count as hot, for the overview's
 * `latestDay.hotNight` and the Coach and MCP `summary.hotNights`: one read,
 * one rule (`hotNightDates` in `day-flags.ts`), so the chip and the count
 * cannot disagree (#2138).
 *
 * The place of a night is its sealed coarse location, opened here and reduced
 * to a key; neither the location nor the key leaves this module. Every reader
 * of a warm-night verdict goes through here; `hot-night-readers-guard.test.ts`
 * keeps it that way.
 */
import { prisma } from "@/lib/db";
import {
  HOT_NIGHT_REFERENCE_FROM_DAYS,
  hotNightDates,
} from "@/lib/environment/day-flags";
import { readLocation } from "@/lib/environment/location-cipher";
import { roundCoarse } from "@/lib/environment/open-meteo";
import { daysBetweenDateKeys, shiftDateKey } from "@/lib/tz/format";

/**
 * The hot nights among the stored days from `from` through `through`
 * (YYYY-MM-DD, inclusive), each judged by `hotNightDates`. Reads only the
 * window the rule needs: the range plus the year before it, at most one row
 * a day, so the cost follows the range and not the length of the history.
 */
export async function readHotNightDates(
  userId: string,
  from: string,
  through: string,
): Promise<Set<string>> {
  const readFrom = shiftDateKey(from, -HOT_NIGHT_REFERENCE_FROM_DAYS);
  const rows = await prisma.environmentContext.findMany({
    where: {
      userId,
      date: { gte: readFrom, lte: through },
      tempMin: { not: null },
    },
    orderBy: { date: "asc" },
    take: daysBetweenDateKeys(readFrom, through) + 1,
    select: { date: true, tempMin: true, locationEncrypted: true },
  });
  const hot = hotNightDates(
    rows.map((row) => {
      const location = readLocation(row.locationEncrypted);
      return {
        date: row.date,
        tempMin: row.tempMin,
        place: location
          ? `${roundCoarse(location.lat)},${roundCoarse(location.lon)}`
          : null,
      };
    }),
  );
  for (const date of hot) if (date < from) hot.delete(date);
  return hot;
}

/** Whether the stored night of `date` counts as hot, by the same read. */
export async function isHotNightOn(
  userId: string,
  date: string,
): Promise<boolean> {
  return (await readHotNightDates(userId, date, date)).has(date);
}
