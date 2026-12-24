/**
 * The same reading stored under two sources: same type, within two seconds,
 * same value. A phone's health store relays what other apps wrote, so a
 * reading HealthLog also receives directly arrives twice under different
 * ids. Three writers ask here: the Health Connect write path, the Apple
 * Health batch, and the provider syncs for a relayed copy that came first
 * (`relayed-copies.ts`).
 */
import type {
  MeasurementType,
  Prisma,
  PrismaClient,
} from "@/generated/prisma/client";
import {
  measuredAtMatch,
  MEASURED_AT_TOLERANCE_MS,
  valuesMatch,
} from "@/lib/measurements/cross-source-merge";
import { metricFractionDigits } from "@/lib/measurements/value-domain";

/** The `reason` both batch routes answer for such a reading. */
export const SAME_READING_REASON = "same_reading_other_source" as const;

export interface ComparableReading {
  type: MeasurementType;
  value: number;
  measuredAt: Date;
}

type SameValue = (type: MeasurementType, a: number, b: number) => boolean;

/** Two copies of one number. */
const equalValue: SameValue = (_type, a, b) => valuesMatch(a, b);

/**
 * Two readings of one measurement that took different ways here, a maker's
 * API and its app's Apple Health sample: the scaling differs in the last
 * places, so they are the same when they would show the same. Only for a
 * pair whose common maker is proven.
 */
export const sameShownValue: SameValue = (type, a, b) =>
  Math.abs(a - b) <= 0.5 * 10 ** -metricFractionDigits(type) + 1e-9;

const PAIRED: Partial<Record<MeasurementType, MeasurementType>> = {
  BLOOD_PRESSURE_SYS: "BLOOD_PRESSURE_DIA",
  BLOOD_PRESSURE_DIA: "BLOOD_PRESSURE_SYS",
};

/**
 * The indexes of `rows` one of `others` already states. A blood pressure is
 * one reading in two rows, so its halves count together: both match, or
 * neither does.
 */
export function sameReadings(
  rows: readonly ComparableReading[],
  others: readonly ComparableReading[],
  sameValue: SameValue = equalValue,
): Set<number> {
  const byType = new Map<string, ComparableReading[]>();
  for (const o of others) {
    const list = byType.get(o.type);
    if (list) list.push(o);
    else byType.set(o.type, [o]);
  }
  const matched = new Set<number>();
  const matchedAt = new Set<string>();
  rows.forEach((row, i) => {
    const twin = byType
      .get(row.type)
      ?.some(
        (o) =>
          measuredAtMatch(o.measuredAt, row.measuredAt) &&
          sameValue(row.type, o.value, row.value),
      );
    if (!twin) return;
    matched.add(i);
    matchedAt.add(`${row.type}|${row.measuredAt.getTime()}`);
  });
  for (const i of [...matched]) {
    const other = PAIRED[rows[i]!.type];
    if (other && !matchedAt.has(`${other}|${rows[i]!.measuredAt.getTime()}`)) {
      matched.delete(i);
    }
  }
  return matched;
}

/**
 * The indexes of `rows` a live reading of `source` already states. One read
 * over the window the rows span, so callers pass spot readings only: a dense
 * type would read every sample in between.
 */
export async function findSameReadings(
  db: Pick<PrismaClient, "measurement">,
  userId: string,
  source: Prisma.MeasurementWhereInput["source"],
  rows: readonly ComparableReading[],
  sameValue: SameValue = equalValue,
): Promise<Set<number>> {
  if (rows.length === 0) return new Set();
  let from = Infinity;
  let to = -Infinity;
  for (const row of rows) {
    const t = row.measuredAt.getTime();
    if (t < from) from = t;
    if (t > to) to = t;
  }
  const others = await db.measurement.findMany({
    where: {
      userId,
      source,
      deletedAt: null,
      type: { in: [...new Set(rows.map((r) => r.type))] },
      measuredAt: {
        gte: new Date(from - MEASURED_AT_TOLERANCE_MS),
        lte: new Date(to + MEASURED_AT_TOLERANCE_MS),
      },
    },
    select: { type: true, value: true, measuredAt: true },
    orderBy: { measuredAt: "asc" },
  });
  return sameReadings(rows, others, sameValue);
}
