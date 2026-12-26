/**
 * Wall-clock-in-timezone helper shared by the medication scheduling
 * paths.
 *
 * Decomposes a `Date` instant into the year/month/day/hour/minute/
 * second/weekday tuple an observer in `tz` would read off a wall
 * clock at that moment. Honours DST because `Intl.DateTimeFormat`
 * does.
 *
 * When `tz` is omitted the helper falls back to the host's system-
 * local representation so the v1.4.25 callers that pre-date the
 * per-user timezone work keep their original shape.
 *
 * v1.4.40 W-GHOSTS consolidated two file-local copies
 * (a compliance-rollup copy returning `{year,month,day}` only +
 * `scheduling/cadence.ts` returning the full tuple) into this single
 * canonical export. The cross-tz ±3 h guard hinges on these helpers
 * staying in lock-step; keeping them as separate definitions made
 * silent drift a real failure mode.
 */
import { getDateTimeFormat } from "./intl-cache";
import { wallClockFromOffset, zoneOffsetMs } from "./zone-offset";

export interface WallClockParts {
  year: number;
  /** 1–12 (January = 1, December = 12). */
  month: number;
  /** 1–31. */
  day: number;
  /** 0–23 (24 normalised to 0 to match Date.getHours() semantics). */
  hour: number;
  minute: number;
  second: number;
  /** 0 = Sunday … 6 = Saturday. */
  weekday: number;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/**
 * Hoisted so the formatter memo's WeakMap signature lookup hits the same
 * object identity on every call — a warm `wallClockInTz` no longer pays
 * `Intl.DateTimeFormat` construction (the dominant cost of the band
 * expansion + rollup paths that call this in a tight loop). Frozen: the
 * memo serialises the signature ONCE per object identity, so a later
 * mutation would leave the cached signature stale.
 */
const WALL_CLOCK_OPTIONS: Omit<Intl.DateTimeFormatOptions, "timeZone"> =
  Object.freeze({
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    weekday: "short",
  });

/**
 * The wall-clock fields a `zonedWallClockToUtc` caller supplies. Months are
 * 1-based to match `WallClockParts`; second defaults to 0 when omitted.
 */
export interface WallClockInput {
  year: number;
  /** 1–12 (January = 1, December = 12). */
  month: number;
  /** 1–31. */
  day: number;
  /** 0–23. */
  hour: number;
  minute: number;
  second?: number;
}

/** UTC offset of `tz` at `ms`, in whole minutes, as milliseconds. */
function offsetMsAt(ms: number, tz: string): number {
  const at = wallClockInTz(new Date(ms), tz);
  const asIfUtc = Date.UTC(
    at.year,
    at.month - 1,
    at.day,
    at.hour,
    at.minute,
    at.second,
  );
  return Math.round((asIfUtc - ms) / 60_000) * 60_000;
}

/** Further than any zone's offset, so a probe lies clear of the instant. */
const PROBE_MS = 14 * 3_600_000;

/**
 * Inverse of `wallClockInTz`: given the wall-clock an observer in `tz` reads
 * (e.g. an offset-less `2020-01-26T03:02:30` Fitbit sleep timestamp), return
 * the UTC instant it denotes. When `tz` is omitted the parts are read as the
 * host's system-local clock so offset-less callers keep their legacy shape.
 *
 * This is the one rule for the two times a clock change makes special, and
 * the native client uses the same one:
 *
 *   - A time the autumn change repeats (02:30 in Europe/Berlin) is the FIRST
 *     of its two instants, in every zone.
 *   - A time the spring change skips moves past the gap: 02:30 becomes 03:30,
 *     and 00:00 becomes 01:00 where midnight itself is skipped.
 *
 * Both follow from reading the clock with the offset in force before the
 * change. Only a time just after a change needs the offset behind it, so
 * outside those days one offset and one check settle it.
 */
export function zonedWallClockToUtc(
  parts: WallClockInput,
  tz: string | undefined,
): Date {
  const { year, month, day, hour, minute, second = 0 } = parts;
  if (!tz) return new Date(year, month - 1, day, hour, minute, second, 0);
  const asIfUtc = Date.UTC(year, month - 1, day, hour, minute, second, 0);
  const before = asIfUtc - offsetMsAt(asIfUtc - PROBE_MS, tz);
  if (before + offsetMsAt(before, tz) === asIfUtc) return new Date(before);
  const after = asIfUtc - offsetMsAt(asIfUtc + PROBE_MS, tz);
  if (after + offsetMsAt(after, tz) === asIfUtc) return new Date(after);
  return new Date(Math.max(before, after));
}

/**
 * The second instant that reads the same wall clock as `at`, or null when
 * `at` is not the first pass of a repeated hour. For a reader that has to
 * reach the end of a repeated time, or to recognise what was stored while the
 * second pass was meant.
 */
export function secondPassOf(at: Date, tz: string): Date | null {
  const asIfUtc = at.getTime() + offsetMsAt(at.getTime(), tz);
  const second = asIfUtc - offsetMsAt(asIfUtc + PROBE_MS, tz);
  if (second <= at.getTime()) return null;
  return second + offsetMsAt(second, tz) === asIfUtc ? new Date(second) : null;
}

/**
 * The local calendar day as a day index, for day-distance arithmetic
 * between two wall clocks in the SAME zone.
 *
 * Built from the wall-clock fields through `Date.UTC`, so the difference
 * of two indices is a pure calendar-day count: no host offset and no
 * 23 h/25 h DST-length term can enter it. Subtracting two instants and
 * dividing by 86 400 000 does admit both, which is how a "tomorrow" label
 * could land on a transition day.
 */
export function localDayIndex(parts: WallClockParts): number {
  return Math.floor(
    Date.UTC(parts.year, parts.month - 1, parts.day) / 86_400_000,
  );
}

export function wallClockInTz(
  date: Date,
  tz: string | undefined,
): WallClockParts {
  if (!tz) {
    return {
      year: date.getFullYear(),
      month: date.getMonth() + 1,
      day: date.getDate(),
      hour: date.getHours(),
      minute: date.getMinutes(),
      second: date.getSeconds(),
      weekday: date.getDay(),
    };
  }
  const offsetMs = zoneOffsetMs(date, tz);
  if (offsetMs !== null) return wallClockFromOffset(date, offsetMs);
  const parts = getDateTimeFormat(
    "en-US",
    tz,
    WALL_CLOCK_OPTIONS,
  ).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? "0";
  let hour = Number(get("hour"));
  if (hour === 24) hour = 0;
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    hour,
    minute: Number(get("minute")),
    second: Number(get("second")),
    weekday: WEEKDAY_MAP[get("weekday")] ?? 0,
  };
}
