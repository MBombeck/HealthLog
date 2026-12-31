/**
 * Whether a recorded dose is another plan's than the one asked about, on a
 * medication with a plan counted from the last dose. The rows do not say it.
 *
 * It is another plan's when it stands on a calendar slot, or on the time of
 * another plan counted from the last dose and not on this one's. An extra dose
 * is no plan's. Any other row may be this plan's dose and counts as it.
 *
 * Pure: no database access.
 */
import { wallClockInTz } from "@/lib/tz/wall-clock";

interface PlanTime {
  timesOfDay: readonly string[];
  windowStart: string;
}

interface RecordedDose {
  scheduledFor: Date;
  takenAt: Date | null;
  attributionSource: "AUTO" | "USER_PIN";
}

export function isOnTimeOf(plan: PlanTime, at: Date, tz: string): boolean {
  const { hour, minute } = wallClockInTz(at, tz);
  const [planHour, planMinute] = (plan.timesOfDay[0] ?? plan.windowStart)
    .split(":")
    .map(Number);
  return (
    at.getTime() % 60_000 === 0 && hour === planHour && minute === planMinute
  );
}

export function isOnAnotherPlan<Plan extends PlanTime>(input: {
  plan: Plan;
  /** Every plan of the medication counted from the last dose. */
  rolling: readonly Plan[];
  row: RecordedDose;
  userTz: string;
  isOnCalendar: (slot: Date) => boolean;
}): boolean {
  const { plan, rolling, row, userTz, isOnCalendar } = input;
  const slot = row.scheduledFor;
  if (isOnTimeOf(plan, slot, userTz)) return false;
  const isExtra =
    row.attributionSource === "USER_PIN" &&
    slot.getTime() === row.takenAt?.getTime();
  return (
    isExtra ||
    rolling.some((other) => isOnTimeOf(other, slot, userTz)) ||
    isOnCalendar(slot)
  );
}
