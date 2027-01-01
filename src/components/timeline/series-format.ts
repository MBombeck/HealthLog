/**
 * How a value line's number reads (v1.42, #613). The server sends each
 * series in its stored, canonical unit (minutes for sleep, kilograms for
 * weight); the person's unit preference and the duration spelling are
 * applied here, through the same formatter the day view uses
 * (`useSeriesValueFormat`), so a night reads "9 h 16 min" on both pages.
 */
import type { IsoWeekday } from "@/lib/week-start";
import {
  isTimelineRecordKey,
  type TimelineBucket,
  type TimelineDirection,
  type TimelineResponse,
} from "@/lib/day/contract";
import type { Formatters } from "@/lib/format-locale";
import { numberPair, type NumberPair } from "@/lib/i18n/number-pair";

import { addMonths, bucketAfter, bucketStart } from "./timeline-dates";

/** How one series value reads: the number, and the unit beside it. */
export interface SeriesValueFormat {
  /** "82,6", "129", or a duration that carries its own unit ("9 h 16 min"). */
  number: (key: string, value: number, unit: string | null) => string;
  /** The unit beside the number, or "" when the number carries its own. */
  unit: (key: string, unit: string | null) => string;
  /** Two values of the line side by side, with equal decimals. */
  pair: (
    key: string,
    from: number,
    to: number,
    unit: string | null,
  ) => NumberPair;
}

/**
 * The format for a series without a measurement type behind it (mood, a
 * score without a unit): one decimal, no unit.
 */
export function plainSeriesFormat(
  fmt: Pick<Formatters, "number">,
): SeriesValueFormat {
  return {
    number: (_key, value) => fmt.number(value, 1),
    unit: (_key, unit) => unit ?? "",
    pair: (_key, from, to, unit) =>
      numberPair(from, to, 1, fmt.number, unit ?? ""),
  };
}

/** "129 mmHg", "82,6 kg", "9 h 16 min". */
export function formatSeriesValue(
  key: string,
  value: number,
  unit: string | null,
  format: SeriesValueFormat,
): string {
  const number = format.number(key, value, unit);
  const shown = format.unit(key, unit);
  return shown ? `${number} ${shown}` : number;
}

/** One series in one bucket: its mean, or nothing when it has no reading. */
export interface BucketValue {
  key: string;
  unit: string | null;
  mean: number | null;
  count: number | null;
  /** The line's direction, on its latest value only. */
  direction?: TimelineDirection;
}

/**
 * Every series in the bucket that holds `date`. A series without a reading
 * in that bucket is listed with `mean: null`: the gap stays a gap.
 */
export function bucketValues(
  series: TimelineResponse["series"],
  bucket: TimelineBucket,
  date: string,
  weekStart: IsoWeekday,
): { start: string; values: BucketValue[] } {
  const start = bucketStart(date, bucket, weekStart);
  return {
    start,
    values: series.map((s) => {
      const point = s.points.find((p) => p.t === start);
      return {
        key: s.key,
        unit: s.unit,
        mean: point?.mean ?? null,
        count: point?.count ?? null,
      };
    }),
  };
}

/**
 * The bucket means each chronicle month shows (`months` newest first, as the
 * chronicle lists them). A bucket is named once, at the newest listed month
 * it overlaps: a quarter rides on its latest month with entries, never on
 * all three. Where two buckets of one series meet at one month (weeks), the
 * newer stands. Only buckets with a reading appear; a month without one
 * shows nothing rather than a number.
 */
export function chronicleMeans(
  series: TimelineResponse["series"],
  bucket: TimelineBucket,
  months: readonly string[],
): Map<string, { start: string; values: BucketValue[] }> {
  const out = new Map<string, { start: string; values: BucketValue[] }>();
  for (const s of series) {
    const points = [...s.points].sort((a, b) => (a.t < b.t ? 1 : -1));
    const taken = new Set<string>();
    for (const p of points) {
      const end = bucketAfter(p.t, bucket);
      const month = months.find(
        (m) => m < end && addMonths(m, 1) > p.t && !taken.has(m),
      );
      if (!month) continue;
      taken.add(month);
      const slot = out.get(month) ?? { start: p.t, values: [] };
      if (p.t > slot.start) slot.start = p.t;
      slot.values.push({
        key: s.key,
        unit: s.unit,
        mean: p.mean,
        count: p.count,
        direction: p === points[0] ? s.direction : undefined,
      });
      out.set(month, slot);
    }
  }
  return out;
}

/** Systolic over diastolic, one unit: "129/82 mmHg". */
function pressure(
  sys: BucketValue,
  dia: BucketValue,
  format: SeriesValueFormat,
): string {
  const unit = format.unit(sys.key, sys.unit);
  return `${format.number(sys.key, sys.mean!, sys.unit)}/${format.number(dia.key, dia.mean!, dia.unit)}${unit ? ` ${unit}` : ""}`;
}

