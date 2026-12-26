/**
 * Which zone the profile was set to when a reading of a week was taken.
 *
 * A reading without a zone of its own is read on the profile's clock, and a
 * journey moves that one during the week. The reading may arrive long after
 * it was taken, from a cuff that syncs only at the hotel or back home, so the
 * zone the profile has on arrival says nothing. The week keeps each change
 * with its instant instead, and the zone is looked up by `measuredAt` on every
 * read: no way in has to know about it, and nothing is written to a reading.
 */
import { z } from "zod/v4";

import type { Prisma } from "@/generated/prisma/client";
import { isValidTimezone, shiftDateKey, userDayKey } from "@/lib/tz/format";
import { isoDateTime } from "@/lib/validations/datetime";

import { BP_WEEK_DAYS, type BpWeekZoneChange } from "./rule";

const storedChange = z.object({
  at: isoDateTime({ offset: false }),
  timeZone: z.string().refine(isValidTimezone),
});

/** The stored changes, oldest first; an entry that is none is left out. */
export function bpWeekZoneChanges(
  stored: Prisma.JsonValue,
): BpWeekZoneChange[] {
  return (Array.isArray(stored) ? stored : [])
    .flatMap((entry) => storedChange.safeParse(entry).data ?? [])
    .map(({ at, timeZone }) => ({ at: new Date(at), timeZone }))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

/**
 * Notes the zone the profile is set to now on every week that is planned or
 * running. Does nothing where the week's newest zone is that one already, so
 * it can be called after any write that may have moved it.
 */
export async function noteBpWeekZone(
  db: Pick<Prisma.TransactionClient, "$executeRaw">,
  userId: string,
  now: Date,
): Promise<void> {
  // A day of room: the zones differ, and the last evening runs to 04:00.
  const oldestStart = shiftDateKey(userDayKey(now, "UTC"), -BP_WEEK_DAYS - 1);
  await db.$executeRaw`
    UPDATE bp_home_weeks AS w
    SET zone_changes = w.zone_changes || jsonb_build_array(
          jsonb_build_object('at', ${now.toISOString()}::text, 'timeZone', u.timezone)
        )
    FROM users AS u
    WHERE u.id = w.user_id
      AND w.user_id = ${userId}
      AND w.cancelled_at IS NULL
      AND w.start_day >= ${oldestStart}::date
      AND COALESCE(w.zone_changes -> -1 ->> 'timeZone', w.time_zone) <> u.timezone
  `;
}
