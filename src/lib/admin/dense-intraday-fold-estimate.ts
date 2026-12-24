/**
 * 1.51 — what each year of dense intraday rows costs on this host, for the
 * fold setting on Admin › System status.
 *
 * One count per dense type and calendar year (UTC) of the live rows, raw
 * samples and folded hourly rows alike: a year the fold has taken shows its
 * hourly rows, a year it has not shows every sample. The bytes are that count
 * times the measurement table's average row size (table, TOAST and indexes
 * over Postgres' row estimate), so they are an estimate, not a measurement.
 *
 * The count reads the dense types across every account, which on a large
 * host is a long scan: it runs under its own statement timeout, and a read
 * that times out answers null instead of failing the card. The card reads it
 * through `readCachedDenseIntradayFoldEstimate`, which keeps one answer for
 * an hour, so a refetch or a revisit does not scan the table again.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { DENSE_INTRADAY_RETENTION_TYPES } from "@/lib/measurements/dense-intraday-sources";

/** The count gives up after this long; the card then shows no estimate. */
export const FOLD_ESTIMATE_TIMEOUT_MS = 20_000;

export interface DenseIntradayYearEstimate {
  year: number;
  /** Live rows per dense type in that year; a type without rows is absent. */
  counts: Record<string, number>;
  /** Estimated bytes on disk; null when the table has no size estimate. */
  bytes: number | null;
}

export interface DenseIntradayFoldEstimate {
  years: DenseIntradayYearEstimate[];
  /** Average bytes per measurement row; null before Postgres has a row estimate. */
  bytesPerRow: number | null;
}

interface CountRow {
  type: string;
  year: number;
  rows: bigint | number;
}

/**
 * Group the counted rows by year, newest first, and price each year. Pure.
 */
export function buildFoldEstimate(
  rows: readonly CountRow[],
  bytesPerRow: number | null,
): DenseIntradayFoldEstimate {
  const byYear = new Map<number, Record<string, number>>();
  for (const row of rows) {
    const counts = byYear.get(row.year) ?? {};
    counts[row.type] = (counts[row.type] ?? 0) + Number(row.rows);
    byYear.set(row.year, counts);
  }
  const years = [...byYear.entries()]
    .sort(([a], [b]) => b - a)
    .map(([year, counts]) => {
      const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
      return {
        year,
        counts,
        bytes: bytesPerRow === null ? null : Math.round(total * bytesPerRow),
      };
    });
  return { years, bytesPerRow };
}

/** The estimate, or null when the count did not finish in time. */
export async function readDenseIntradayFoldEstimate(
  client: PrismaClient,
): Promise<DenseIntradayFoldEstimate | null> {
  const types = [...DENSE_INTRADAY_RETENTION_TYPES].map(String);
  try {
    const [counts, size] = await client.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('statement_timeout', ${String(FOLD_ESTIMATE_TIMEOUT_MS)}, true)`;
        const counted = await tx.$queryRaw<CountRow[]>`
          SELECT m."type"::text AS "type",
                 EXTRACT(YEAR FROM m."measured_at")::int AS "year",
                 COUNT(*) AS "rows"
          FROM "measurements" m
          WHERE m."type" = ANY (${types}::"measurement_type"[])
            AND m."deleted_at" IS NULL
          GROUP BY 1, 2
        `;
        const sized = await tx.$queryRaw<
          Array<{ bytes: bigint | number; estimate: number }>
        >`
          SELECT pg_total_relation_size('measurements'::regclass) AS "bytes",
                 c."reltuples"::float8 AS "estimate"
          FROM pg_class c
          WHERE c."oid" = 'measurements'::regclass
        `;
        return [counted, sized[0] ?? null] as const;
      },
      // The transaction outlives its statement by a margin, so the server's
      // cancellation, not the client's, is what ends a slow count.
      {
        maxWait: FOLD_ESTIMATE_TIMEOUT_MS,
        timeout: FOLD_ESTIMATE_TIMEOUT_MS + 5_000,
      },
    );
    const bytesPerRow =
      size && size.estimate > 0 ? Number(size.bytes) / size.estimate : null;
    return buildFoldEstimate(counts, bytesPerRow);
  } catch {
    return null;
  }
}

/** How long one count answers every read. */
export const FOLD_ESTIMATE_TTL_MS = 60 * 60_000;

let cachedEstimate: {
  at: number;
  value: Promise<DenseIntradayFoldEstimate | null>;
} | null = null;

/**
 * The estimate, counted at most once an hour per process. Reads that arrive
 * while a count runs share it. A count that timed out is kept too: on the
 * host where the scan is too slow, asking again on every visit is the cost
 * this exists to stop.
 */
export function readCachedDenseIntradayFoldEstimate(
  count: () => Promise<DenseIntradayFoldEstimate | null>,
  now: number = Date.now(),
): Promise<DenseIntradayFoldEstimate | null> {
  if (cachedEstimate && now - cachedEstimate.at < FOLD_ESTIMATE_TTL_MS) {
    return cachedEstimate.value;
  }
  const value = count();
  cachedEstimate = { at: now, value };
  return value;
}
