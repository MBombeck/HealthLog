/**
 * The prior-period comparison the briefing narrates against, when the
 * person's comparison toggle is on. Shared by both briefing paths; each
 * passes it through the exclusion rule before it reaches the prompt
 * (`exclude-filter.ts`).
 */
import pLimit from "p-limit";

import type { MeasurementType } from "@/generated/prisma/client";
import { Prisma as PrismaSql } from "@/generated/prisma/client";
import type { ComparisonSnapshot } from "@/lib/ai/prompts/insight-system-prompt";
import { readDailyTotals } from "@/lib/analytics/period-values";
import { reconstructSleepNights } from "@/lib/analytics/sleep-night";
import { canonicalSourceOrderSql } from "@/lib/analytics/source-rank-sql";
import { summarize, type DataPoint } from "@/lib/analytics/trends";
import { type ComparisonBaseline } from "@/lib/dashboard/chart-overlay-prefs";
import { resolveDashboardLayout } from "@/lib/dashboard-layout";
import { prisma } from "@/lib/db";
import { CUMULATIVE_HK_TYPES } from "@/lib/measurements/apple-health-mapping";
import { dayWeightedRowsSql, windowMeanSql } from "@/lib/measurements/day-mean";
import {
  applyDisplayTransform,
  applyDisplayTransformDelta,
  getReadingTransform,
  resolveUnitPreferences,
} from "@/lib/measurements/display-transform";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { SLEEP_STAGE_ROW_SELECT } from "@/lib/sleep/stage-row-select";
import { mean, roundStable2 } from "@/lib/stats/central";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { startOfUtcDay } from "@/lib/tz/start-of-utc-day";

/**
 * The window average the comparison snapshot reads: the dashboard tile's
 * statistic. Each UTC day keeps the source the person's order puts first, so a
 * second scale that joined this month moves no average. Pulse (an hourly-mean
 * type, see `day-mean.ts`) weighs each local day once as the mean of its
 * hours' means, so a workout does not tip it. A summed type averages the totals
 * of the local days that have ended, from the day `gt` falls on to the day
 * before `lte`'s, as the tile's thirty-day mean does. Every other type averages
 * its readings.
 */
export async function canonicalWindowAverage(
  userId: string,
  type: MeasurementType,
  measuredAt: { gt: Date; lte?: Date },
): Promise<number | null> {
  const [tz, priorityJson] = await Promise.all([
    resolveUserTimezone(userId),
    loadUserSourcePriority(userId),
  ]);
  const { gt, lte } = measuredAt;
  if (CUMULATIVE_HK_TYPES.has(type)) {
    // Counted back in calendar days, so a clock change inside the window
    // neither adds nor drops one.
    const now = new Date();
    const dayOf = (at: Date) =>
      shiftDateKey(
        userDayKey(now, tz),
        -Math.round((now.getTime() - at.getTime()) / 86_400_000),
      );
    const totals = await readDailyTotals(
      userId,
      type,
      dayOf(gt),
      shiftDateKey(dayOf(lte ?? now), -1),
      { timezone: tz, priorityJson },
    );
    return mean(totals.map((day) => day.value));
  }
  // The source is picked over whole days, then the window cuts the readings.
  const upperDay = lte
    ? PrismaSql.sql`AND mm."measured_at" < ${new Date(startOfUtcDay(lte).getTime() + 86_400_000)}`
    : PrismaSql.empty;
  const upper = lte
    ? PrismaSql.sql`AND p."measured_at" <= ${lte}`
    : PrismaSql.empty;
  // Code-built SQL over closed enum literals (`assertEnumLiteral` inside).
  const pickOrder = PrismaSql.raw(
    canonicalSourceOrderSql({
      priorityJson,
      alias: "mm",
      value: 'mm."value"',
      onlyType: type,
    }),
  );
  const [row] = await prisma.$queryRaw<Array<{ mean: number | null }>>`
    WITH picked AS (
      SELECT mm."type", mm."source", mm."measured_at", mm."value",
        FIRST_VALUE(mm."source") OVER (
          PARTITION BY date_trunc('day', mm."measured_at")
          ORDER BY ${pickOrder}
        ) AS canonical_source
      FROM measurements mm
      WHERE mm."user_id" = ${userId}
        AND mm."type" = ${type}::measurement_type
        AND mm."deleted_at" IS NULL
        AND mm."measured_at" >= ${startOfUtcDay(gt)}
        ${upperDay}
    ), src AS (
      SELECT p."type", p."measured_at", p."value"
      FROM picked p
      WHERE p."source" = p.canonical_source
        AND p."measured_at" > ${gt}
        ${upper}
    )
    SELECT ${PrismaSql.raw(
      windowMeanSql({
        typeColumn: 'm."type"',
        value: 'm."value"',
        weight: "m.day_weight",
      }),
    )}::double precision AS mean
    FROM ${dayWeightedRowsSql("src", tz)} m
    GROUP BY m."type"
  `;
  return row?.mean === null || row?.mean === undefined
    ? null
    : Number(row.mean);
}

