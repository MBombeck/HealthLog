/**
 * The day values behind the timeline's lines, whatever kind each line is: a
 * measurement, nights of sleep, the mood score, a symptom of the person's
 * own or one of their own metrics. The same days the lines average, one
 * value per local day of the record. Lab markers are single readings and
 * have no day values here.
 */
import type { MeasurementType } from "@/generated/prisma/enums";
import {
  timelineLabMarkerId,
  timelineMetricId,
  timelineSymptomDefinitionId,
} from "@/lib/day/contract";
import { readLocalDailyCells, type DayCell } from "@/lib/day/daily-stats";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { shiftDateKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";

import { readCustomMetricCells } from "./custom-metric-series";
import type { TimelineAccess } from "./lanes";
import {
  latestUnit,
  MOOD_SERIES_KEY,
  readMoodCells,
  readNightCells,
} from "./series";
import { readSymptomCells } from "./symptom-series";
import { visibleSeriesKeys } from "./visible-series";

export interface SeriesDays {
  key: string;
  unit: string | null;
  /** Local day key to the day's value and its readings. */
  days: ReadonlyMap<string, DayCell>;
}

/**
 * The days of `[from, to]` for each of `keys` the caller may see, in the
 * order asked. A symptom or metric the record does not have is left out; a
 * visible line without a value keeps its empty entry.
 */
export async function readSeriesDays(args: {
  recordId: string;
  keys: readonly string[];
  from: string;
  to: string;
  tz: string;
  access: TimelineAccess;
}): Promise<SeriesDays[]> {
  const { recordId, keys, from, to, tz, access } = args;
  const typeKeys = visibleSeriesKeys(keys, access);
  const types = typeKeys.filter(
    (key) => key !== MOOD_SERIES_KEY && key !== "SLEEP_DURATION",
  ) as MeasurementType[];
  const measured = typeKeys.filter((key) => key !== MOOD_SERIES_KEY);
  const idsOf = (idOf: (key: string) => string | null) =>
    keys.map(idOf).filter((id): id is string => id !== null);
  const priorityJson =
    measured.length > 0 ? await loadUserSourcePriority(recordId) : null;
  const [cells, nights, mood, symptoms, metrics, units] = await Promise.all([
    readLocalDailyCells({
      userId: recordId,
      types,
      from: startOfLocalDayKey(from, tz),
      to: startOfLocalDayKey(shiftDateKey(to, 1), tz),
      tz,
      priorityJson,
    }),
    typeKeys.includes("SLEEP_DURATION")
      ? readNightCells({ userId: recordId, from, to, tz, priorityJson })
      : null,
    typeKeys.includes(MOOD_SERIES_KEY)
      ? readMoodCells({ userId: recordId, from, to })
      : null,
    readSymptomCells({
      recordId,
      ids: idsOf(timelineSymptomDefinitionId),
      from,
      to,
      tz,
      access,
    }),
    readCustomMetricCells({
      recordId,
      ids: idsOf(timelineMetricId),
      from,
      to,
      tz,
      access,
    }),
    Promise.all(
      measured.map(
        async (key) =>
          [key, await latestUnit(recordId, key as MeasurementType)] as const,
      ),
    ),
  ]);
  const unitOf = new Map(units);
  const visible = new Set(typeKeys);
  return keys.flatMap((key): SeriesDays[] => {
    if (timelineLabMarkerId(key) !== null) return [];
    const symptomId = timelineSymptomDefinitionId(key);
    if (symptomId !== null) {
      const days = symptoms.get(symptomId);
      return days ? [{ key, unit: null, days }] : [];
    }
    const metricId = timelineMetricId(key);
    if (metricId !== null) {
      const metric = metrics.get(metricId);
      return metric ? [{ key, unit: metric.unit, days: metric.days }] : [];
    }
    if (!visible.has(key)) return [];
    const days =
      key === MOOD_SERIES_KEY
        ? mood
        : key === "SLEEP_DURATION"
          ? nights
          : cells.get(key as MeasurementType);
    return [{ key, unit: unitOf.get(key) ?? null, days: days ?? new Map() }];
  });
}
