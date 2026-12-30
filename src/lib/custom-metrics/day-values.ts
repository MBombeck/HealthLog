/**
 * The person's own metrics by local day, for the day view, the day calendar
 * and the timeline.
 *
 * Read live, like the metric's own chart. A deleted metric or entry is left
 * out, and so is an entry logged in another unit than the metric has now
 * (each entry keeps the unit it was written with), so a mean never mixes two
 * units: the rule correlation discovery follows.
 */
import type { DayResponse } from "@/lib/day/contract";
import { prisma } from "@/lib/db";
import { mean } from "@/lib/stats/central";

export interface CustomMetricReadings {
  id: string;
  name: string;
  unit: string;
  decimals: number | null;
  entries: Array<{ value: number; measuredAt: Date }>;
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
        where: { deletedAt: null, measuredAt: { gte: from, lt: to } },
        orderBy: [{ measuredAt: "asc" }, { id: "asc" }],
        select: { value: true, unit: true, measuredAt: true },
      },
    },
  });
  return metrics.map((metric) => ({
    ...metric,
    entries: metric.entries.filter((entry) => entry.unit === metric.unit),
  }));
}

/** The metrics with an entry on the day, each at the mean of its entries. */
export async function readDayCustomMetrics(
  userId: string,
  dayStart: Date,
  dayEnd: Date,
): Promise<NonNullable<DayResponse["customMetrics"]>> {
  const metrics = await readCustomMetrics({
    userId,
    from: dayStart,
    to: dayEnd,
  });
  return metrics.flatMap(({ id, name, unit, decimals, entries }) => {
    const value = mean(entries.map((entry) => entry.value));
    return value === null
      ? []
      : [{ metricId: id, name, unit, decimals, value, count: entries.length }];
  });
}
