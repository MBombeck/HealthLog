import { DEFAULT_TIMEZONE } from "./format";
import { wallClockInTz } from "./wall-clock";

/**
 * Whether `now` lies in the person's local hour `hour`: the gate of every push
 * that is not urgent. The job ticks once an hour or more often and this picks
 * who it is time for, so one schedule serves every zone. A job that ticks once
 * an hour meets each person exactly once a day.
 */
export function isLocalHour(
  now: Date,
  timezone: string | null | undefined,
  hour: number,
): boolean {
  return wallClockInTz(now, timezone || DEFAULT_TIMEZONE).hour === hour;
}
