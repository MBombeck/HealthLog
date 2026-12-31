/**
 * The same reading stored under two sources: same type, within two seconds,
 * same value. A phone's health store relays what other apps wrote, so a
 * reading HealthLog also receives directly arrives twice under different
 * ids. Four writers ask here: the Health Connect write path, the Apple
 * Health batch, the provider syncs for a relayed copy that came first
 * (`relayed-copies.ts`), and the clinical records, whose times are coarser
 * (`clinic-readings.ts`, with a `spanOf` of its own).
 *
 * A reading the person deleted still states what was measured. A caller whose
 * pair has a proven common maker can ask for those too (`deletedByPerson`),
 * so the other copy does not bring the reading back.
 */
import type {
  MeasurementSource,
  MeasurementType,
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

/** Which stored readings are asked: one source, all but one, or a few. */
export type TwinSources =
  | MeasurementSource
  | { not: MeasurementSource }
  | { anyOf: readonly MeasurementSource[] };

/** The instants, ends included, a twin of `row` may have been taken at. */
export type TwinSpan = (row: ComparableReading) => { from: Date; to: Date };

const withinTolerance: TwinSpan = ({ measuredAt }) => ({
  from: new Date(measuredAt.getTime() - MEASURED_AT_TOLERANCE_MS),
  to: new Date(measuredAt.getTime() + MEASURED_AT_TOLERANCE_MS),
});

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
 * together: both match, and in one and the same reading, or neither does.
 */
export function sameReadings<T extends ComparableReading>(
  rows: readonly ComparableReading[],
  others: readonly T[],
  sameValue: SameValue = equalValue,
  spanOf: TwinSpan = withinTolerance,
): Map<number, T> {
  const byType = new Map<string, T[]>();
  for (const o of others) {
    const list = byType.get(o.type);
    if (list) list.push(o);
    else byType.set(o.type, [o]);
  }
  const rowAt = (type: MeasurementType, at: Date) => `${type}|${at.getTime()}`;
  const byInstant = new Map(rows.map((r) => [rowAt(r.type, r.measuredAt), r]));
  /** The other half of a blood pressure stands beside `o` with its value. */
  const otherHalfBeside = (row: ComparableReading, o: T): boolean => {
    const type = PAIRED[row.type];
    const half = type && byInstant.get(rowAt(type, row.measuredAt));
    if (!half) return true;
    return (byType.get(half.type) ?? []).some(
      (h) =>
        measuredAtMatch(h.measuredAt, o.measuredAt) &&
        sameValue(half.type, h.value, half.value),
    );
  };
  const matched = new Map<number, T>();
  const matchedAt = new Set<string>();
  rows.forEach((row, i) => {
    const { from, to } = spanOf(row);
    const twin = byType
      .get(row.type)
      ?.find(
        (o) =>
          o.measuredAt >= from &&
          o.measuredAt <= to &&
          sameValue(row.type, o.value, row.value) &&
          otherHalfBeside(row, o),
      );
    if (!twin) return;
    matched.set(i, twin);
    matchedAt.add(rowAt(row.type, row.measuredAt));
  });
  for (const i of [...matched.keys()]) {
    const other = PAIRED[rows[i]!.type];
    if (other && !matchedAt.has(rowAt(other, rows[i]!.measuredAt))) {
      matched.delete(i);
    }
  }
  return matched;
}

/** A stored row a reading may repeat, with what tells a deletion's author. */
interface NearbyRow extends StoredTwin {
  deletedByPersonAt: Date | null;
}

/**
 * The rows of `source` in each reading's span. One statement of one
 * shape, whatever the number of readings: as a Prisma `OR` with a branch per
 * reading, the client kept a compiled plan for every page length a phone sent
 * (`batch-ingest/merge-candidates.ts`, #2174). Each reading looks in its own
 * span, so what is read follows the number of readings, not how
 * densely the type is sampled between them. The account, the type and the order
 * are spelled the way `live-type-descent.ts` explains, so every state of the
 * statistics gets that plan. A row near two readings comes
 * back twice; the match takes the first.
 */
function readNearby(
  db: Pick<PrismaClient, "$queryRaw">,
  userId: string,
  source: TwinSources,
  rows: readonly ComparableReading[],
  spanOf: TwinSpan,
  withPersonDeleted: boolean,
): Promise<NearbyRow[]> {
  const other = typeof source === "object" && "not" in source;
  const named =
    typeof source === "string"
      ? [source]
      : "not" in source
        ? [source.not]
        : [...source.anyOf];
  const spans = rows.map(spanOf);
  return db.$queryRaw<NearbyRow[]>`
    SELECT
      m.id AS "id",
      m.type::text AS "type",
      m.value AS "value",
      m.measured_at AS "measuredAt",
      m.deleted_at AS "deletedAt",
      m.deleted_by_person_at AS "deletedByPersonAt"
    FROM unnest(
      ${rows.map((r) => r.type)}::text[],
      ${spans.map((s) => s.from.toISOString())}::text[],
      ${spans.map((s) => s.to.toISOString())}::text[]
    ) AS p(type, from_at, to_at)
    CROSS JOIN LATERAL (
      SELECT c.id, c.type, c.value, c.measured_at, c.deleted_at,
             c.deleted_by_person_at
      FROM measurements c
      WHERE c.user_id = (SELECT ${userId}::text)
        AND c.type >= p.type::measurement_type
        AND c.type <= p.type::measurement_type
        AND c.measured_at >= p.from_at::timestamp(3)
        AND c.measured_at <= p.to_at::timestamp(3)
        AND (c.source::text = ANY(${named}::text[])) <> ${other}::boolean
        AND (c.deleted_at IS NULL
             OR (${withPersonDeleted}::boolean
                 AND c.deleted_by_person_at IS NOT NULL))
      ORDER BY c.type ASC, c.measured_at DESC
    ) m
    ORDER BY m.measured_at
  `;
}

/**
 * The indexes of `rows` a stored reading of `source` already states, with
 * that reading. Live readings only, unless `deletedByPerson` asks for the
 * ones the person deleted as well; a live one wins.
 */
export async function findSameReadings(
  db: Pick<PrismaClient, "$queryRaw">,
  userId: string,
  source: TwinSources,
  rows: readonly ComparableReading[],
  opts: {
    sameValue?: SameValue;
    spanOf?: TwinSpan;
    deletedByPerson?: boolean;
  } = {},
): Promise<Map<number, StoredTwin>> {
  if (rows.length === 0) return new Map();
  const found = await readNearby(
    db,
    userId,
    source,
    rows,
    opts.spanOf ?? withinTolerance,
    opts.deletedByPerson === true,
  );
  const live = found.filter((row) => row.deletedAt === null);
  const deleted = found.filter((row) => deletedByPerson(row));
  return sameReadings(rows, [...live, ...deleted], opts.sameValue, opts.spanOf);
}
