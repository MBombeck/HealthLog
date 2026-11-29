/**
 * The one input rule for a date-only field: a value that names a calendar
 * day and no time of day (an allergy's onset, a dose in a vaccination card, a
 * date of birth, a lab report that states only its date).
 *
 * A client sends the day as `YYYY-MM-DD`. The ISO instant such a field took
 * before stays accepted, because that is what the shipped clients send: an
 * instant at a date-only anchor (UTC midnight or noon) names its UTC date, any
 * other instant the day it falls on in the person's zone
 * ({@link dateOnlyInstantKey}). Either way the value is stored at 12:00 UTC of
 * that day (`src/lib/tz/date-only.ts`).
 *
 * "Not in the future" is a question about days, asked in the person's profile
 * zone: today there is allowed, tomorrow is not. Comparing instants refused
 * "today" east of UTC before noon UTC, because noon UTC of that day had not
 * happened yet; a client that then fell back to "now" stored the previous
 * day. Fields that hold an instant (a reading, a dose taken) keep
 * `validateEntryInstant`; `src/__tests__/date-only-input-guard.test.ts` keeps
 * the two apart.
 *
 * The zone is an argument, not a default, so a schema with a date-only field
 * is built per request from the record owner's zone.
 */
import { z } from "zod/v4";

import {
  dateOnlyAtNoonUtc,
  dateOnlyInstantKey,
  isDateOnlyKey,
  isNoonUtcAnchor,
} from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/format";
import { isoDateTime } from "@/lib/validations/datetime";

/**
 * The zone the OpenAPI document builds a per-request schema with. The zone
 * moves only the future check, which the document does not show.
 */
export const DATE_ONLY_DOC_TIME_ZONE = "UTC";

/** No date-only value in a health record predates this day. */
export const DATE_ONLY_FLOOR_KEY = "1900-01-01";

export const DATE_ONLY_FUTURE_MESSAGE =
  "must not be after today in the profile's time zone";
export const DATE_ONLY_FLOOR_MESSAGE = "must not predate 1900";
export const DATE_ONLY_FORMAT_MESSAGE =
  "must be a YYYY-MM-DD date or an ISO 8601 instant";

export interface DateOnlyInputOptions {
  /**
   * `"refuse"` (the default) refuses a day after today in the zone. `"allow"`
   * is for a day that may lie ahead, such as a planned start.
   */
  future?: "refuse" | "allow";
  /** Accept a numeric UTC offset on the instant form. Default `true`. */
  offset?: boolean;
}

/** True when `key` is not after today in `timeZone`. */
export function isDayNotAfterToday(
  key: string,
  timeZone: string,
  now: Date = new Date(),
): boolean {
  return key <= userDayKey(now, timeZone);
}

/** The calendar day a date-only input names, in the owner's zone. */
export function dateOnlyInputKey(raw: string, timeZone: string): string {
  return isDateOnlyKey(raw) ? raw : dateOnlyInstantKey(new Date(raw), timeZone);
}

/**
 * A strict, real calendar day `YYYY-MM-DD`, kept as the string. For a
 * date-only field whose contract has only ever been the day itself (a
 * medication course, a document's date, a day-log key).
 */
export function dateOnlyDayKey(message = "must be a YYYY-MM-DD date") {
  return z.iso.date({ error: message });
}

/**
 * The wire shape of a date-only input, unresolved: `YYYY-MM-DD` or an ISO
 * instant. For a body whose zone is only known after parsing (a profile
 * update can set the zone in the same request); the caller then resolves the
 * value with {@link dateOnlyInput} in that zone.
 */
export function dateOnlyInputShape(options: { offset?: boolean } = {}) {
  return z.union(
    [z.iso.date(), isoDateTime({ offset: options.offset ?? true })],
    { error: DATE_ONLY_FORMAT_MESSAGE },
  );
}

function checkDay(
  key: string,
  timeZone: string,
  refuseFuture: boolean,
  ctx: z.RefinementCtx,
): Date | typeof z.NEVER {
  if (key < DATE_ONLY_FLOOR_KEY) {
    ctx.addIssue({ code: "custom", message: DATE_ONLY_FLOOR_MESSAGE });
    return z.NEVER;
  }
  if (refuseFuture && !isDayNotAfterToday(key, timeZone)) {
    ctx.addIssue({ code: "custom", message: DATE_ONLY_FUTURE_MESSAGE });
    return z.NEVER;
  }
  return dateOnlyAtNoonUtc(key);
}

/**
 * A date-only field: `YYYY-MM-DD` or the instant it took before, parsed to
 * the `Date` it is stored as (12:00 UTC of the day). The future check reads
 * the clock at parse time, not at schema-build time.
 */
export function dateOnlyInput(
  timeZone: string,
  options: DateOnlyInputOptions = {},
) {
  const refuseFuture = (options.future ?? "refuse") === "refuse";
  return dateOnlyInputShape(options).transform((raw, ctx) =>
    checkDay(dateOnlyInputKey(raw, timeZone), timeZone, refuseFuture, ctx),
  );
}

/**
 * A field that holds either a date-only value or an instant (a lab reading,
 * typed with its time of day or taken from a report that states only the
 * date). A `YYYY-MM-DD` and an instant at the noon-UTC anchor are the
 * date-only arm and get the day rule; every other instant goes through
 * `instant`, the field's own instant schema, unchanged.
 */
export function dateOnlyOrInstant(
  timeZone: string,
  instant: z.ZodType<Date, string>,
  options: { offset?: boolean } = {},
) {
  return dateOnlyInputShape(options).transform((raw, ctx) => {
    if (isDateOnlyKey(raw) || isNoonUtcAnchor(new Date(raw))) {
      return checkDay(dateOnlyInputKey(raw, timeZone), timeZone, true, ctx);
    }
    const parsed = instant.safeParse(raw);
    if (parsed.success) return parsed.data;
    for (const issue of parsed.error.issues) {
      ctx.addIssue({ code: "custom", message: issue.message });
    }
    return z.NEVER;
  });
}