/** One value of a means line, with the series whose colour marks it. */
export interface MeanPart {
  key: string;
  /**
   * The name of a line the person named, where the text is the value alone.
   * It gives way when the row is narrow; the value never does.
   */
  name?: string;
  /** What is read at a glance: the value, with its name on the bar. */
  text: string;
  /**
   * What stands behind it ("mean of 19 readings"): a hover, a screen reader
   * and a long press reach it, the line does not show it.
   */
  detail?: string;
  /** The line rose or fell over the span shown. */
  direction?: TimelineDirection;
}

/**
 * The means of one bucket for a glance: systolic and diastolic fold into
 * "129/82 mmHg" (marked as systolic), the rest follow as "82,6 kg". Series
 * without a value are left out; the selection bar names the gaps. A line the
 * person named themselves says its name: "8 min" could be any of them.
 */
export function meanParts(
  means: readonly BucketValue[],
  format: SeriesValueFormat,
  label: (key: string) => string,
): MeanPart[] {
  const present = means.filter(
    (m): m is BucketValue & { mean: number } => m.mean !== null,
  );
  const sys = present.find((m) => m.key === "BLOOD_PRESSURE_SYS");
  const dia = present.find((m) => m.key === "BLOOD_PRESSURE_DIA");
  const parts: MeanPart[] = [];
  for (const m of present) {
    if (sys && dia && m.key === "BLOOD_PRESSURE_DIA") continue;
    if (sys && dia && m.key === "BLOOD_PRESSURE_SYS") {
      parts.push({
        key: m.key,
        text: pressure(sys, dia, format),
        // One sign for both numbers, so only where both went the same way.
        direction: sys.direction === dia.direction ? sys.direction : undefined,
      });
      continue;
    }
    parts.push({
      key: m.key,
      ...(isTimelineRecordKey(m.key) ? { name: label(m.key) } : {}),
      text: formatSeriesValue(m.key, m.mean, m.unit, format),
      direction: m.direction,
    });
  }
  return parts;
}

/**
 * The means of one bucket with their names, readings and gaps, for the
 * selection bar: "Blood pressure 129/82 mmHg (mean of 4 readings)", then
 * "Weight no value". Systolic and diastolic fold when both have a value.
 */
export function labelledMeanParts(
  means: readonly BucketValue[],
  format: SeriesValueFormat,
  words: {
    label: (key: string) => string;
    bloodPressure: string;
    noValue: string;
    /** The readings (a symptom: the days) behind a series' mean. */
    readings: (key: string, count: number) => string;
  },
): MeanPart[] {
  const sys = means.find(
    (m) => m.key === "BLOOD_PRESSURE_SYS" && m.mean !== null,
  );
  const dia = means.find(
    (m) => m.key === "BLOOD_PRESSURE_DIA" && m.mean !== null,
  );
  const fold = sys && dia;
  const parts: MeanPart[] = [];
  for (const m of means) {
    if (fold && m.key === "BLOOD_PRESSURE_DIA") continue;
    if (fold && m.key === "BLOOD_PRESSURE_SYS") {
      parts.push({
        key: m.key,
        text: `${words.bloodPressure} ${pressure(sys, dia!, format)}`,
        detail: words.readings(sys.key, sys.count ?? 0),
      });
      continue;
    }
    parts.push({
      key: m.key,
      text:
        m.mean === null
          ? `${words.label(m.key)} ${words.noValue}`
          : `${words.label(m.key)} ${formatSeriesValue(m.key, m.mean, m.unit, format)}`,
      ...(m.mean === null
        ? {}
        : { detail: words.readings(m.key, m.count ?? 0) }),
    });
  }
  return parts;
}

/**
 * The timeline with its symptom lines (#981) and the lines of the person's
 * own metrics folded into the value lines. Each is a bucket mean like any
 * value line, so the chart, the
 * selection bar, the tables and the chronicle draw and word it as one, a symptom
 * on its fixed scale (`layoutSeries`) with the days behind each mean
 * (`useSeriesCountText`). The server's points are kept as they are.
 */
export function withOwnLines<
  T extends Pick<
    TimelineResponse,
    "series" | "symptomSeries" | "customMetricSeries"
  >,
>(timeline: T): T {
  if (timeline.symptomSeries.length + timeline.customMetricSeries.length === 0)
    return timeline;
  return {
    ...timeline,
    series: [
      ...timeline.series,
      ...timeline.symptomSeries.map((s) => ({
        key: s.key,
        unit: null,
        points: s.points,
        direction: s.direction,
      })),
      ...timeline.customMetricSeries.map((s) => ({
        key: s.key,
        unit: s.unit,
        points: s.points,
        direction: s.direction,
      })),
    ],
  };
}
