/**
 * What the Android sync's wire takes for a time and a day, beyond their shape
 * (a stored text is `plainText`). An item that breaks one is `rejected` by
 * itself.
 *
 * The database cannot hold a day that is not on the calendar, or a year its
 * driver cannot write or read back. Taken, one such item failed the statement
 * it shared with its neighbours, and the phone sent the same batch again for
 * good.
 */
import { z } from "zod/v4";

import { isCalendarDateKey } from "@/lib/tz/date-only";
import { isoDateTime } from "@/lib/validations/datetime";
import { ENTRY_INSTANT_FAR_PAST } from "@/lib/validations/entry-instant";

/** A phone's clock may run ahead; ten years is not a clock. */
const MAX_AHEAD_MS = 10 * 366 * 86_400_000;

function isPlausible(ms: number): boolean {
  return (
    ms >= ENTRY_INSTANT_FAR_PAST.getTime() && ms <= Date.now() + MAX_AHEAD_MS
  );
}

const TIME_MESSAGE = "must lie between 1900 and ten years ahead";

/** An instant something was measured or took place at. */
export function hcInstant() {
  return isoDateTime().refine((v) => isPlausible(Date.parse(v)), {
    message: TIME_MESSAGE,
  });
}

function isPlausibleDay(key: string): boolean {
  return isCalendarDateKey(key) && isPlausible(Date.parse(`${key}T12:00:00Z`));
}

/** A local calendar day, `YYYY-MM-DD`. */
export function hcDay() {
  return z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(isPlausibleDay, { message: TIME_MESSAGE });
}

/** A local hour, `YYYY-MM-DDTHH`. */
export function hcHour() {
  return z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}$/)
    .refine((v) => isPlausibleDay(v.slice(0, 10)) && Number(v.slice(11)) < 24, {
      message: TIME_MESSAGE,
    });
}
