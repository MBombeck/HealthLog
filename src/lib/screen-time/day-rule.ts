/**
 * Whether a screen-time day counts: one rule for `GET /api/screen-time` and
 * the backup files, so the view and a file cannot disagree about a day.
 *
 * A `ScreenTimeDay` row holds what the minutes went to; its figures are day
 * total measurements (SCREEN_TIME, SCREEN_TIME_EVENING, PHONE_UNLOCKS). A
 * day counts unless the person deleted its SCREEN_TIME figure and no live
 * one replaced it: deleting the day's screen time takes its categories and
 * app names with it.
 *
 * A figure belongs to the phone's own day, which its `stats:<identifier>:
 * <YYYY-MM-DD>` id names. A portable restore writes the figures back
 * without that id; such a figure belongs to the local day of its instant,
 * which the sync anchors at local noon (`canonicalDailyTimestamp`), in the
 * zone it carries or else the profile's (`readingDayKey`).
 */
import { readingDayKey } from "@/lib/tz/reading-zone";

/** The day figures of a screen-time day. */
export const SCREEN_TIME_FIGURES = [
  "SCREEN_TIME",
  "SCREEN_TIME_EVENING",
  "PHONE_UNLOCKS",
] as const;

export interface ScreenTimeFigureRow {
  type: string;
  value: number;
  externalId: string | null;
  measuredAt: Date;
  /** The zone the figure was taken in, when it carries one. */
  timeZone?: string | null;
  deletedAt: Date | null;
}

export interface ScreenTimeDayFigures {
  /** Live figures per day: type to rounded value. */
  live: Map<string, Partial<Record<string, number>>>;
  /** Days whose SCREEN_TIME figure is a tombstone. */
  deleted: Set<string>;
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** The phone's day a figure belongs to. */
export function figureDay(row: ScreenTimeFigureRow, timezone: string): string {
  const fromId = row.externalId?.startsWith("stats:")
    ? row.externalId.slice(-10)
    : null;
  return fromId && DAY_KEY.test(fromId)
    ? fromId
    : readingDayKey(row.measuredAt, row.timeZone, timezone);
}

/** The figures of an account by day, live and deleted. */
export function foldScreenTimeFigures(
  rows: readonly ScreenTimeFigureRow[],
  timezone: string,
): ScreenTimeDayFigures {
  const live = new Map<string, Partial<Record<string, number>>>();
  const deleted = new Set<string>();
  for (const row of rows) {
    const day = figureDay(row, timezone);
    if (row.deletedAt !== null) {
      if (row.type === "SCREEN_TIME") deleted.add(day);
      continue;
    }
    const figures = live.get(day) ?? {};
    figures[row.type] = Math.round(row.value);
    live.set(day, figures);
  }
  return { live, deleted };
}

/** The rule: a day counts unless its screen time was deleted and not replaced. */
export function screenTimeDayCounts(
  day: string,
  figures: ScreenTimeDayFigures,
): boolean {
  return (
    figures.live.get(day)?.SCREEN_TIME != null || !figures.deleted.has(day)
  );
}
