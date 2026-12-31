/**
 * The usual range behind one line of the timeline: the range the day view
 * shows beside the same value on the day of the point held, read the same way.
 */
import type { MeasurementType } from "@/generated/prisma/enums";
import { readCustomMetrics, usualRange } from "@/lib/custom-metrics/day-values";
import {
  timelineMetricId,
  type TimelineUsualRangeResponse,
} from "@/lib/day/contract";
import { BAND_WINDOW_DAYS, readDayBands } from "@/lib/day/values";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { shiftDateKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";

import type { TimelineAccess } from "./lanes";
import { MOOD_SERIES_KEY } from "./series";
import { visibleSeriesKeys } from "./visible-series";

export async function loadUsualRange(args: {
  recordId: string;
  key: string;
  date: string;
  tz: string;
  access: TimelineAccess;
}): Promise<TimelineUsualRangeResponse> {
  const { recordId, key, date, tz, access } = args;
  const metricId = timelineMetricId(key);
  if (metricId !== null) {
    if (!access.domainVisible("measurements")) return { key, band: null };
    const [metric] = await readCustomMetrics({
      userId: recordId,
      ids: [metricId],
      from: startOfLocalDayKey(shiftDateKey(date, -BAND_WINDOW_DAYS), tz),
      to: startOfLocalDayKey(date, tz),
    });
    return { key, band: metric ? usualRange(metric.entries, tz) : null };
  }
  // A night and a mood have no range in the day view either.
  if (
    key === MOOD_SERIES_KEY ||
    key === "SLEEP_DURATION" ||
    visibleSeriesKeys([key], access).length === 0
  ) {
    return { key, band: null };
  }
  const type = key as MeasurementType;
  const bands = await readDayBands({
    userId: recordId,
    day: date,
    tz,
    types: [type],
    priorityJson: await loadUserSourcePriority(recordId),
    floor: null,
  });
  return { key, band: bands.get(type) ?? null };
}