/**
 * Comparison-snapshot builder — shared with the on-demand route. Returns
 * null when the user's comparison toggle is off (most users), so the
 * prompt builder skips the context block entirely.
 */
export async function buildComparisonSnapshotForUser(
  userId: string,
): Promise<ComparisonSnapshot | null> {
  const row = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      dashboardWidgetsJson: true,
      unitPreference: true,
      glucoseUnit: true,
    },
  });
  const layout = resolveDashboardLayout(row?.dashboardWidgetsJson);
  const baseline: ComparisonBaseline = layout.comparisonBaseline ?? "none";
  if (baseline === "none") return null;

  const typeToSnapshotKey: Record<string, string> = {
    WEIGHT: "weight",
    BLOOD_PRESSURE_SYS: "bloodPressureSys",
    BLOOD_PRESSURE_DIA: "bloodPressureDia",
    PULSE: "pulse",
    BODY_FAT: "bodyFat",
    SLEEP_DURATION: "sleep",
    ACTIVITY_STEPS: "steps",
  };
  // Weight is converted into the reader's mass unit below; the rest read the
  // same for everyone. Sleep comes off the night reconstruction in minutes.
  const typeUnits: Record<string, string> = {
    BLOOD_PRESSURE_SYS: "mmHg",
    BLOOD_PRESSURE_DIA: "mmHg",
    PULSE: "bpm",
    BODY_FAT: "%",
    SLEEP_DURATION: "min",
    ACTIVITY_STEPS: "",
  };
  const mass = getReadingTransform(
    "WEIGHT",
    resolveUnitPreferences({
      unitPreference: row?.unitPreference,
      glucoseUnit: row?.glucoseUnit,
    }),
  );
  const types = Object.keys(typeToSnapshotKey) as MeasurementType[];

  // The snapshot only ever reads two of summarize()'s means per call: avg30
  // (the "current" 30-day mean) and exactly ONE baseline mean — avg30LastMonth
  // (window [30, 60) days ago) or avg30LastYear (window [365, 395) days ago),
  // chosen by `baseline`. Rather than pull every raw row across a 400-day
  // window into JS and average there (tens of thousands of rows per dense type
  // on the page-blocking generate path AND the nightly pregenerate cron),
  // compute each mean in the database over the exact window the JS reducer
  // covered, on summarize()'s half-open bounds and its roundStable2 (Postgres
  // sums in its own order), over each day's canonical source, so the block
  // agrees with the tile and with the features beside it in the prompt.
  //
  // SLEEP_DURATION stays on the raw path: it is stored ONE ROW PER STAGE per
  // night, so a bare SQL AVG would blend per-stage rows and double-count a
  // bare ASLEEP aggregate against its granular twin. Only the per-night dedup
  // reconstruction yields a meaningful nightly TIME-ASLEEP total.
  //
  // Anchor every window on ONE clock read so the aggregate reads and the sleep
  // reconstruction share an identical "now" (summarize() reads the clock once
  // too). Bounds mirror summarize(): avg30 keeps `now - measuredAt < 30d`
  // (measuredAt > now-30d, no upper bound); meanOfWindow(a,b) keeps
  // `a*DAY <= age < b*DAY` (measuredAt > now-b AND measuredAt <= now-a).
  const nowMs = Date.now();
  const DAY = 86_400_000;
  const currentWhere: { gt: Date } = { gt: new Date(nowMs - 30 * DAY) };
  const baselineWhere: { gt: Date; lte: Date } =
    baseline === "lastMonth"
      ? { gt: new Date(nowMs - 60 * DAY), lte: new Date(nowMs - 30 * DAY) }
      : { gt: new Date(nowMs - 395 * DAY), lte: new Date(nowMs - 365 * DAY) };

  // Rounded (2 dp) DB-side mean of `value` over one measured-at window, or null
  // when the window holds no live rows — matching summarize()'s avg30 /
  // meanOfWindow exactly (both round with roundStable2 and return
  // null on an empty slice).
  const avgOverWindow = async (
    type: MeasurementType,
    measuredAt: { gt: Date; lte?: Date },
  ): Promise<number | null> =>
    roundStable2(await canonicalWindowAverage(userId, type, measuredAt));

  // Sleep still needs the raw 400-day window for the per-night reconstruction;
  // the widest baseline mean reaches into [365, 395) days, so a 5-day floor
  // over that boundary is the smallest safe bound.
  const sleepSinceMeasuredAt = new Date(nowMs - 400 * DAY);

  // Cap the type fan-out so a multi-metric account cannot open one DB
  // connection per type at once (mirrors the pLimit(4) discipline in
  // series-batch/route.ts).
  const limit = pLimit(4);

  const rows = await Promise.all(
    types.map((type) =>
      limit(async () => {
        let currentAvg: number | null;
        let baselineAvg: number | null;
        if (type === "SLEEP_DURATION") {
          const [sleepRows, sleepTz, sleepPriority] = await Promise.all([
            prisma.measurement.findMany({
              where: {
                userId,
                type,
                deletedAt: null,
                measuredAt: { gte: sleepSinceMeasuredAt },
              },
              orderBy: { measuredAt: "asc" },
              select: SLEEP_STAGE_ROW_SELECT,
            }),
            resolveUserTimezone(userId),
            loadUserSourcePriority(userId),
          ]);
          const dataPoints: DataPoint[] = reconstructSleepNights(
            sleepRows,
            sleepTz,
            sleepPriority,
          )
            .filter((n) => n.asleepMinutes > 0)
            .map((n) => ({ date: n.measuredAt, value: n.asleepMinutes }));
          const summary = summarize(dataPoints);
          currentAvg = summary.avg30 ?? null;
          baselineAvg =
            baseline === "lastMonth"
              ? (summary.avg30LastMonth ?? null)
              : (summary.avg30LastYear ?? null);
        } else {
          [currentAvg, baselineAvg] = await Promise.all([
            avgOverWindow(type, currentWhere),
            avgOverWindow(type, baselineWhere),
          ]);
        }
        const delta =
          currentAvg !== null && baselineAvg !== null
            ? Math.round((currentAvg - baselineAvg) * 100) / 100
            : null;
        const deltaPercent =
          delta !== null && baselineAvg !== null && baselineAvg !== 0
            ? Math.round((delta / Math.abs(baselineAvg)) * 100 * 10) / 10
            : null;
        if (type === "WEIGHT") {
          return {
            type: typeToSnapshotKey[type],
            currentAvg:
              currentAvg === null
                ? null
                : applyDisplayTransform(currentAvg, mass),
            baselineAvg:
              baselineAvg === null
                ? null
                : applyDisplayTransform(baselineAvg, mass),
            delta:
              delta === null ? null : applyDisplayTransformDelta(delta, mass),
            deltaPercent,
            unit: mass.displayUnit,
          };
        }
        return {
          type: typeToSnapshotKey[type] ?? type,
          currentAvg,
          baselineAvg,
          delta,
          deltaPercent,
          unit: typeUnits[type] ?? "",
        };
      }),
    ),
  );

  const metrics = rows.filter(
    (row) => row.currentAvg !== null || row.baselineAvg !== null,
  );

  return { baseline, metrics };
}
