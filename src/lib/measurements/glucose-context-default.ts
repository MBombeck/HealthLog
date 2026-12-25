/**
 * The meal context a new glucose reading starts on. The form used to start
 * on "fasting" at any hour, so an evening reading whose context nobody
 * touched was filed as fasting and skewed the fasting average.
 *
 * The person's own habit wins: the most recent reading with a context taken
 * within 90 minutes of the same clock time on another day. Without one, the
 * hour decides: before 10:00 fasting, from then on after a meal.
 */
import { instantFieldValue } from "@/lib/tz/instant-field";

export type GlucoseEntryContext =
  "FASTING" | "POSTPRANDIAL" | "RANDOM" | "BEDTIME";

const CONTEXTS: ReadonlySet<string> = new Set([
  "FASTING",
  "POSTPRANDIAL",
  "RANDOM",
  "BEDTIME",
]);

/** Readings with a context, newest first. */
interface PastReading {
  measuredAt: string;
  glucoseContext?: string | null;
}

const SIMILAR_MINUTES = 90;
const FASTING_UNTIL_HOUR = 10;

/** The minute of the day a field text (`yyyy-MM-ddTHH:mm`) names. */
function minuteOfDay(text: string): number {
  return Number(text.slice(11, 13)) * 60 + Number(text.slice(14, 16));
}

/** Minutes between two clock times, the short way round midnight. */
function clockDistance(a: number, b: number): number {
  const diff = Math.abs(a - b);
  return Math.min(diff, 24 * 60 - diff);
}

/** `at` is the entry field's text, on the profile's wall clock (`timeZone`). */
export function defaultGlucoseContext(
  at: string,
  timeZone: string,
  history: ReadonlyArray<PastReading> = [],
): GlucoseEntryContext {
  const minute = minuteOfDay(at);
  for (const reading of history) {
    const context = reading.glucoseContext;
    if (!context || !CONTEXTS.has(context)) continue;
    const when = instantFieldValue(reading.measuredAt, timeZone);
    if (!when) continue;
    if (clockDistance(minuteOfDay(when), minute) <= SIMILAR_MINUTES) {
      return context as GlucoseEntryContext;
    }
  }
  return minute < FASTING_UNTIL_HOUR * 60 ? "FASTING" : "POSTPRANDIAL";
}
