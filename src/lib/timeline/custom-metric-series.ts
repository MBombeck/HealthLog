/**
 * The person's own metrics as lines on the timeline: per bucket the mean of
 * its entries and how many there were, as a measurement line is.
 *
 * Read under the `measurements` sharing domain, as the metrics' own routes
 * are. No module owns them.
 */
import { readCustomMetrics } from "@/lib/custom-metrics/day-values";
import {
  timelineMetricKey,
  type TimelineBucket,
  type TimelineCustomMetricOption,
  type TimelineCustomMetricSeries,
} from "@/lib/day/contract";
import type { DayCell } from "@/lib/day/daily-stats";
import { prisma } from "@/lib/db";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import { loadUserWeekStart } from "@/lib/user-format-preferences";

import type { TimelineAccess } from "./lanes";
import { foldDays } from "./series";

/** Entries by local day, each day at its mean and weighing its entries. */
function dayCells(
  entries: ReadonlyArray<{ value: number; measuredAt: Date }>,
  tz: string,
): Map<string, DayCell> {
  const days = new Map<string, DayCell>();
  for (const { value, measuredAt } of entries) {
    const day = userDayKey(measuredAt, tz);
    const held = days.get(day) ?? { value: 0, count: 0 };
    const count = held.count + 1;
    days.set(day, { value: held.value + (value - held.value) / count, count });
  }
  return days;
}

/**
 * The lines of the metrics `ids` names, in that order, over `[from, to]`.
 * An id the record does not have, or no longer has, is left out; a metric
 * without an entry in the window keeps its empty line, so the page can still
 * name and untick it.
 */
export async function loadCustomMetricSeries(args: {
  recordId: string;
  ids: readonly string[];
  from: string;
  to: string;
  tz: string;
  bucket: TimelineBucket;
  access: TimelineAccess;
}): Promise<TimelineCustomMetricSeries[]> {
  const { recordId, ids, from, to, tz, bucket, access } = args;
  if (ids.length === 0 || !access.domainVisible("measurements")) return [];
  const [metrics, weekStart] = await Promise.all([
    readCustomMetrics({
      userId: recordId,
      ids,
      from: startOfLocalDayKey(from, tz),
      to: startOfLocalDayKey(shiftDateKey(to, 1), tz),
    }),
    loadUserWeekStart(recordId),
  ]);
  const found = new Map(metrics.map((metric) => [metric.id, metric]));
  return ids.flatMap((id) => {
    const metric = found.get(id);
    if (!metric) return [];
    return [
      {
        ...optionOf(metric),
        points: foldDays(dayCells(metric.entries, tz), bucket, weekStart),
      },
    ];
  });
}

/** The day values of the metrics `ids` names over `[from, to]`, by id. */
export async function readCustomMetricCells(args: {
  recordId: string;
  ids: readonly string[];
  from: string;
  to: string;
  tz: string;
  access: TimelineAccess;
}): Promise<Map<string, { unit: string; days: Map<string, DayCell> }>> {
  const { recordId, ids, from, to, tz, access } = args;
  if (ids.length === 0 || !access.domainVisible("measurements"))
    return new Map();
  const metrics = await readCustomMetrics({
    userId: recordId,
    ids,
    from: startOfLocalDayKey(from, tz),
    to: startOfLocalDayKey(shiftDateKey(to, 1), tz),
  });
  return new Map(
    metrics.map((metric) => [
      metric.id,
      { unit: metric.unit, days: dayCells(metric.entries, tz) },
    ]),
  );
}

const optionOf = (metric: {
  id: string;
  name: string;
  unit: string;
  decimals: number | null;
}): TimelineCustomMetricOption => ({
  key: timelineMetricKey(metric.id),
  metricId: metric.id,
  name: metric.name,
  unit: metric.unit,
  decimals: metric.decimals,
});

/**
 * The first local day any of the metrics `ids` names has an entry on, or
 * null: an `all` window reaches back to it, as to a chosen symptom's.
 */
export async function firstCustomMetricDay(args: {
  recordId: string;
  ids: readonly string[];
  tz: string;
  access: TimelineAccess;
}): Promise<string | null> {
  const { recordId, ids, tz, access } = args;
  if (ids.length === 0 || !access.domainVisible("measurements")) return null;
  const first = await prisma.customMetricEntry.findFirst({
    where: {
      userId: recordId,
      deletedAt: null,
      customMetricId: { in: [...ids] },
      metric: { deletedAt: null },
    },
    orderBy: { measuredAt: "asc" },
    select: { measuredAt: true },
  });
  // An entry holds no zone of its own, so the profile's decides its day.
  const at = first?.measuredAt;
  return at ? userDayKey(at, tz) : null;
}

/** Every metric of the record with at least one entry, whatever the window. */
export async function loadAvailableCustomMetrics(args: {
  recordId: string;
  access: TimelineAccess;
}): Promise<TimelineCustomMetricOption[]> {
  const { recordId, access } = args;
  if (!access.domainVisible("measurements")) return [];
  const metrics = await prisma.customMetric.findMany({
    where: {
      userId: recordId,
      deletedAt: null,
      entries: { some: { deletedAt: null } },
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: { id: true, name: true, unit: true, decimals: true },
  });
  return metrics.map(optionOf);
}
