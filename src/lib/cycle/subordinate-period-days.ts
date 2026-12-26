/**
 * Period days a wearable reports (Garmin, Oura), written as a SUBORDINATE
 * source.
 *
 * `CycleDayLog` holds one canonical row per `(userId, date)`, and the shared
 * upsert (`./day-log-write.ts`) partial-merges a re-post over whatever is
 * stored regardless of source. An hourly poll going through it would demote a
 * day the person logged themselves (their HEAVY re-tagged LIGHT on the next
 * tick). So a wearable day is only ever CREATED, when no row exists for that
 * date at all, and never updated.
 *
 * What the shared upsert does beyond the row itself happens here too, through
 * the same functions: a created day is attributed to the cycle it falls in,
 * and a first bleeding day opens its cycle (`ensureCycleForBleedingDay`),
 * which closes the cycle before it and takes its own end from the one after
 * it. Without that a period imported from a watch was a run of rows the
 * engine never read: no cycle start, no lengths, no forecast.
 */
import { prisma } from "@/lib/db";
import { getEvent } from "@/lib/logging/context";
import { DEFAULT_TIMEZONE, userDayKey } from "@/lib/tz/format";
import type { FlowLevel } from "@/generated/prisma/client";

import { ensureCycleForBleedingDay } from "./cycle-boundaries";
import { unlessCycleDeleted } from "./deletion-guard";
import { purgeLimit } from "./stored-data";
import { findOwningCycleId } from "./cycle-attribution";

/** The wearables that write period days under this rule. */
export type SubordinateCycleSource = "GARMIN" | "OURA";

/**
 * The conservative "logged, intensity unknown" level: a detected bleeding day
 * is at least light, never invented as MEDIUM or HEAVY.
 */
export const SUBORDINATE_PERIOD_FLOW: FlowLevel = "LIGHT";

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

/**
 * Create the period days no row covers yet, oldest first, each attributed to
 * its cycle, and open the cycle a first bleeding day starts. Returns how many
 * rows were created. Days before the day the person deleted all cycle data
 * stay out: the wearable repeats the running cycle on every poll, and the
 * purge would be undone within the hour (`stored-data.ts`).
 */
export async function createSubordinatePeriodDays(
  userId: string,
  source: SubordinateCycleSource,
  days: readonly string[],
): Promise<number> {
  if (days.length === 0) return 0;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      timezone: true,
      cycleProfile: {
        select: { dataDeletedAt: true, dataDeletionMark: true },
      },
    },
  });
  const tz = user?.timezone ?? null;
  const deletedAt = purgeLimit(user?.cycleProfile?.dataDeletedAt);
  const firstDay = deletedAt
    ? userDayKey(deletedAt, tz ?? DEFAULT_TIMEZONE)
    : null;
  const mark = user?.cycleProfile?.dataDeletionMark ?? null;
  let created = 0;
  for (const day of [...new Set(days)].sort()) {
    if (firstDay !== null && day < firstDay) continue;
    try {
      const written = await unlessCycleDeleted(userId, mark, async (tx) => {
        await tx.cycleDayLog.create({
          data: {
            userId,
            date: day,
            tz,
            source,
            flow: SUBORDINATE_PERIOD_FLOW,
            cycleId: await findOwningCycleId(userId, day, tx),
          },
        });
        // After the create, so the opened cycle claims the row just written.
        await ensureCycleForBleedingDay(
          userId,
          day,
          tz,
          { flow: SUBORDINATE_PERIOD_FLOW, intermenstrualBleeding: false },
          tx,
        );
        return true;
      });
      // The person deleted all cycle data while this ran.
      if (written === null) break;
    } catch (err) {
      // A row already exists: the person's own, an import's, or this
      // source's earlier write. A wearable never overwrites.
      if (isUniqueViolation(err)) continue;
      getEvent()?.addWarning(
        `${source.toLowerCase()}: cycle day-log create failed for ${userId} ${day}: ${err}`,
      );
      continue;
    }
    created += 1;
  }
  return created;
}

/**
 * Stamp the last day of a finished period on the cycle that opens at
 * `start`, when that cycle has no period end yet and the wearable opened it:
 * its first day is the wearable's own live row. A cycle the person opened
 * herself on that date carries her account of the period (her days, her end
 * or none yet), and a wearable never writes over it. An end already set, by
 * her or an earlier pass, stays. Returns whether a stamp was written.
 */
export async function stampSubordinatePeriodEnd(
  userId: string,
  source: SubordinateCycleSource,
  start: string,
  lastDay: string,
): Promise<boolean> {
  if (lastDay < start) return false;
  const stamped = await prisma.menstrualCycle.updateMany({
    where: {
      userId,
      startDate: start,
      deletedAt: null,
      periodEndDate: null,
      dayLogs: {
        some: { userId, date: start, source, deletedAt: null },
      },
    },
    data: { periodEndDate: lastDay, syncVersion: { increment: 1 } },
  });
  return stamped.count > 0;
}
