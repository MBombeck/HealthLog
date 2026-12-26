/**
 * An instant in a `DateTimeField`, and back: the one conversion between the
 * wall clock a person reads or types and the instant that is stored.
 *
 * The wall clock is the profile's, never the browser's. Every list, card and
 * report shows times in the profile's zone, so a field that was read in the
 * browser's stored a dose hours beside the time the person typed as soon as
 * the two differed (#2279). Callers pass the zone from `useDisplayTimezone()`,
 * the zone the times around the field are printed in.
 *
 * The field holds a local `yyyy-MM-ddTHH:mm`, so the seconds of a stored
 * instant are not in its text. An edit therefore reads the field against the
 * stored instant: text the person left as it opened stands for the stored
 * instant, to the millisecond, and only changed text is a new time. A form
 * that re-parsed its text moved every row it saved to the full minute, which
 * split a blood pressure reading, doubled a synced one on the next full sync
 * and moved a mood entry to another day.
 *
 * When the clocks change, a wall-clock time can be missing or occur twice:
 *
 *   - An hour the spring change skips is read with the offset before it, so
 *     02:30 becomes 03:30 (`zonedWallClockToUtc`).
 *   - An hour the autumn change repeats has two instants. An edit takes the
 *     one nearer to the stored instant, so correcting the minutes never moves
 *     a row by an hour. A new entry takes the first one, except while the
 *     second pass is running: then the time just read off the clock is meant.
 */
import { formatInUserTz, tzOffsetMinutes, userDayKey } from "./format";
import { zonedWallClockToUtc } from "./wall-clock";

const HOUR_MS = 3_600_000;
const FIELD_TEXT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** The field's text for an instant, on the wall clock of `timeZone`. */
export function instantFieldValue(
  instant: string | Date,
  timeZone: string,
): string {
  const at = new Date(instant);
  if (Number.isNaN(at.getTime())) return "";
  return formatInUserTz(at, timeZone, "datetime").replace(" ", "T");
}

/** The field's text for now: the default of a new entry, the cap of an edit. */
export function nowFieldValue(timeZone: string): string {
  return instantFieldValue(new Date(), timeZone);
}

/** Every instant that reads `text` on the wall clock of `timeZone`, in order. */
function instantsReading(text: string, timeZone: string): Date[] {
  const match = FIELD_TEXT.exec(text);
  if (!match) return [];
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  const wall = { year, month, day, hour, minute };
  const asIfUtc = Date.UTC(year, month - 1, day, hour, minute);
  // A date that does not exist (31 February) rolls over; it is no time.
  if (new Date(asIfUtc).toISOString().slice(0, 16) !== text) return [];
  const settled = zonedWallClockToUtc(wall, timeZone);
  // The offsets in force on either side of a change close to this time.
  const offsets = [-3, 3].map((hours) =>
    tzOffsetMinutes(new Date(settled.getTime() + hours * HOUR_MS), timeZone),
  );
  const reading = [...new Set(offsets)]
    .map((offset) => new Date(asIfUtc - offset * 60_000))
    .filter((at) => instantFieldValue(at, timeZone) === text)
    .sort((a, b) => a.getTime() - b.getTime());
  return reading.length > 0 ? reading : [settled];
}

/**
 * The ISO instant the field's text stands for on the wall clock of
 * `timeZone`, or null when it does not read. An edit passes the instant the
 * field opened with.
 */
export function instantFromField(
  text: string,
  timeZone: string,
  stored?: string | null,
  now: Date = new Date(),
): string | null {
  const from = stored ? new Date(stored).getTime() : Number.NaN;
  if (
    stored &&
    !Number.isNaN(from) &&
    text === instantFieldValue(stored, timeZone)
  ) {
    return new Date(stored).toISOString();
  }
  const [first, second] = instantsReading(text, timeZone);
  if (!first) return null;
  if (!second) return first.toISOString();
  if (!Number.isNaN(from)) {
    const nearer =
      Math.abs(second.getTime() - from) < Math.abs(first.getTime() - from);
    return (nearer ? second : first).toISOString();
  }
  const sinceSecond = now.getTime() - second.getTime();
  const secondPassRuns =
    sinceSecond >= 0 && sinceSecond < second.getTime() - first.getTime();
  return (secondPassRuns ? second : first).toISOString();
}

/** Today's calendar date (`YYYY-MM-DD`) in `timeZone`, for date fields. */
export function todayFieldValue(timeZone: string): string {
  return userDayKey(new Date(), timeZone);
}

/**
 * Whether the device's clock reads another time than `timeZone` at any of
 * `instants`: a field then names its zone. Two names for the same clock
 * (Berlin and Amsterdam) do not differ.
 */
export function clocksDiffer(
  deviceZone: string,
  timeZone: string,
  instants: readonly Date[],
): boolean {
  return instants.some(
    (at) => tzOffsetMinutes(at, deviceZone) !== tzOffsetMinutes(at, timeZone),
  );
}

/**
 * A zone in a few characters: the place it is named after ("New York"), or
 * its offset ("UTC-04:00") for a zone without one. `Etc/GMT+4` lies west of
 * Greenwich, so its own name would read as the wrong sign.
 */
export function zoneLabel(timeZone: string, at: Date): string {
  if (timeZone.includes("/") && !timeZone.startsWith("Etc/")) {
    return timeZone.slice(timeZone.lastIndexOf("/") + 1).replaceAll("_", " ");
  }
  const offset = tzOffsetMinutes(at, timeZone);
  if (offset === 0) return "UTC";
  const pad = (n: number) => String(n).padStart(2, "0");
  const abs = Math.abs(offset);
  return `UTC${offset < 0 ? "-" : "+"}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}
