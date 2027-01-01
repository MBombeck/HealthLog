/**
 * The dose a reminder's button answers, carried by the button itself:
 * `taken:{medicationId}:{yyyyMMddHHmm}`, and the same last part on skip and
 * later. A button stays in the chat as long as the message does, longer than
 * any stored reference to it, and it means the dose it was sent for however
 * old it is.
 *
 * The clock time and not the instant: after a change of time zone 08:00 is
 * still the 08:00 dose. Telegram allows 64 bytes, and this takes 13 of them.
 */
import { localHmAsUtc } from "@/lib/tz/local-day";
import { wallClockInTz } from "@/lib/tz/wall-clock";

/** A dose by the day and time it was planned for, on the person's clock. */
export interface NamedDose {
  /** YYYY-MM-DD */
  date: string;
  /** HH:mm */
  timeOfDay: string;
}

const two = (n: number) => String(n).padStart(2, "0");

/** The slot as its message names it. */
export function namedDoseOf(slot: Date, timeZone: string): NamedDose {
  const at = wallClockInTz(slot, timeZone);
  return {
    date: `${at.year}-${two(at.month)}-${two(at.day)}`,
    timeOfDay: `${two(at.hour)}:${two(at.minute)}`,
  };
}

/** What a button appends to its callback data; nothing without a dose. */
export function doseSuffix(dose: NamedDose | null | undefined): string {
  return dose ? `:${`${dose.date}${dose.timeOfDay}`.replace(/\D/g, "")}` : "";
}

/** The dose a callback names; null on a button from before it carried one. */
export function doseOfCallback(data: string): NamedDose | null {
  const m = /:(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(data);
  return m
    ? { date: `${m[1]}-${m[2]}-${m[3]}`, timeOfDay: `${m[4]}:${m[5]}` }
    : null;
}

/**
 * The instant of a named dose in `tz`. Probes a reference instant a day either
 * side of UTC noon so the result is correct in every zone offset, then derives
 * the DST-correct instant via `localHmAsUtc`.
 */
export function instantOfNamedDose(
  { date, timeOfDay }: NamedDose,
  tz: string,
): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(timeOfDay)) {
    return null;
  }
  const [hour, minute] = timeOfDay.split(":").map(Number);
  const base = new Date(`${date}T12:00:00.000Z`);
  if (Number.isNaN(base.getTime())) return null;
  for (const shiftDays of [0, -1, 1]) {
    const ref = new Date(base.getTime() + shiftDays * 24 * 60 * 60 * 1000);
    if (namedDoseOf(ref, tz).date === date) {
      return localHmAsUtc(ref, tz, hour, minute);
    }
  }
  return null;
}
