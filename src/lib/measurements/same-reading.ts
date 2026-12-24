/**
 * The same reading stored under two sources: same type, within two seconds,
 * same value. A phone's health store relays what other apps wrote, so a
 * reading HealthLog also receives directly arrives twice under different
 * ids. Three writers ask here: the Health Connect write path, the Apple
 * Health batch, and the provider syncs for a relayed copy that came first
 * (`relayed-copies.ts`).
 *
 * A reading the person deleted still states what was measured. A caller whose
 * pair has a proven common maker can ask for those too (`deletedByPerson`),
 * so the other copy does not bring the reading back.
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
import { deletedByPerson } from "@/lib/sync/tombstone-repost";

/** The `reason` both batch routes answer for such a reading. */
export const SAME_READING_REASON = "same_reading_other_source" as const;

export interface ComparableReading {
  type: MeasurementType;
  value: number;
  measuredAt: Date;
}

/** A stored reading that states the same as another; deleted when stamped. */
export interface StoredTwin extends ComparableReading {
  id: string;
  deletedAt: Date | null;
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

/** One key per reading: the halves of a blood pressure share theirs. */
export function readingKey(row: ComparableReading): string {
  const type =
    row.type === "BLOOD_PRESSURE_DIA" ? "BLOOD_PRESSURE_SYS" : row.type;
  return `${type}|${row.measuredAt.getTime()}`;
}

/**
 * The indexes of `rows` one of `others` already states, with the first that
 * does. A blood pressure is one reading in two rows, so its halves count
 * together: both match, or neither does.
 */
export function sameReadings<T extends ComparableReading>(
  rows: readonly ComparableReading[],
  others: readonly T[],
  sameValue: SameValue = equalValue,
): Map<number, T> {
  const byType = new Map<string, T[]>();
  for (const o of others) {
    const list = byType.get(o.type);
    if (list) list.push(o);
    else byType.set(o.type, [o]);
  }
  const matched = new Map<number, T>();
  const matchedAt = new Set<string>();
  rows.forEach((row, i) => {
    const twin = byType
      .get(row.type)
      ?.find(
        (o) =>
          measuredAtMatch(o.measuredAt, row.measuredAt) &&
          sameValue(row.type, o.value, row.value),
      );
    if (!twin) return;
    matched.set(i, twin);
    matchedAt.add(`${row.type}|${row.measuredAt.getTime()}`);
  });
  for (const i of [...matched.keys()]) {
    const other = PAIRED[rows[i]!.type];
    if (other && !matchedAt.has(`${other}|${rows[i]!.measuredAt.getTime()}`)) {
      matched.delete(i);
    }
  }
  return matched;
}

const PERSON_DELETED = {
  deletedByPersonAt: { not: null },
} satisfies Prisma.MeasurementWhereInput;

/** Rows per read, so one statement carries a bounded number of windows. */
const READ_ROWS = 500;

/**
 * The indexes of `rows` a stored reading of `source` already states, with
 * that reading. Live readings only, unless `deletedByPerson` asks for the
 * ones the person deleted as well; a live one wins. Each row looks in its own
 * two seconds, so what is read follows the number of rows, not how densely
 * the type is sampled between them.
 */
export async function findSameReadings(
  db: Pick<PrismaClient, "measurement">,
  userId: string,
  source: Prisma.MeasurementWhereInput["source"],
  rows: readonly ComparableReading[],
  opts: { sameValue?: SameValue; deletedByPerson?: boolean } = {},
): Promise<Map<number, StoredTwin>> {
  const live: StoredTwin[] = [];
  const deleted: StoredTwin[] = [];
  for (let at = 0; at < rows.length; at += READ_ROWS) {
    const found = await db.measurement.findMany({
      where: {
        userId,
        source,
        ...(opts.deletedByPerson
          ? { AND: { OR: [{ deletedAt: null }, PERSON_DELETED] } }
          : { deletedAt: null }),
        OR: rows.slice(at, at + READ_ROWS).map((row) => ({
          type: row.type,
          measuredAt: {
            gte: new Date(row.measuredAt.getTime() - MEASURED_AT_TOLERANCE_MS),
            lte: new Date(row.measuredAt.getTime() + MEASURED_AT_TOLERANCE_MS),
          },
        })),
      },
      select: {
        id: true,
        type: true,
        value: true,
        measuredAt: true,
        deletedAt: true,
        deletedByPersonAt: true,
      },
      orderBy: { measuredAt: "asc" },
    });
    for (const row of found) {
      if (row.deletedAt === null) live.push(row);
      else if (deletedByPerson(row)) deleted.push(row);
    }
  }
  return sameReadings(rows, [...live, ...deleted], opts.sameValue);
}
