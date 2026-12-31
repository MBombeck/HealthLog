/**
 * The dose a take names when it is open for its own plan, though a take of
 * another plan has moved it.
 *
 * Every reader counts a plan "every N days from the last dose" from the last
 * take of the medication, whatever plan it was for. With two such plans, 08:00
 * and 09:00, the first tablet moved the second one's dose days ahead: tapped an
 * hour later under its name, it was no dose any more and was answered with the
 * first tablet. Here the plan is counted from its own last dose, for a named
 * take only. How the plans are counted everywhere else stays as it is.
 *
 * A row does not say its plan. It is another plan's when it stands on a slot of
 * one and not on this plan's time; an extra dose is no plan's. Any other row may
 * be this plan's dose, so the search ends there and the clock decides.
 */
import { prisma } from "@/lib/db";
import { ANCHOR_EPSILON_MS } from "@/lib/medications/scheduling/dose-history";
import {
  holdsAnswer,
  holdsTake,
} from "@/lib/medications/scheduling/holds-take";
import { isOnAnotherPlan } from "@/lib/medications/scheduling/plan-of-take";
import {
  occurrencesBetween,
  type CanonicalSchedule,
  type RecurrenceContext,
} from "@/lib/medications/scheduling/recurrence";
import { loadAttributeMedication } from "@/lib/medications/scheduling/slot-upsert";
import {
  hasSeveralPlans,
  REPEAT_WINDOW_MS,
} from "@/lib/medications/scheduling/take-among-plans";
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
} from "@/lib/medications/scheduling/worker-helpers";

const isRolling = (plan: CanonicalSchedule) =>
  plan.rollingIntervalDays !== null;

/** The plan's slot at the instant, which a client may echo seconds off. */
function slotAt(
  plan: CanonicalSchedule,
  at: Date,
  ctx: RecurrenceContext,
): Date | null {
  const t = at.getTime();
  const [slot] = occurrencesBetween(
    plan,
    new Date(t - ANCHOR_EPSILON_MS),
    new Date(t + ANCHOR_EPSILON_MS),
    ctx,
  );
  return slot?.at ?? null;
}

export async function openDoseOfOwnPlan(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  takenAt: Date;
  named: Date;
}): Promise<Date | null> {
  const { userId, medicationId, userTz, takenAt, named } = input;
  if (!(await hasSeveralPlans(input))) return null;
  const loaded = await loadAttributeMedication({
    userId,
    medicationId,
    client: prisma,
  });
  if (!loaded) return null;
  const { medication } = loaded;
  const plans = medication.schedules
    .map(buildCanonicalSchedule)
    .filter((plan) => plan.scheduleType !== "PRN");
  if (!plans.some(isRolling)) return null;

  const countedFrom = (lastIntakeAt: Date | null) =>
    buildRecurrenceContext({ medication, userTz, lastIntakeAt });
  const isOnCalendar = (slot: Date) =>
    plans.some(
      (plan) =>
        !isRolling(plan) && slotAt(plan, slot, countedFrom(null)) !== null,
    );

  const rows = await prisma.medicationIntakeEvent.findMany({
    where: { userId, medicationId, deletedAt: null },
  });
  // Up to the repeat window past the take: when an offline phone sends it
  // late, the same dose may be on record already, by the clock.
  const until = takenAt.getTime() + REPEAT_WINDOW_MS;
  const answers = rows
    .filter(holdsAnswer)
    .map((row) => ({ row, at: row.takenAt ?? row.scheduledFor }))
    .filter(
      ({ row, at }) =>
        at.getTime() <= until && row.scheduledFor.getTime() !== named.getTime(),
    )
    .sort((a, b) => b.at.getTime() - a.at.getTime());

  const rolling = plans.filter(isRolling);
  for (const plan of rolling) {
    let isOwn = false;
    for (const { row, at } of answers) {
      isOwn = !isOnAnotherPlan({ plan, rolling, row, userTz, isOnCalendar });
      // A take of another plan moved the dose for every reader, so the name
      // can come from there; a skip moves its own plan only.
      const open =
        at <= takenAt && (isOwn || holdsTake(row))
          ? slotAt(plan, named, countedFrom(at))
          : null;
      if (open) return open;
      if (isOwn) break;
    }
    const first = isOwn ? null : slotAt(plan, named, countedFrom(null));
    if (first) return first;
  }
  return null;
}
