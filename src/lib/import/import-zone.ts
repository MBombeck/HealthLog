/**
 * The zone a file import reads a local date and time in.
 *
 * A file such as a CSV export writes a wall-clock time without an offset. The
 * import reads it in the zone the person chose on the preview, or in the
 * account's zone when they chose none. That one zone then decides everything
 * about the row: the instant it is stored at, the calendar day it is filed
 * under (a mood entry's `date`, a lab reading's duplicate day) and the zone a
 * row keeps beside its day (`MoodEntry.tz`). Reading the time in one zone and
 * cutting the day in another moved an entry near midnight to the day before
 * or after the one the preview showed.
 *
 * Every importer that takes a chosen zone resolves it here, once, and hands
 * the result to both its reader and its writer. `import-zone-guard.test.ts`
 * holds the importers to it. A zone that means "today for the account" (the
 * medication import's start date) stays the account's own and is not an
 * import zone.
 */
export function importZone(
  chosen: string | undefined,
  accountZone: string,
): string {
  return chosen ?? accountZone;
}
