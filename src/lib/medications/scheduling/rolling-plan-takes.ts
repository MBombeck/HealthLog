import type {
  CanonicalSchedule,
  RecurrenceContext,
} from "@/lib/medications/scheduling/recurrence";

/**
 * The plans counted from the last dose, by schedule id, where one stands
 * beside another plan (`rolling-plans.ts`): the takes of each, the
 * position its next dose is counted from, and the doses skipped. The latest take of the medication
 * places none of them.
 */
export type RollingPlans = ReadonlyMap<
  string,
  { takes: readonly Date[]; anchor: Date | null; skipped?: readonly Date[] }
>;

/** The take the next dose of a plan is counted from. */
export function lastTakeOfPlan(
  schedule: Pick<CanonicalSchedule, "id">,
  ctx: Pick<RecurrenceContext, "lastIntakeAt" | "rollingPlans">,
): Date | null {
  return ctx.rollingPlans
    ? (ctx.rollingPlans.get(schedule.id)?.anchor ?? null)
    : ctx.lastIntakeAt;
}
