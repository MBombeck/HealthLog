/**
 * The zone of a blood pressure reading taken away from home during a week.
 *
 * A reading without a zone is read on the clock of the week it falls in,
 * which is the profile's from the day the week began. Once the profile has
 * moved to another zone that clock is wrong for whatever is measured from
 * then on, so a new reading that names no zone is stored with the profile's.
 * Rows already stored are left alone: they were taken before the move.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { dateOnlyKey, dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import {
  READING_ZONE_SLACK_MS,
  isStorableTimeZone,
} from "@/lib/tz/reading-zone";

import { BP_WEEK_DAYS, bpWeekBounds } from "./rule";

type NewReading = {
  type: string;
  measuredAt: Date;
  timeZone?: string | null;
};

const isOpen = (row: NewReading) =>
  !row.timeZone &&
  (row.type === "BLOOD_PRESSURE_SYS" || row.type === "BLOOD_PRESSURE_DIA");

/** `rows` as they are to be inserted, the profile's zone filled in where due. */
export async function withBpWeekZone<T extends NewReading>(
  db: Pick<PrismaClient, "bpHomeWeek">,
  userId: string,
  rows: readonly T[],
): Promise<Array<T & { timeZone?: string | null }>> {
  const times = rows.filter(isOpen).map((row) => row.measuredAt.getTime());
  if (times.length === 0) return [...rows];
  const dayOf = (pick: (a: number, b: number) => number) =>
    userDayKey(new Date(times.reduce((a, b) => pick(a, b))), "UTC");
  // A day of room on either side: the zones differ, and days start at 04:00.
  const weeks = await db.bpHomeWeek.findMany({
    where: {
      userId,
      cancelledAt: null,
      startDay: {
        gte: dayKeyAsUtcMidnight(
          shiftDateKey(dayOf(Math.min), -BP_WEEK_DAYS - 1),
        ),
        lte: dayKeyAsUtcMidnight(shiftDateKey(dayOf(Math.max), 1)),
      },
    },
    select: {
      startDay: true,
      plannedDays: true,
      timeZone: true,
      user: { select: { timezone: true } },
    },
  });
  const zone = weeks[0]?.user.timezone;
  if (!zone || !isStorableTimeZone(zone)) return [...rows];
  const spans = weeks
    .filter((week) => week.timeZone !== zone)
    .map((week) =>
      bpWeekBounds({ ...week, startDay: dateOnlyKey(week.startDay) }),
    );
  const inWeek = (at: number) =>
    spans.some(
      ({ start, end }) =>
        at >= start.getTime() - READING_ZONE_SLACK_MS &&
        at < end.getTime() + READING_ZONE_SLACK_MS,
    );
  return rows.map((row) =>
    isOpen(row) && inWeek(row.measuredAt.getTime())
      ? { ...row, timeZone: zone }
      : row,
  );
}
