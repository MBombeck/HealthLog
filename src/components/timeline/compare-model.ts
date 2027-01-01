/**
 * The comparison before and after an entry, on the client: which entries
 * offer it, the stretch the chart shows meanwhile, and how the server's
 * numbers are worded. The averages and the direction are the server's
 * (`GET /api/timeline/compare`).
 */
import {
  TIMELINE_COMPARE_MIN_DAYS,
  type TimelineCompareResponse,
  type TimelineCompareValue,
  type TimelineItem,
  type TimelineLane,
  type TimelineLaneKey,
} from "@/lib/day/contract";

import type { SeriesValueFormat } from "./series-format";
import { groupKey } from "./medication-rows";
import { dayKey, dayNumber } from "./timeline-dates";
import type { TimeWindow } from "./timeline-geometry";
import { itemsInPeriod } from "./timeline-interaction";

/** The entry a comparison is about; its first day splits the time. */
export interface CompareTarget {
  lane: TimelineLaneKey;
  item: TimelineItem;
}

const COMPARABLE_KINDS: ReadonlySet<TimelineItem["kind"]> = new Set([
  "lifeEvent",
  "episode",
  "chronic",
  "medication",
  "course",
  "doseChange",
]);

/**
 * Whether the values can be compared before and after `item` began: a
 * medication or a dose, an illness, a life event, with a first day the
 * record states. The start is looked up among the lane's own items, because
 * a medication's row is put together from several and can begin on a day
 * nobody entered (the day after its last course). Not before two weeks have
 * passed: until then no value can have enough days after it.
 */
export function isComparable(
  lanes: readonly TimelineLane[],
  { lane, item }: CompareTarget,
  today: string,
): boolean {
  if (
    item.precision !== "DAY" ||
    dayNumber(today) - dayNumber(item.start) + 1 < TIMELINE_COMPARE_MIN_DAYS
  )
    return false;
  return !!lanes
    .find((l) => l.key === lane)
    ?.items.some(
      (stated) =>
        COMPARABLE_KINDS.has(stated.kind) &&
        groupKey(stated) === groupKey(item) &&
        stated.start === item.start &&
        stated.startKnown,
    );
}

/** The entry's name with its dose: "Metoprolol 50 mg". */
export function compareName(words: {
  label: string;
  sub: string | null;
}): string {
  return [words.label, words.sub].filter(Boolean).join(" ");
}

/** Days the chart shows while comparing, as the three-month view does. */
const COMPARE_WINDOW_DAYS = 91;
/** Room after the four weeks, so they stand near the middle. */
const COMPARE_WINDOW_TAIL = 45;

/** Three months around `date`, both sides of it whole, never past `today`. */
export function compareWindow(date: string, today: string): TimeWindow {
  const tail = dayKey(dayNumber(date) + COMPARE_WINDOW_TAIL);
  const to = tail < today ? tail : today;
  return { from: dayKey(dayNumber(to) - COMPARE_WINDOW_DAYS + 1), to };
}

/**
 * What else began or ended in the compared weeks, worded as the selection
 * bar words a period, without the compared entry itself.
 */
export function compareAlongside(
  compare: TimelineCompareResponse,
  target: CompareTarget,
  today: string,
): CompareTarget[] {
  return itemsInPeriod(
    compare.lanes,
    compare.before.from,
    compare.after.to,
    today,
  )
    .filter(
      ({ item, through }) =>
        !through &&
        !(
          groupKey(item) === groupKey(target.item) &&
          item.start === target.item.start
        ),
    )
    .map(({ lane, item }) => ({ lane, item }));
}

/** A value both of whose averages are told. */
export type ToldValue = TimelineCompareValue & {
  before: { mean: number };
  after: { mean: number };
};

export function isTold(value: TimelineCompareValue): value is ToldValue {
  return value.before.mean !== null && value.after.mean !== null;
}

/** Both averages of a value as they read, and what lies between them. */
export function toldTexts(
  value: ToldValue,
  format: SeriesValueFormat,
  same: string,
): { before: string; after: string; unit: string; difference: string } {
  const { from, to, unit, difference } = format.pair(
    value.key,
    value.before.mean,
    value.after.mean,
    value.unit,
  );
  return {
    before: from,
    after: to,
    unit,
    difference: (value.change !== "same" && difference) || same,
  };
}

/** How many days each side holds. */
export function sideDays(
  compare: Pick<TimelineCompareResponse, "before" | "after">,
): { before: number; after: number } {
  const days = ({ from, to }: { from: string; to: string }) =>
    dayNumber(to) - dayNumber(from) + 1;
  return { before: days(compare.before), after: days(compare.after) };
}

/**
 * Set when no value has an average: the reason is then said once, and there
 * is nothing to list per value. It names the measured days where every value
 * has the same.
 */
export function sharedTooFew(
  values: readonly TimelineCompareValue[],
): { days: { before: number; after: number } | null } | null {
  const [first] = values;
  if (!first || values.some(isTold)) return null;
  const alike = values.every(
    (v) =>
      v.before.days === first.before.days && v.after.days === first.after.days,
  );
  return {
    days: alike ? { before: first.before.days, after: first.after.days } : null,
  };
}
