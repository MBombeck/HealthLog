/**
 * How far back a history import walks a data family that does not find the
 * start of history itself.
 *
 * The Garmin and Oura imports learn where an account's history starts from
 * two probe families (daily summaries and activities, activity and sleep):
 * the oldest day either returned becomes `historyStart`, and every other
 * family stops a week before it, so three years of history cost three years
 * of requests. `historyStart` settles only when both probes are finished.
 *
 * The other families used to wait for that, which let one probe that kept
 * failing hold every other family's history back: sleep, HRV and weigh-ins
 * never started while the daily summaries were stuck. Now a family walks as
 * far as the probes have seen so far (`oldestSeen`, less the margin), pauses
 * there without counting as done, and goes on once the probes reach further
 * or settle. Only a settled `historyStart` gives a final floor.
 */
import { shiftDateKey } from "@/lib/tz/format";

export interface BackfillFloor {
  /** The oldest day (YYYY-MM-DD) to walk to for now. */
  day: string;
  /** True once the history start is settled: reaching it ends the family. */
  final: boolean;
}

export function learnedHistoryFloor(
  progress: {
    anchor: string;
    oldestSeen?: string;
    historyStart?: string | null;
  },
  historyFloor: string,
  marginDays: number,
): BackfillFloor | undefined {
  const withMargin = (day: string): string => {
    const shifted = shiftDateKey(day, -marginDays);
    return shifted < historyFloor ? historyFloor : shifted;
  };
  // The probes found nothing at all: there is no history to read.
  if (progress.historyStart === null) {
    return { day: progress.anchor, final: true };
  }
  if (progress.historyStart !== undefined) {
    return { day: withMargin(progress.historyStart), final: true };
  }
  if (progress.oldestSeen !== undefined) {
    return { day: withMargin(progress.oldestSeen), final: false };
  }
  return undefined;
}
