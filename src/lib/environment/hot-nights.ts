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
  HOT_NIGHT_MIN_C,
  HOT_NIGHT_RECENT_FROM_DAYS,
  HOT_NIGHT_SEASON_HALF_WIDTH_DAYS,
  HOT_NIGHT_SEASON_YEARS,
  hotNightDates,
} from "@/lib/environment/day-flags";
import { readLocation } from "@/lib/environment/location-cipher";
import { roundCoarse } from "@/lib/environment/open-meteo";
import { daysBetweenDateKeys, shiftDateKey } from "@/lib/tz/format";

/**
 * The date ranges the rule reads to judge the nights `from` through
 * `through`: the range itself with the stand-in year before it, and the same
 * season (±15 days) in each earlier year it compares with. Ranges that touch
 * are merged. Pure, exported for the tests.
 */
export function hotNightReadRanges(
  from: string,
  through: string,
): Array<{ gte: string; lte: string }> {
  const half = HOT_NIGHT_SEASON_HALF_WIDTH_DAYS;
  const ranges = [
    {
      gte: shiftDateKey(
        from,
        -Math.max(HOT_NIGHT_RECENT_FROM_DAYS, 365 + half),
      ),
      lte: through,
    },
  ];
  for (let year = 2; year <= HOT_NIGHT_SEASON_YEARS; year += 1) {
    ranges.push({
      gte: shiftDateKey(from, -(year * 365 + half)),
      lte: shiftDateKey(through, -(year * 365) + half),
    });
  }
  ranges.sort((a, b) => a.gte.localeCompare(b.gte));
  const merged: Array<{ gte: string; lte: string }> = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && shiftDateKey(last.lte, 1) >= range.gte) {
      if (range.lte > last.lte) last.lte = range.lte;
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

/**
 * The hot nights among the stored days from `from` through `through`
 * (YYYY-MM-DD, inclusive), each judged by `hotNightDates`. Reads only the
 * ranges the rule compares with (`hotNightReadRanges`), at most one row a
 * day: for one night about 410 rows, never the whole history.
 */
export async function readHotNightDates(
  userId: string,
  from: string,
  through: string,
): Promise<Set<string>> {
  const ranges = hotNightReadRanges(from, through);
  const rows = await prisma.environmentContext.findMany({
    where: {
      userId,
      tempMin: { not: null },
      OR: ranges.map((range) => ({ date: range })),
    },
    orderBy: { date: "asc" },
    take: ranges.reduce(
      (sum, range) => sum + daysBetweenDateKeys(range.gte, range.lte) + 1,
      0,
    ),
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

/**
 * Whether the stored night of `date`, with its minimum `tempMin`, counts as
 * hot, by the same read. A night below the 20 °C floor is decided without
 * reading its reference: the rule (`isHotNight`) never flags one.
 */
export async function isHotNightOn(
  userId: string,
  date: string,
  tempMin: number | null,
): Promise<boolean> {
  if (tempMin == null || tempMin < HOT_NIGHT_MIN_C) return false;
  return (await readHotNightDates(userId, date, date)).has(date);
}
