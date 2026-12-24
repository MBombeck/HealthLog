/**
 * The bars a nutrient chart draws for a range, from the served day series.
 *
 * Today is still running and draws no bar, like it counts in no mean. Days
 * before the record's first day are left out, so a new record does not start
 * on a row of empty days. The fixed tabs (7, 30, 90) draw a bar a day; "All"
 * folds into weeks past 90 days and months past 730, the chart standard's
 * ladder (`bucket-time-series.ts`). A week's or month's bar is the mean per
 * logged day in it, never its sum spread over seven days: a missing day is
 * missing, not zero.
 */
import { weekStartOfDateKey, type IsoWeekday } from "@/lib/week-start";

export type NutrientChartBucket = "day" | "week" | "month";

export interface NutrientChartPoint {
  /** The day, or the first day of the week or month. */
  key: string;
  /** Mean per logged day; null where nothing was logged. */
  amount: number | null;
  /** Logged days behind the bar. */
  count: number;
}

export interface NutrientChartDay {
  day: string;
  amount: number;
  /** Absent on an older server: read as logged when the amount is above 0. */
  logged?: boolean;
  partial?: boolean;
}

/** The grain of a range: 0 is "All", which follows the span. */
export function nutrientChartBucket(
  range: number,
  spanDays: number,
): NutrientChartBucket {
  if (range > 0 || spanDays <= 90) return "day";
  return spanDays <= 730 ? "week" : "month";
}

export function nutrientChartPoints(
  days: ReadonlyArray<NutrientChartDay>,
  options: { range: number; firstDay: string | null; weekStart: IsoWeekday },
): { bucket: NutrientChartBucket; points: NutrientChartPoint[] } {
  const shown = days.filter(
    (d) =>
      !d.partial && (options.firstDay === null || d.day >= options.firstDay),
  );
  const bucket = nutrientChartBucket(options.range, shown.length);
  const logged = (d: NutrientChartDay) => d.logged ?? d.amount > 0;
  if (bucket === "day") {
    return {
      bucket,
      points: shown.map((d) => ({
        key: d.day,
        amount: logged(d) ? d.amount : null,
        count: logged(d) ? 1 : 0,
      })),
    };
  }
  const groups = new Map<string, { sum: number; count: number }>();
  for (const d of shown) {
    const key =
      bucket === "week"
        ? weekStartOfDateKey(d.day, options.weekStart)
        : `${d.day.slice(0, 7)}-01`;
    const group = groups.get(key) ?? { sum: 0, count: 0 };
    if (logged(d)) {
      group.sum += d.amount;
      group.count += 1;
    }
    groups.set(key, group);
  }
  return {
    bucket,
    points: [...groups.entries()].map(([key, g]) => ({
      key,
      amount: g.count > 0 ? g.sum / g.count : null,
      count: g.count,
    })),
  };
}
