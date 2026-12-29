/**
 * The dose streak, in days, read from the ledger the rate is tallied from.
 *
 * A day with a missed dose breaks the run. A day whose doses are all still
 * ahead (today before its first dose) neither extends nor breaks it. A day
 * without an expected dose, a paused one included, carries a run on but
 * never starts one: a run begins on a day with an answered dose, so the
 * number always has a dose behind it. Once the plan holds no dose any more
 * (`nextDueAt` null: a course that ended, a single dose taken) the run stands
 * where the last dose left it; no day after it counts.
 *
 * The run is counted over every row given, not over the window a rate is
 * asked for, so the 7-day and the 30-day block name the same streak.
 */
import type { DoseHistoryRow } from "@/lib/medications/scheduling/dose-history";
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/resolver";

const DAY_MS = 24 * 60 * 60 * 1000;

function daySerial(at: Date, tz: string): number {
  return dayKeyAsUtcMidnight(userDayKey(at, tz)).getTime() / DAY_MS;
}

export function streaksFromLedger(
  rows: readonly DoseHistoryRow[],
  asOf: Date,
  tz: string,
  nextDueAt: Date | null,
): { current: number; longest: number } {
  const states = new Map<number, "good" | "missed" | "open">();
  for (const row of rows) {
    if (row.kind !== "slot") continue;
    const day = daySerial(row.at, tz);
    const known = states.get(day);
    if (row.status === "missed") states.set(day, "missed");
    else if (row.status === "upcoming") {
      if (known === undefined) states.set(day, "open");
    } else if (known !== "missed") states.set(day, "good");
  }

  let run = 0;
  let longest = 0;
  const today = daySerial(asOf, tz);
  const last =
    nextDueAt === null ? Math.min(today, Math.max(...states.keys())) : today;
  for (
    let day = Math.min(last, ...states.keys());
    states.size > 0 && day <= last;
    day++
  ) {
    const state = states.get(day);
    if (state === "missed") run = 0;
    else if (state === "good" || (state === undefined && run > 0)) run++;
    longest = Math.max(longest, run);
  }
  return { current: run, longest };
}
