/**
 * The night ratings of a JSON import (`POST /api/import`).
 *
 * A rating has one writer, `writeSleepRating`, which keys the row on the
 * night (`sleep-rating:<wake day>`, MANUAL) so the night card, the morning
 * question and the coach find it. Neither the JSON export nor the portable
 * backup carries that key, and the generic measurement path refuses the type,
 * so a file holding one rated night used to be refused whole. Each rating is
 * handed to the same writer instead, which also places it in time the way the
 * route does (the main sleep's end, else noon of the wake day). That is why
 * the ratings go in after the file's other readings: the nights they belong
 * to are in the account by then.
 *
 * The night is the one the row's key names (a disaster-recovery file), else
 * the day of its instant in the account's zone. A night after today is skipped, as the route refuses it.
 * The route's one-year floor is not applied: it bounds a new diary entry,
 * and an archive of older nights is still the person's own record. A night
 * the account already holds with the same rating is left alone, so the
 * account's own file coming back writes nothing. The ratings count against
 * the file's measurement limit (`POST /api/import`), since they arrive as
 * measurements.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { readSleepRatings, writeSleepRating } from "@/lib/sleep/rating";
import { SLEEP_RATING_TYPE } from "@/lib/sleep/rating-levels";
import { userDayKey } from "@/lib/tz/format";
import { resolveUserTimezone } from "@/lib/tz/resolver";

import { jsonImportSleepRatingSchema } from "./schema";
import type { JsonImportTally } from "./tally";

export async function importJsonSleepRatings(
  userId: string,
  rows: readonly unknown[],
  tally: JsonImportTally,
): Promise<Array<{ type: MeasurementType; measuredAt: Date }>> {
  if (rows.length === 0) return [];
  const tz = await resolveUserTimezone(userId);
  const today = userDayKey(new Date(), tz);
  const byNight = new Map<string, number>();
  for (const raw of rows) {
    const parsed = jsonImportSleepRatingSchema.safeParse(raw);
    if (!parsed.success) {
      tally.stats.skipped++;
      continue;
    }
    const { measuredAt, value } = parsed.data;
    const night = parsed.data.night ?? userDayKey(measuredAt, tz);
    if (night > today || byNight.has(night)) {
      tally.stats.skipped++;
      continue;
    }
    byNight.set(night, value);
  }

  const held = await readSleepRatings(userId, [...byNight.keys()]);
  // One read for the file, not one per night.
  const priorityJson =
    byNight.size > 0 ? await loadUserSourcePriority(userId) : null;
  const touched: Array<{ type: MeasurementType; measuredAt: Date }> = [];
  for (const [wakeDay, rating] of byNight) {
    if (held.get(wakeDay) === rating) continue;
    try {
      const { measuredAt } = await writeSleepRating({
        userId,
        wakeDay,
        rating,
        tz,
        priorityJson,
      });
      touched.push({ type: SLEEP_RATING_TYPE, measuredAt });
      tally.stats.measurements++;
    } catch {
      tally.writeFailed = true;
      break;
    }
  }
  return touched;
}
