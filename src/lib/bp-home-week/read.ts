/**
 * Loads a stored home blood pressure week and works it out (`rule.ts`).
 *
 * The rows are the record's own blood-pressure measurements around the week,
 * with the source their UTC day uses: the one pick of the blood-pressure
 * series (`bloodPressureDaySourceSql`), narrowed so that a wrist, band or
 * ring device cannot claim a day a cuff was used on. The pulse is the time of
 * day read's (`readPulseForReadings`).
 */
import type { BpHomeWeek, PrismaClient } from "@/generated/prisma/client";
import { buildSourceRankCase } from "@/lib/analytics/source-rank-sql";
import { pregnancyDayTest } from "@/lib/cycle/pregnancy-context";
import { prisma } from "@/lib/db";
import { bloodPressureDaySourceSql } from "@/lib/measurements/series/read-blood-pressure";
import { readPulseForReadings } from "@/lib/measurements/series/read-bp-time-of-day";
import { VALUE_RANGES } from "@/lib/measurements/value-ranges";
import { ageInYears, dateOnlyKey } from "@/lib/tz/date-only";
import { shiftDateKey } from "@/lib/tz/format";
import { READING_ZONE_SLACK_MS } from "@/lib/tz/reading-zone";

import {
  bpWeekBounds,
  computeBpHomeWeek,
  CUFFLESS_DEVICE_TYPES,
  type BpHomeWeekFacts,
  type BpHomeWeekView,
  type BpWeekRow,
} from "./rule";

export type BpWeekDb = Pick<
  PrismaClient,
  "$queryRaw" | "$queryRawUnsafe" | "bpHomeWeek" | "cycleProfile" | "user"
>;

/** The paper's threshold is for adults; children are read by percentile. */
const REFERENCE_MIN_AGE = 18;

export function bpWeekFacts(row: BpHomeWeek): BpHomeWeekFacts {
  return {
    id: row.id,
    startDay: dateOnlyKey(row.startDay),
    plannedDays: row.plannedDays,
    timeZone: row.timeZone,
    morningHour: row.morningHour,
    eveningHour: row.eveningHour,
    reminders: row.reminders,
    cancelledAt: row.cancelledAt,
  };
}

const CUFF_ONLY = `COALESCE(lower(mm."device_type"), '') NOT IN (${CUFFLESS_DEVICE_TYPES.map(
  (type) => `'${type}'`,
).join(", ")})`;

/**
 * The rows of whole UTC days, so each day's source is picked from all of its
 * readings. `rank` and the device list are code literals; every value is a
 * positional parameter.
 */
function weekRowsSql(rank: string): string {
  return `
    SELECT mm."id", mm."type"::text AS type, mm."source"::text AS source,
           mm."value"::double precision AS value, mm."measured_at",
           mm."device_type", mm."recording_method"::text AS recording_method,
           mm."time_zone",
           (${bloodPressureDaySourceSql(rank, CUFF_ONLY)})::text AS day_source
    FROM measurements mm
    WHERE mm."user_id" = $1
      AND mm."deleted_at" IS NULL
      AND mm."measured_at" >= date_trunc('day', $2::timestamptz AT TIME ZONE 'UTC')
      AND mm."measured_at" < $3::timestamptz AT TIME ZONE 'UTC'
      AND (
        (mm."type" = 'BLOOD_PRESSURE_SYS'::"measurement_type" AND mm."value" >= $4)
        OR (mm."type" = 'BLOOD_PRESSURE_DIA'::"measurement_type" AND mm."value" >= $5)
      )
    ORDER BY mm."measured_at" ASC, mm."id" ASC
  `;
}

async function readRows(
  db: BpWeekDb,
  userId: string,
  week: BpHomeWeekFacts,
  priorityJson: unknown,
): Promise<BpWeekRow[]> {
  const { start, end } = bpWeekBounds(week);
  const from = new Date(start.getTime() - READING_ZONE_SLACK_MS);
  const to = new Date(end.getTime() + READING_ZONE_SLACK_MS);
  to.setUTCHours(24, 0, 0, 0);
  // A cancelled week stands as it stood: what came after picks no source.
  const until =
    week.cancelledAt && week.cancelledAt < to
      ? new Date(week.cancelledAt.getTime() + 1)
      : to;
  const rows = await db.$queryRawUnsafe<
    Array<{
      id: string;
      type: BpWeekRow["type"];
      source: string;
      value: number;
      measured_at: Date;
      device_type: string | null;
      recording_method: string | null;
      time_zone: string | null;
      day_source: string | null;
    }>
  >(
    weekRowsSql(buildSourceRankCase(priorityJson, '"type"', '"source"')),
    userId,
    from,
    until,
    VALUE_RANGES.BLOOD_PRESSURE_SYS.min,
    VALUE_RANGES.BLOOD_PRESSURE_DIA.min,
  );
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    source: row.source,
    value: Number(row.value),
    measuredAt: row.measured_at,
    deviceType: row.device_type,
    recordingMethod: row.recording_method,
    timeZone: row.time_zone,
    daySource: row.day_source,
  }));
}

/** The record's stored weeks, each worked out as of `now`. */
export async function readBpHomeWeeks(
  userId: string,
  weeks: readonly BpHomeWeek[],
  now: Date,
  db: BpWeekDb = prisma,
): Promise<BpHomeWeekView[]> {
  if (weeks.length === 0) return [];
  const [user, pregnantOn] = await Promise.all([
    db.user.findUnique({
      where: { id: userId },
      select: { dateOfBirth: true, sourcePriorityJson: true },
    }),
    pregnancyDayTest(db, userId),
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
        referenceApplies:
          !pregnant && (age === null || age >= REFERENCE_MIN_AGE),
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
