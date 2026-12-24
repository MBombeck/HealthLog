import { readingDayKey } from "@/lib/tz/reading-zone";

/**
 * The rows of a capped read without each capped type's oldest local day.
 *
 * A read capped newest-first keeps the newest rows of a type, so its oldest
 * day (the reading's own day, `reading-zone.ts`) lost its earlier rows to
 * the cap. Left in, that day reads as an outlier in every day series built
 * from the rows, so it is left out whole. Types the cap did not touch keep
 * every row.
 */
export function withoutCutOffDays<
  T extends { type: string; measuredAt: Date; timeZone?: string | null },
>(rows: readonly T[], cappedTypes: readonly string[], tz: string): T[] {
  if (cappedTypes.length === 0) return [...rows];
  const capped = new Set(cappedTypes);
  const cutDay = new Map<string, string>();
  for (const row of rows) {
    if (!capped.has(row.type)) continue;
    const day = readingDayKey(row.measuredAt, row.timeZone, tz);
    const seen = cutDay.get(row.type);
    if (seen === undefined || day < seen) cutDay.set(row.type, day);
  }
  return rows.filter(
    (row) =>
      !capped.has(row.type) ||
      readingDayKey(row.measuredAt, row.timeZone, tz) !== cutDay.get(row.type),
  );
}
