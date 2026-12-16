/**
 * One local day of SpO2 or HRV readings, for the intraday chart on the SpO2
 * and HRV pages: the same read as the pulse chart's day
 * (`intraday-pulse-io.ts`), without the resting baseline and the tension
 * read, which are heart-rate concepts.
 *
 *   - raw readings fold into ten-minute buckets in Postgres
 *     (`readLocalDayMinuteBuckets`), samples only: a provider's one value a
 *     night (Garmin's SpO2 and HRV averages) is not a reading of the hour it
 *     is stamped on;
 *   - a day outside the raw window reads back from the dense fold's hourly
 *     means (`stats:<HK>:<day>T<HH>`), as the pulse chart does.
 *
 * One source per day, never a mix: of the sources holding readings that
 * day, the one the person's source order ranks first for the type, as a day
 * value would pick it (`getSourceLadder`). HRV has two types, never drawn
 * together: the day charts the one with more samples that day, the account's
 * measure on a tie (`dayChartHrvMeasure`), so a watch's SDNN samples beside
 * one nightly RMSSD value still draw the day. The answer names the type and
 * the source, and the chart names the measure. A type owned by a module the account switched off (RMSSD under
 * recovery) is not read, as on the sleep page's night lines.
 */
import { prisma } from "@/lib/db";
import type {
  MeasurementSource,
  MeasurementType,
} from "@/generated/prisma/client";
import { metricKeyForType } from "@/lib/measurements/cumulative-day-sum";
import {
  getSourceLadder,
  parseSourcePriority,
} from "@/lib/validations/source-priority";
import { readLocalDayMinuteBuckets } from "@/lib/measurements/dense-bucket-read";
import { getUnitForType } from "@/lib/measurements/unit-map";
import { localDayWindow } from "@/lib/tz/local-day";
import { roundTo } from "@/lib/stats/central";
import {
  dayChartHrvMeasure,
  HRV_MEASURES,
} from "@/lib/measurements/hrv-measure";
import { readPrimaryHrvMeasure } from "@/lib/measurements/hrv-measure-read";
import {
  BUCKET_MINUTES,
  HOURLY_BUCKET_MINUTES,
  computeHourlyMeanSeries,
  makeLocalResolver,
  type IntradayHrBucket,
  type IntradayResolution,
} from "@/lib/analytics/intraday-pulse";

export const INTRADAY_VITAL_KINDS = ["spo2", "hrv"] as const;
export type IntradayVitalKind = (typeof INTRADAY_VITAL_KINDS)[number];

const KIND_TYPES: Record<IntradayVitalKind, readonly MeasurementType[]> = {
  spo2: ["OXYGEN_SATURATION"],
  hrv: HRV_MEASURES,
};

/** An hourly mean the dense fold wrote: `stats:<HK>:<YYYY-MM-DD>T<HH>`. */
const HOURLY_STATS_ID = /^stats:[^:]+:\d{4}-\d{2}-\d{2}T\d{2}$/;

export interface IntradayVitalResult {
  dateKey: string;
  timezone: string;
  kind: IntradayVitalKind;
  /** The type charted; null when the day holds no reading of any. */
  type: MeasurementType | null;
  /** The one source charted; null with `type`. */
  source: MeasurementSource | null;
  unit: string;
  bucketMinutes: number;
  series: IntradayHrBucket[];
  resolution: IntradayResolution;
}

/** The day's sources of `type`, in the order the person's ladder ranks them. */
async function rankedSources(
  userId: string,
  type: MeasurementType,
  window: { dayStart: Date; dayEnd: Date },
  priorityJson: unknown,
): Promise<MeasurementSource[]> {
  // At most one row per source: which sources wrote this type that day.
  const present = await prisma.measurement.groupBy({
    by: ["source"],
    where: {
      userId,
      type,
      deletedAt: null,
      measuredAt: { gte: window.dayStart, lt: window.dayEnd },
    },
  });
  const metricKey = metricKeyForType(type);
  const ladder = metricKey
    ? getSourceLadder(parseSourcePriority(priorityJson), metricKey)
    : [];
  const rank = (s: MeasurementSource) => {
    const i = ladder.indexOf(s);
    return i === -1 ? ladder.length : i;
  };
  return present
    .map((row) => row.source)
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

async function readSource(
  userId: string,
  timezone: string,
  dateKey: string,
  type: MeasurementType,
  source: MeasurementSource,
  window: { dayStart: Date; dayEnd: Date },
): Promise<{ series: IntradayHrBucket[]; resolution: IntradayResolution }> {
  const raw = await readLocalDayMinuteBuckets({
    userId,
    type,
    dateKey,
    timeZone: timezone,
    bucketMinutes: BUCKET_MINUTES,
    sources: [source],
    samplesOnly: true,
  });
  if (raw.length > 0) {
    return {
      resolution: "tenMin",
      series: raw.map((b) => ({
        startMinute: b.startMinute,
        mean: roundTo(b.sum / b.n, 1),
        count: b.n,
        min: roundTo(b.min, 1),
        max: roundTo(b.max, 1),
      })),
    };
  }
  // The dense fold's hourly means of the day: at most 24 rows.
  const folded = await prisma.measurement.findMany({
    where: {
      userId,
      type,
      source,
      deletedAt: null,
      measuredAt: { gte: window.dayStart, lt: window.dayEnd },
      externalId: { startsWith: "stats:" },
    },
    orderBy: { measuredAt: "asc" },
    select: { value: true, measuredAt: true, externalId: true },
  });
  return {
    resolution: "hourly",
    series: computeHourlyMeanSeries(
      folded.filter((r) => HOURLY_STATS_ID.test(r.externalId ?? "")),
      dateKey,
      makeLocalResolver(timezone),
    ),
  };
}

/**
 * Read one local day of `kind`. `visibleTypes` are the types the account may
 * read (`visibleOverlayTypes`), `priorityJson` the account's source order
 * (`loadUserSourcePriority`).
 */
export async function loadIntradayVital(
  userId: string,
  timezone: string,
  dateKey: string,
  kind: IntradayVitalKind,
  visibleTypes: ReadonlySet<MeasurementType>,
  priorityJson: unknown,
): Promise<IntradayVitalResult> {
  const window = localDayWindow(dateKey, timezone);
  // Each type's first-ranked source with readings.
  const found = new Map<MeasurementType, IntradayVitalResult>();
  for (const type of KIND_TYPES[kind]) {
    if (!visibleTypes.has(type)) continue;
    for (const source of await rankedSources(
      userId,
      type,
      window,
      priorityJson,
    )) {
      const { series, resolution } = await readSource(
        userId,
        timezone,
        dateKey,
        type,
        source,
        window,
      );
      if (series.length === 0) continue;
      found.set(type, {
        dateKey,
        timezone,
        kind,
        type,
        source,
        unit: getUnitForType(type),
        bucketMinutes:
          resolution === "hourly" ? HOURLY_BUCKET_MINUTES : BUCKET_MINUTES,
        series,
        resolution,
      });
      break;
    }
  }
  const chosen =
    kind === "hrv" && found.size > 1
      ? dayChartHrvMeasure(
          (measure) =>
            found.get(measure)?.series.reduce((n, b) => n + b.count, 0) ?? 0,
          await readPrimaryHrvMeasure(userId),
        )
      : ([...found.keys()][0] ?? null);
  if (chosen) return found.get(chosen)!;
  return {
    dateKey,
    timezone,
    kind,
    type: null,
    source: null,
    unit: getUnitForType(KIND_TYPES[kind][0]!),
    bucketMinutes: BUCKET_MINUTES,
    series: [],
    resolution: "tenMin",
  };
}
