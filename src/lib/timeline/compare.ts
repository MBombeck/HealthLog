/**
 * The values of the four weeks before and after one day of the timeline.
 *
 * The day itself opens the time after: the first dose, the first day in the
 * new flat. Both sides are the record's own local days, so a side is always
 * 28 calendar days, whatever the clocks did in between. While fewer than
 * four weeks have passed the time after ends today, and the answer says so.
 *
 * Nothing here says why a value moved. What else began or ended in the same
 * weeks is sent beside the numbers, so the reader sees it too.
 */
import type { MeasurementType } from "@/generated/prisma/enums";
import {
  TIMELINE_COMPARE_DAYS,
  TIMELINE_COMPARE_MIN_DAYS,
  type TimelineCompareResponse,
  type TimelineCompareValue,
  type TimelineItem,
  type TimelineLaneKey,
} from "@/lib/day/contract";
import { prisma } from "@/lib/db";
import { levelChange } from "@/lib/insights/derived/level-change";
import { isCumulativeDaySumType } from "@/lib/measurements/cumulative-day-sum";
import { isPlausibleMetricValue } from "@/lib/measurements/value-domain";
import { hasEffectView } from "@/lib/medications/efficacy/effective-targets";
import { mean, roundTo } from "@/lib/stats/central";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";

import { readSeriesDays, type SeriesDays } from "./day-cells";
import { LANE_READERS, laneVisible, type TimelineAccess } from "./lanes";

export interface CompareSpans {
  before: { from: string; to: string };
  after: { from: string; to: string; complete: boolean };
}

/** The two sides of `date`, the later one never past `today`. */
export function compareSpans(date: string, today: string): CompareSpans {
  const last = shiftDateKey(date, TIMELINE_COMPARE_DAYS - 1);
  return {
    before: {
      from: shiftDateKey(date, -TIMELINE_COMPARE_DAYS),
      to: shiftDateKey(date, -1),
    },
    after: {
      from: date,
      to: last < today ? last : today,
      complete: last <= today,
    },
  };
}

/** One series on both sides. */
export function compareValue(
  series: SeriesDays,
  spans: CompareSpans,
  today: string,
): TimelineCompareValue {
  const type = series.key as MeasurementType;
  // Today's total is still growing; as a day it would pull the mean down.
  const total = isCumulativeDaySumType(type);
  const side = ({ from, to }: { from: string; to: string }) => {
    const values: number[] = [];
    for (const [day, cell] of series.days) {
      if (day < from || day > to) continue;
      if (total ? day === today : !isPlausibleMetricValue(type, cell.value))
        continue;
      values.push(cell.value);
    }
    return values;
  };
  const before = side(spans.before);
  const after = side(spans.after);
  const enough =
    before.length >= TIMELINE_COMPARE_MIN_DAYS &&
    after.length >= TIMELINE_COMPARE_MIN_DAYS;
  const told = (values: number[]) => ({
    mean: enough ? roundTo(mean(values)!, 2) : null,
    days: values.length,
  });
  return {
    key: series.key,
    unit: series.unit,
    before: told(before),
    after: told(after),
    change: enough ? levelChange(series.key, before, after) : null,
  };
}

/**
 * The lanes whose entries happen to a person. Lab days, exams, documents and
 * seizure or allergy entries say what was found or filed, not what changed.
 */
const COMPARE_LANES: readonly TimelineLaneKey[] = [
  "life",
  "illness",
  "medications",
  "vaccinations",
  "visits",
  "cycle",
];

/**
 * The items that begin or end inside `[from, to]`, a medication whole when
 * any item of it does. A menstrual cycle turns over every month whatever
 * else happens and is left out; a pregnancy is not.
 */
export function itemsChanging(
  items: readonly TimelineItem[],
  from: string,
  to: string,
): TimelineItem[] {
  const inside = (day: string | null) =>
    day !== null && day >= from && day <= to;
  const groups = new Set(
    items
      .filter((i) => i.kind !== "cycle" && (inside(i.start) || inside(i.end)))
      .map((i) => i.group ?? i.id),
  );
  return items.filter((i) => groups.has(i.group ?? i.id));
}

export async function loadTimelineCompare(args: {
  recordId: string;
  date: string;
  seriesKeys: readonly string[];
  access: TimelineAccess;
  tz: string;
  now?: Date;
}): Promise<TimelineCompareResponse> {
  const { recordId, date, access, tz } = args;
  const today = userDayKey(args.now ?? new Date(), tz);
  const spans = compareSpans(date, today);
  const from = spans.before.from;
  const to = spans.after.to;
  const lanes = COMPARE_LANES.filter((key) => laneVisible(key, access));
  const [series, reads] = await Promise.all([
    readSeriesDays({ recordId, keys: args.seriesKeys, from, to, tz, access }),
    Promise.all(
      lanes.map((key) => LANE_READERS[key]({ userId: recordId, tz, access })),
    ),
  ]);
  const medications = reads[lanes.indexOf("medications")]?.items ?? [];
  return {
    date,
    ...spans,
    values: series.map((s) => compareValue(s, spans, today)),
    lanes: lanes.flatMap((key, i) => {
      const items = itemsChanging(reads[i].items, from, to);
      return items.length > 0 ? [{ key, items }] : [];
    }),
    effectMedicationIds: await withEffectView(
      recordId,
      medications
        .filter((item) => item.start === date)
        .map((item) => item.group ?? item.id),
    ),
  };
}

/** Those of the record's medications `ids` that have an effect view. */
async function withEffectView(
  recordId: string,
  ids: readonly string[],
): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.medication.findMany({
    where: { userId: recordId, id: { in: [...new Set(ids)] } },
    select: {
      id: true,
      name: true,
      treatmentClass: true,
      atcCode: true,
      oneShot: true,
    },
  });
  const shown = await Promise.all(rows.map(hasEffectView));
  return rows.filter((_, i) => shown[i]).map((row) => row.id);
}
