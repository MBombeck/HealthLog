import type { AggregatedFeatures } from "@/lib/insights/features";
import type { IsoWeekday } from "@/lib/week-start";
import { weightFeatureInReaderUnits } from "@/lib/insights/features-units";
import {
  getReadingTransform,
  type UnitPreferences,
} from "@/lib/measurements/display-transform";
import type { ReferenceMetric } from "@/lib/reference-ranges";
import {
  bpBandFromRows,
  bucketWeekly,
  buildDailyBpRows,
  buildDailyValueRows,
  dailyPoints,
  timelineInUnit,
  type CoarseTimelineTail,
} from "../snapshot-series";
import type { RegisterBlock } from "../series-condense";
import type { CoachProvenance, CoachScopeSource } from "../types";
import type { CoachProvenanceMetric } from "../provenance-metric";

interface CoreMetricsBlockContext {
  sources: ReadonlySet<CoachScopeSource>;
  features: Pick<
    AggregatedFeatures,
    "bloodPressure" | "weight" | "pulse" | "mood"
  >;
  measurementRows: ReadonlyArray<{
    type: string;
    value: number;
    measuredAt: Date;
  }>;
  moodRows: ReadonlyArray<{ moodLoggedAt: Date; score: number }> | null;
  recentCutoff: Date;
  userTz: string;
  /** First day of the week (`loadUserWeekStart`). */
  weekStart: IsoWeekday;
  coarseTails: Readonly<{
    bp?: CoarseTimelineTail;
    weight?: CoarseTimelineTail;
    pulse?: CoarseTimelineTail;
  }>;
  snapshot: Record<string, unknown>;
  windows: Set<CoachProvenance["windows"][number]>;
  metrics: Set<CoachProvenanceMetric>;
  counts: NonNullable<CoachProvenance["counts"]>;
  registerBlock: RegisterBlock;
  groundingValues: Map<ReferenceMetric, number>;
  /** The reader's units; the weight block is stated in them. */
  units: UnitPreferences;
}

