/**
 * The dashboard's seven- and thirty-day means without the rest of its
 * summaries slice, for the targets panel (`/api/insights/targets`).
 */
import { readCanonicalWindow } from "@/lib/analytics/canonical-window";
import { buildSourceRankCase } from "@/lib/analytics/source-rank-sql";
import {
  summariesSliceCacheKey,
  type SummariesSlice,
} from "@/lib/analytics/summaries-slice";
import { caches, type ServerCache } from "@/lib/cache/server-cache";
import { CUMULATIVE_HK_TYPES } from "@/lib/measurements/apple-health-mapping";
import { readCompletedDayMeans } from "@/lib/measurements/cumulative-day-totals";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { roundStable2 } from "@/lib/stats/central";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import type { MeasurementType } from "@/generated/prisma/client";

export interface WindowMeans {
  avg7: number | null;
  avg30: number | null;
}

/**
 * The seven- and thirty-day mean per type, exactly as the slice computes
 * `avg7` and `avg30` (the same canonical-source CTE, the same day weighting,
 * the same rounding), without the rest of the slice. Sleep is absent: the
 * slice summarises it per night. For a reader that needs only the
 * dashboard's figures, such as the target verdicts and the target cards'
 * thirty-day average: no reading ever leaves the database as a row.
 *
 * The read is the slice's own window aggregate (`readCanonicalWindow`, whose
 * closed block the two share), so when a fresh slice is
 * cached (the dashboard and the insights page read it on the same load) its
 * means are taken instead of running the aggregate a second time.
 * A type is in the answer when it has readings in the aggregate's 90-day
 * window, which in the slice is a type with a 90-day median.
 */
export async function readWindowMeans(
  userId: string,
): Promise<Record<string, WindowMeans>> {
  const slice = (caches.analytics as ServerCache<SummariesSlice>).get(
    summariesSliceCacheKey(userId),
  );
  if (slice) {
    const out: Record<string, WindowMeans> = {};
    for (const [type, summary] of Object.entries(slice.summaries)) {
      if (type === "SLEEP_DURATION" || summary.median === null) continue;
      out[type] = { avg7: summary.avg7, avg30: summary.avg30 };
    }
    return out;
  }
  const priorityJson = await loadUserSourcePriority(userId);
  const rankUnqualified = buildSourceRankCase(
    priorityJson,
    '"type"',
    '"source"',
  );
  const now = new Date();
  const [rows, timeZone] = await Promise.all([
    readCanonicalWindow(userId, now, priorityJson, rankUnqualified),
    resolveUserTimezone(userId),
  ]);
  // A step-like total is averaged over the days that have ended, as in the
  // slice.
  const completed = await readCompletedDayMeans({
    userId,
    types: rows
      .map((row) => row.type as MeasurementType)
      .filter((type) => CUMULATIVE_HK_TYPES.has(type)),
    timeZone,
    priorityJson,
    now,
  });
  const out: Record<string, WindowMeans> = {};
  for (const row of rows) {
    // Stored per stage, summarised per night by the slice's night pass: a
    // mean over stage rows is not the slice's sleep figure, so it is left
    // out rather than served wrong. Callers fold the nights themselves.
    if (row.type === "SLEEP_DURATION") continue;
    const means = completed.get(row.type) ?? row;
    out[row.type] = {
      avg7: roundStable2(means.avg7),
      avg30: roundStable2(means.avg30),
    };
  }
  return out;
}
