/**
 * Starting, reading and ending the guided home blood pressure week.
 *
 * At most one week runs per record. Whether one runs is worked out from its
 * readings, so no unique index can hold it: the start takes a lock per record
 * and decides under it.
 */

import { prisma } from "@/lib/db";
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import {
  DEFAULT_TIMEZONE,
  daysBetweenDateKeys,
  userDayKey,
  validTimezoneOr,
} from "@/lib/tz/format";
import type { BpHomeWeekStart } from "@/lib/validations/bp-home-week";

import { readBpHomeWeek, readLatestBpHomeWeek, type BpWeekDb } from "./read";
import { BP_WEEK_DAYS, bpWeekStartDay, type BpHomeWeekView } from "./rule";
import { noteBpWeekZone } from "./zone-history";

/** How long a finished week stays on the page: until the visit is behind. */
export const BP_WEEK_VISIBLE_DAYS = 30;

/** What the page shows: the running week, or one that ended recently. */
export async function currentBpHomeWeek(
  userId: string,
  now: Date,
): Promise<BpHomeWeekView | null> {
  const week = await readLatestBpHomeWeek(userId, now);
  if (!week || week.status === "active") return week;
  const since = daysBetweenDateKeys(
    week.endDay,
    userDayKey(now, week.timeZone),
  );
  return since <= BP_WEEK_VISIBLE_DAYS ? week : null;
}

/** Whether a week is planned or running. */
export async function hasActiveBpHomeWeek(
  userId: string,
  now: Date,
  db: BpWeekDb = prisma,
): Promise<boolean> {
  const latest = await readLatestBpHomeWeek(userId, now, db);
  return latest?.status === "active";
}

export async function startBpHomeWeek(
  userId: string,
  input: BpHomeWeekStart,
  timeZone: string,
  now: Date,
): Promise<BpHomeWeekView | "already-active"> {
  const zone = validTimezoneOr(timeZone, DEFAULT_TIMEZONE);
  const startDay = bpWeekStartDay(input.startDay, now, zone);
  return prisma.$transaction(async (tx) => {
    // `pg_advisory_xact_lock` returns void, which the client cannot read.
    await tx.$queryRaw`
      SELECT 1 AS locked
      FROM pg_advisory_xact_lock(hashtextextended(${`bp-home-week:${userId}`}, 0))
    `;
    const latest = await readLatestBpHomeWeek(userId, now, tx);
    if (latest?.status === "active") return "already-active" as const;
    const { id } = await tx.bpHomeWeek.create({
      data: {
        userId,
        startDay: dayKeyAsUtcMidnight(startDay),
        plannedDays: BP_WEEK_DAYS,
        timeZone: zone,
        morningHour: input.morningHour,
        eveningHour: input.eveningHour,
        reminders: input.reminders,
      },
    });
    // `timeZone` was read before this, and is cached: the profile may have
    // moved on since.
    await noteBpWeekZone(tx, userId, now);
    const week = await tx.bpHomeWeek.findUniqueOrThrow({ where: { id } });
    return readBpHomeWeek(week, now, tx);
  });
}

/** Ends a running week. A second call answers the same cancelled week. */
export async function cancelBpHomeWeek(
  userId: string,
  id: string,
  now: Date,
): Promise<BpHomeWeekView | "not-found" | "not-active"> {
  const week = await prisma.bpHomeWeek.findFirst({ where: { id, userId } });
  if (!week) return "not-found";
  if (week.cancelledAt) return readBpHomeWeek(week, now);
  const view = await readBpHomeWeek(week, now);
  if (view.status !== "active") return "not-active";
  // Two cancels at once: the first instant stands.
  await prisma.bpHomeWeek.updateMany({
    where: { id, userId, cancelledAt: null },
    data: { cancelledAt: now },
  });
  return readBpHomeWeek(
    await prisma.bpHomeWeek.findUniqueOrThrow({ where: { id } }),
    now,
  );
}