export function buildCoreMetricsBlocks(
  ctx: Readonly<CoreMetricsBlockContext>,
): void {
  const byType = (type: string) =>
    ctx.measurementRows
      .filter((row) => row.type === type)
      .map((row) => ({ measuredAt: row.measuredAt, value: row.value }));

  if (ctx.sources.has("bp") && ctx.features.bloodPressure) {
    const sysRows = byType("BLOOD_PRESSURE_SYS");
    const diaRows = byType("BLOOD_PRESSURE_DIA");
    const recentDaily = buildDailyBpRows(
      sysRows,
      diaRows,
      ctx.recentCutoff,
      ctx.userTz,
    );
    const olderSys = sysRows.filter((row) => row.measuredAt < ctx.recentCutoff);
    const olderDia = diaRows.filter((row) => row.measuredAt < ctx.recentCutoff);
    const sysBand = bpBandFromRows(sysRows, "BLOOD_PRESSURE_SYS", ctx.userTz);
    const diaBand = bpBandFromRows(diaRows, "BLOOD_PRESSURE_DIA", ctx.userTz);
    const usualRange =
      sysBand || diaBand
        ? {
            ...(sysBand ? { sys: sysBand } : {}),
            ...(diaBand ? { dia: diaBand } : {}),
          }
        : undefined;

    ctx.snapshot.bloodPressure = {
      aggregate: ctx.features.bloodPressure,
      timeline: {
        recent: recentDaily,
        weeklySys: bucketWeekly(olderSys, ctx.userTz, ctx.weekStart),
        weeklyDia: bucketWeekly(olderDia, ctx.userTz, ctx.weekStart),
        ...(ctx.coarseTails.bp ? { coarse: ctx.coarseTails.bp } : {}),
      },
      ...(usualRange ? { usualRange } : {}),
    };
    ctx.metrics.add("bp");
    ctx.windows.add("last30days");
    ctx.windows.add("last90days");
    ctx.counts.bp = ctx.features.bloodPressure.coverage?.count ?? undefined;
    ctx.registerBlock("bloodPressure", "bp", () => {
      const days = buildDailyBpRows(sysRows, diaRows, new Date(0), ctx.userTz);
      return {
        sys: days.map((d) => ({ date: d.date, value: d.sys })),
        dia: days.map((d) => ({ date: d.date, value: d.dia })),
      };
    });

    const sys30 =
      ctx.features.bloodPressure.avgSys30 ??
      ctx.features.bloodPressure.allTimeAvgSys;
    if (sys30 != null) ctx.groundingValues.set("BLOOD_PRESSURE", sys30);
  }

  if (ctx.sources.has("weight") && ctx.features.weight) {
    const rows = byType("WEIGHT");
    const aggregate = weightFeatureInReaderUnits(
      ctx.features.weight,
      ctx.units,
    );
    ctx.snapshot.weight = {
      unit: aggregate.unit,
      aggregate,
      timeline: timelineInUnit(
        {
          recent: buildDailyValueRows(rows, ctx.recentCutoff, ctx.userTz),
          weekly: bucketWeekly(
            rows.filter((row) => row.measuredAt < ctx.recentCutoff),
            ctx.userTz,
            ctx.weekStart,
          ),
          ...(ctx.coarseTails.weight ? { coarse: ctx.coarseTails.weight } : {}),
        },
        getReadingTransform("WEIGHT", ctx.units),
      ),
    };
    ctx.metrics.add("weight");
    ctx.windows.add("last7days");
    ctx.windows.add("last30days");
    ctx.counts.weight = ctx.features.weight.coverage?.count ?? undefined;
    ctx.registerBlock("weight", "weight", () => ({
      value: dailyPoints(
        rows,
        ctx.userTz,
        undefined,
        getReadingTransform("WEIGHT", ctx.units),
      ),
    }));

    if (ctx.features.weight.bmi != null) {
      ctx.groundingValues.set("BMI", ctx.features.weight.bmi);
    }
  }

  if (ctx.sources.has("pulse") && ctx.features.pulse) {
    const rows = byType("PULSE");
    // A pulse day is the mean of its hours' means, a week the mean of its
    // days (`day-mean.ts`).
    ctx.snapshot.pulse = {
      aggregate: ctx.features.pulse,
      timeline: {
        recent: buildDailyValueRows(
          rows,
          ctx.recentCutoff,
          ctx.userTz,
          "PULSE",
        ),
        weekly: bucketWeekly(
          rows.filter((row) => row.measuredAt < ctx.recentCutoff),
          ctx.userTz,
          ctx.weekStart,
          "PULSE",
        ),
        ...(ctx.coarseTails.pulse ? { coarse: ctx.coarseTails.pulse } : {}),
      },
    };
    ctx.metrics.add("pulse");
    ctx.windows.add("last7days");
    ctx.windows.add("last30days");
    ctx.windows.add("last90days");
    ctx.counts.pulse = ctx.features.pulse.coverage?.count ?? undefined;
    ctx.registerBlock("pulse", "pulse", () => ({
      value: dailyPoints(rows, ctx.userTz, "PULSE"),
    }));
  }

  if (ctx.sources.has("mood") && ctx.features.mood && ctx.moodRows) {
    const normalised = ctx.moodRows.map((row) => ({
      measuredAt: row.moodLoggedAt,
      value: row.score,
    }));
    ctx.snapshot.mood = {
      aggregate: ctx.features.mood,
      timeline: {
        recent: buildDailyValueRows(normalised, ctx.recentCutoff, ctx.userTz),
        weekly: bucketWeekly(
          normalised.filter((row) => row.measuredAt < ctx.recentCutoff),
          ctx.userTz,
          ctx.weekStart,
        ),
      },
    };
    ctx.metrics.add("mood");
    ctx.windows.add("last7days");
    ctx.windows.add("last30days");
    ctx.counts.mood = ctx.features.mood.coverage?.count ?? undefined;
    ctx.registerBlock("mood", "mood", () => ({
      value: dailyPoints(normalised, ctx.userTz),
    }));
  }
}
