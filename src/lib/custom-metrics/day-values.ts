/**
 * The person's own metrics by local day, for the day view, the day calendar
 * and the timeline.
 *
 * Read live, like the metric's own chart. A deleted metric or entry is left
 * out, and so is an entry logged in another unit than the metric has now
 * (each entry keeps the unit it was written with), so a mean never mixes two
 * units: the rule correlation discovery follows.
 */
import { sameUnit } from "@/lib/custom-metrics/same-unit";
import type { DayResponse } from "@/lib/day/contract";
import { BAND_WINDOW_DAYS, MIN_BAND_DAYS } from "@/lib/day/values";
import { prisma } from "@/lib/db";
import { buildBaselineBand } from "@/lib/insights/derived/baseline";
import { mean } from "@/lib/stats/central";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";

export interface CustomMetricReadings {
  id: string;
  name: string;
  unit: string;
  decimals: number | null;
  entries: Array<{ value: number; measuredAt: Date }>;
  /** Live entries in the window left out for being in another unit. */
  otherUnit: number;
}

/** The live metrics, all or those `ids` names, with their live entries. */
export async function readCustomMetrics(args: {
  userId: string;
  ids?: readonly string[];
  /** Inclusive start, exclusive end. */
  from: Date;
  to: Date;
}): Promise<CustomMetricReadings[]> {
  const { userId, ids, from, to } = args;
  const metrics = await prisma.customMetric.findMany({
    where: {
      userId,
      deletedAt: null,
      ...(ids ? { id: { in: [...ids] } } : {}),
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: {
      id: true,
      name: true,
      unit: true,
      decimals: true,
      entries: {
        // The record leads the index the read needs; the metric alone would
        // have the planner scan every record's entries.
        where: { userId, deletedAt: null, measuredAt: { gte: from, lt: to } },
        orderBy: [{ measuredAt: "asc" }, { id: "asc" }],
        select: { value: true, unit: true, measuredAt: true },
      },
    },
  });
  return metrics.map((metric) => {
    const entries = metric.entries.filter((entry) =>
      sameUnit(entry.unit, metric.unit),
    );
    return {
      ...metric,
      entries,
      otherUnit: metric.entries.length - entries.length,
    };
  });
}

type DayCustomMetric = NonNullable<DayResponse["customMetrics"]>[number];

/**
 * The usual range from the means of the days before, by the measurements'
 * rule. The app knows no floor for a metric it did not define, so the range
 * stays at or above zero only while every day did. A metric that mostly reads
 * the same number has no range: "5 to 5" tells nothing.
 */
export function usualRange(
  prior: CustomMetricReadings["entries"],
  tz: string,
): DayCustomMetric["band"] {
  const days = new Map<string, number[]>();
  for (const { value, measuredAt } of prior) {
    const key = userDayKey(measuredAt, tz);
    days.set(key, [...(days.get(key) ?? []), value]);
  }
  if (days.size < MIN_BAND_DAYS) return null;
  const means = [...days.values()].map((values) => mean(values) ?? 0);
  const band = buildBaselineBand(means, null);
  if (!band || band.high <= band.low) return null;
  const floored = means.every((value) => value >= 0);
  return {
    lo: floored ? Math.max(0, band.low) : band.low,
    hi: band.high,
    n: band.sampleDays,
  };
}

/** The metrics with an entry on the day, each at the mean of its entries. */
export async function readDayCustomMetrics(args: {
  userId: string;
  day: string;
  tz: string;
  dayStart: Date;
  dayEnd: Date;
}): Promise<DayCustomMetric[]> {
  const { userId, day, tz, dayStart, dayEnd } = args;
  const metrics = await readCustomMetrics({
    userId,
    from: startOfLocalDayKey(shiftDateKey(day, -BAND_WINDOW_DAYS), tz),
    to: dayEnd,
  });
  return metrics.flatMap(({ id, name, unit, decimals, entries }) => {
    const onDay = entries.filter((entry) => entry.measuredAt >= dayStart);
    const value = mean(onDay.map((entry) => entry.value));
    if (value === null) return [];
    const prior = entries.filter((entry) => entry.measuredAt < dayStart);
    return [
      {
        metricId: id,
        name,
        unit,
        decimals,
        value,
        count: onDay.length,
        band: usualRange(prior, tz),
      },
    ];
  });
}
