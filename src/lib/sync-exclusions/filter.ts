/**
 * What the person keeps out of an integration's sync (#1814), applied before
 * a reading is stored.
 *
 * A rule names a source and a metric, and either switches the metric off
 * (no bounds) or ignores the readings measured in `[fromAt, toAt]`. Every
 * measurement write runs its rows through {@link withoutExcludedReadings}:
 * the reconciler every provider sync and the phone's batch go through, the
 * bulk insert under it and the imports, and the few provider writers that
 * write on their own. `src/__tests__/sync-exclusion-guard.test.ts` holds
 * every measurement insert in `src/lib` to it.
 *
 * A record stored beside a measurement (a companion) follows its lead
 * reading: it is written only when the rules let that reading through.
 * {@link SYNC_EXCLUSION_COMPANIONS} names each one, and the guard holds
 * every writer of one to the same helper.
 *
 * Read through `$queryRawUnsafe` with bound parameters, so any client works,
 * a transaction included. One read per user per call, at most
 * {@link MAX_SYNC_EXCLUSIONS} rows.
 */
import type {
  MeasurementSource,
  MeasurementType,
} from "@/generated/prisma/client";
import { CUMULATIVE_HK_TYPES } from "@/lib/measurements/apple-health-mapping";

/**
 * The most rules one account holds, over every source. Every ingest batch
 * checks each reading against each rule, so the bound keeps that work small;
 * the backup schema takes no more either.
 */
export const MAX_SYNC_EXCLUSIONS = 200;

/**
 * Records stored beside a measurement, by Prisma model, with the metrics
 * they follow: the screen-time day row (its categories and app names) goes
 * with the day's SCREEN_TIME figure, and the intraday profile of a summed
 * Apple Health metric (the hourly shape of a day of steps, energy,
 * distance) with that metric.
 */
export const SYNC_EXCLUSION_COMPANIONS = {
  screenTimeDay: ["SCREEN_TIME"],
  intradayCumulativeProfile: [...CUMULATIVE_HK_TYPES],
} as const satisfies Readonly<Record<string, readonly MeasurementType[]>>;

/** The per-entry `reason` of a reading the person keeps out of the sync. */
export const SYNC_EXCLUDED_REASON = "excluded" as const;

/** A client the rules can be read through: the Prisma client or a transaction. */
export type ExclusionReader = {
  $queryRawUnsafe: <T = unknown>(
    query: string,
    ...values: unknown[]
  ) => Promise<T>;
};

export interface SyncExclusionRule {
  source: MeasurementSource;
  type: MeasurementType;
  fromAt: Date | null;
  toAt: Date | null;
}

/** The identity a rule is matched against. */
export interface ExcludableReading {
  userId: string;
  source: MeasurementSource | string;
  type: MeasurementType | string;
  measuredAt: Date;
}

/** Whether one rule keeps one reading out. */
export function ruleExcludes(
  rule: SyncExclusionRule,
  reading: Pick<ExcludableReading, "source" | "type" | "measuredAt">,
): boolean {
  if (rule.source !== reading.source || rule.type !== reading.type) {
    return false;
  }
  const at = reading.measuredAt.getTime();
  if (rule.fromAt && at < rule.fromAt.getTime()) return false;
  if (rule.toAt && at > rule.toAt.getTime()) return false;
  return true;
}

/** The rules of the given accounts, keyed by user. */
export async function loadSyncExclusions(
  db: ExclusionReader,
  userIds: readonly string[],
): Promise<Map<string, SyncExclusionRule[]>> {
  const out = new Map<string, SyncExclusionRule[]>();
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return out;
  const rows = await db.$queryRawUnsafe<
    Array<{
      user_id: string;
      source: MeasurementSource;
      type: MeasurementType;
      from_at: Date | null;
      to_at: Date | null;
    }>
  >(
    `SELECT "user_id", "source"::text AS "source", "type"::text AS "type", "from_at", "to_at"
       FROM "sync_exclusions" WHERE "user_id" = ANY($1::text[])`,
    ids,
  );
  for (const row of rows) {
    const list = out.get(row.user_id) ?? [];
    list.push({
      source: row.source,
      type: row.type,
      fromAt: row.from_at,
      toAt: row.to_at,
    });
    out.set(row.user_id, list);
  }
  return out;
}

/**
 * The rows the person's rules let through, and the indices of the ones they
 * keep out. `readingOf` names a row's identity.
 */
export async function withoutExcludedReadings<T>(
  db: ExclusionReader,
  rows: readonly T[],
  readingOf: (row: T) => ExcludableReading,
): Promise<{ kept: T[]; excluded: Set<number> }> {
  const excluded = new Set<number>();
  if (rows.length === 0) return { kept: [], excluded };
  const readings = rows.map(readingOf);
  const rules = await loadSyncExclusions(
    db,
    readings.map((r) => r.userId),
  );
  if (rules.size === 0) return { kept: [...rows], excluded };
  const kept: T[] = [];
  readings.forEach((reading, index) => {
    const own = rules.get(reading.userId) ?? [];
    if (own.some((rule) => ruleExcludes(rule, reading))) excluded.add(index);
    else kept.push(rows[index]!);
  });
  return { kept, excluded };
}
