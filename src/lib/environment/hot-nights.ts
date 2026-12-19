/**
 * Which stored nights count as hot, for the overview's
 * `latestDay.hotNight` and the Coach and MCP `summary.hotNights`: one read,
 * one rule (`hotNightDates` in `day-flags.ts`), so the chip and the count
 * cannot disagree (#2138).
 *
 * The place of a night is its sealed coarse location, opened here and reduced
 * to a key; neither the location nor the key leaves this module.
 */
import { prisma } from "@/lib/db";
import { hotNightDates, type StoredNight } from "@/lib/environment/day-flags";
import { readLocation } from "@/lib/environment/location-cipher";
import { roundCoarse } from "@/lib/environment/open-meteo";

/** A stored row as the rule reads it: the sealed place reduced to a key. */
export function storedNightOf(row: {
  date: string;
  tempMin: number | null;
  locationEncrypted: Uint8Array | null;
}): StoredNight {
  const location = readLocation(row.locationEncrypted);
  return {
    date: row.date,
    tempMin: row.tempMin,
    place: location
      ? `${roundCoarse(location.lat)},${roundCoarse(location.lon)}`
      : null,
  };
}

/**
 * The hot nights among the stored days up to and including `through`
 * (YYYY-MM-DD), each judged against the earlier stored nights at its place.
 */
export async function readHotNightDates(
  userId: string,
  through: string,
): Promise<Set<string>> {
  const rows = await prisma.environmentContext.findMany({
    where: { userId, date: { lte: through }, tempMin: { not: null } },
    orderBy: { date: "asc" },
    select: { date: true, tempMin: true, locationEncrypted: true },
  });
  return hotNightDates(rows.map(storedNightOf));
}
