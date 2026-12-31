/**
 * Loads a stored home blood pressure week and works it out (`rule.ts`).
 *
 * The rows are the record's own blood-pressure measurements around the week,
 * each with its source's place on the account's order; the rule picks one
 * source a window from them. The pulse is the time of day read's
 * (`readPulseForReadings`).
 */
import type { BpHomeWeek, PrismaClient } from "@/generated/prisma/client";
import { sourceLadderOfType } from "@/lib/analytics/source-rank-sql";
import { pregnancyDayTest } from "@/lib/cycle/pregnancy-context";
import { prisma } from "@/lib/db";
import { CLINIC_SOURCE } from "@/lib/measurements/clinic-readings";
import { readPulseForReadings } from "@/lib/measurements/series/read-bp-time-of-day";
import { VALUE_RANGES } from "@/lib/measurements/value-ranges";
import { ageInYears, dateOnlyKey } from "@/lib/tz/date-only";
import { shiftDateKey, validTimezoneOr } from "@/lib/tz/format";
import { READING_ZONE_SLACK_MS } from "@/lib/tz/reading-zone";

import {
  bpWeekBounds,
  computeBpHomeWeek,
  type BpHomeWeekFacts,
  type BpHomeWeekView,
  type BpWeekRow,
} from "./rule";
import { bpWeekZoneChanges } from "./zone-history";

export type BpWeekDb = Pick<
  PrismaClient,
  "$queryRaw" | "bpHomeWeek" | "cycleProfile" | "measurement" | "user"
>;

/** The paper's threshold is for adults; children are read by percentile. */
const REFERENCE_MIN_AGE = 18;

const BP_TYPES = ["BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA"] as const;

export function bpWeekFacts(row: BpHomeWeek): BpHomeWeekFacts {
  return {
    id: row.id,
    startDay: dateOnlyKey(row.startDay),
    plannedDays: row.plannedDays,
    timeZone: row.timeZone,
    zoneChanges: bpWeekZoneChanges(row.zoneChanges),
    morningHour: row.morningHour,
    eveningHour: row.eveningHour,
    reminders: row.reminders,
    cancelledAt: row.cancelledAt,
  };
}

async function readRows(
  db: BpWeekDb,
  userId: string,
  week: BpHomeWeekFacts,
  priorityJson: unknown,
): Promise<BpWeekRow[]> {
  const { start, end } = bpWeekBounds(week);
  const ladder: readonly string[] = sourceLadderOfType(
    "BLOOD_PRESSURE_SYS",
    priorityJson,
  );
  const rows = await db.measurement.findMany({
    where: {
      userId,
      deletedAt: null,
      // Taken in an office, not at home (`clinic-readings.ts`).
      source: { not: CLINIC_SOURCE },
      measuredAt: {
        gte: new Date(start.getTime() - READING_ZONE_SLACK_MS),
        lt: new Date(end.getTime() + READING_ZONE_SLACK_MS),
      },
      OR: BP_TYPES.map((type) => ({
        type,
        value: { gte: VALUE_RANGES[type].min },
      })),
    },
    orderBy: [{ measuredAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      type: true,
      value: true,
      measuredAt: true,
      source: true,
      deviceType: true,
      recordingMethod: true,
      timeZone: true,
    },
  });
  return rows.map((row) => {
    const rank = ladder.indexOf(row.source);
    return {
      ...row,
      type: row.type as BpWeekRow["type"],
      // A source off the order comes after every one on it.
      sourceRank: rank < 0 ? ladder.length : rank,
    };
  });
}

/** The record's stored weeks, each worked out as of `now`. */
export async function readBpHomeWeeks(
  userId: string,
  weeks: readonly BpHomeWeek[],
  now: Date,
  db: BpWeekDb = prisma,
): Promise<BpHomeWeekView[]> {
  if (weeks.length === 0) return [];
  const [user, pregnantOn, newest] = await Promise.all([
    db.user.findUnique({
      where: { id: userId },
      select: { dateOfBirth: true, sourcePriorityJson: true, timezone: true },
    }),
    pregnancyDayTest(db, userId),
    // A cancelled one counts too: it could begin only once this one was over.
    db.bpHomeWeek.findFirst({
      where: { userId },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
  ]);
  const views: BpHomeWeekView[] = [];
  for (const row of weeks) {
    const week = bpWeekFacts(row);
    const rows = await readRows(
      db,
      userId,
      week,
      user?.sourcePriorityJson ?? null,
    );
    const pulseBySystolicId = await readPulseForReadings(
      userId,
      rows.filter((r) => r.type === "BLOOD_PRESSURE_SYS").map((r) => r.id),
      db,
    );
    const age = ageInYears(
      user?.dateOfBirth,
      week.timeZone,
      bpWeekBounds(week).start,
    );
    const pregnant = Array.from({ length: week.plannedDays }, (_, i) =>
      shiftDateKey(week.startDay, i),
    ).some(pregnantOn);
    views.push(
      computeBpHomeWeek({
        week,
        rows,
        pulseBySystolicId,
        now,
        profileZone: validTimezoneOr(user?.timezone, week.timeZone),
        referenceApplies:
          !pregnant && (age === null || age >= REFERENCE_MIN_AGE),
        newerBegun: newest !== null && newest.createdAt > row.createdAt,
      }),
    );
  }
  return views;
}

/** One stored week, worked out as of `now`. */
export async function readBpHomeWeek(
  week: BpHomeWeek,
  now: Date,
  db: BpWeekDb = prisma,
): Promise<BpHomeWeekView> {
  const [view] = await readBpHomeWeeks(week.userId, [week], now, db);
  return view;
}

/** The record's newest week that was not cancelled, worked out, or null. */
export async function readLatestBpHomeWeek(
  userId: string,
  now: Date,
  db: BpWeekDb = prisma,
): Promise<BpHomeWeekView | null> {
  const row = await db.bpHomeWeek.findFirst({
    where: { userId, cancelledAt: null },
    orderBy: [{ startDay: "desc" }, { createdAt: "desc" }, { id: "desc" }],
  });
  return row ? readBpHomeWeek(row, now, db) : null;
}
