/**
 * Whether a take that names a dose with a take on record is that one once more.
 *
 * It is until the early window of the next dose opens, and no longer ago than
 * that either. Further off the name is a screen that was never refreshed, and
 * the take is another dose: the next one, or one before it that a phone without
 * a connection sends late. Asked by every way a take names a dose: its planned
 * time, a pin, and the id of its entry.
 */
import { prisma } from "@/lib/db";
import { DOSE_WINDOW_DEFAULTS } from "@/lib/medications/scheduling/dose-window-defaults";
import { clockAt } from "@/lib/medications/scheduling/planned-doses";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The shortest rhythm of the medication's plans counted from the last take. */
export async function rollingIntervalMs(
  userId: string,
  medicationId: string,
): Promise<number | null> {
  const plan = await prisma.medicationSchedule.findFirst({
    where: {
      medicationId,
      medication: { userId },
      rollingIntervalDays: { gt: 0 },
    },
    orderBy: [{ rollingIntervalDays: "asc" }, { id: "asc" }],
    select: { rollingIntervalDays: true },
  });
  return plan?.rollingIntervalDays ? plan.rollingIntervalDays * DAY_MS : null;
}

/** Nearer than the early window of the next dose, on either side. */
function isWithinRhythm(
  heldAt: Date,
  takenAt: Date,
  intervalMs: number,
): boolean {
  const early = Math.min(
    DOSE_WINDOW_DEFAULTS.weeklyOnTimeDays * DAY_MS,
    intervalMs / 2,
  );
  return Math.abs(+takenAt - +heldAt) < intervalMs - early;
}

/** How long before a take a change of plan may lie for its phone to miss it. */
const OLD_PLAN_DAYS = 14;

/**
 * The shortest rhythm among the plans a phone may still show at `takenAt`. One
 * on yesterday's daily plan names a dose a day, whatever the plan counts now.
 */
async function shortestRhythmShown(
  input: { userId: string; medicationId: string; takenAt: Date },
  clock: string,
  intervalMs: number,
): Promise<number> {
  const { userId, medicationId, takenAt } = input;
  const replaced = await prisma.medicationScheduleRevision.findMany({
    where: {
      medicationId,
      medication: { userId },
      supersededByRevisionId: null,
      validUntil: { gt: new Date(+takenAt - OLD_PLAN_DAYS * DAY_MS) },
    },
    select: { payload: true },
  });
  const days = replaced
    .flatMap(({ payload }) => (Array.isArray(payload) ? payload : []))
    .map((plan) => plan as unknown as ArchivedRhythm)
    .flatMap(({ rollingIntervalDays, timesOfDay }) =>
      // One on fixed days can be due every day at its time.
      rollingIntervalDays
        ? [rollingIntervalDays]
        : timesOfDay?.includes(clock)
          ? [1]
          : [],
    );
  return Math.min(intervalMs, ...days.map((count) => count * DAY_MS));
}

interface ArchivedRhythm {
  rollingIntervalDays?: number | null;
  timesOfDay?: string[] | null;
}

export async function repeatsHeldTake(
  take: {
    userId: string;
    medicationId: string;
    userTz: string;
    takenAt: Date;
  },
  held: { named: Date; heldAt: Date; intervalMs: number },
): Promise<boolean> {
  const { takenAt } = take;
  const { named, heldAt, intervalMs } = held;
  // The planned time says nothing about when the tablet was taken: older apps
  // send it for a late tap on an overdue dose too.
  if (+takenAt === +named) return true;
  if (!isWithinRhythm(heldAt, takenAt, intervalMs)) return false;
  if (takenAt >= heldAt) return true;
  const clock = clockAt(named, take.userTz);
  const shown = await shortestRhythmShown(take, clock, intervalMs);
  return isWithinRhythm(heldAt, takenAt, shown);
}

/**
 * Whether a recorded take is the dose of another plan than the one a take
 * names. The injection of 09:05 is not the 09:00 tablet once more, however
 * near. A name no plan has any more, from before a change, says nothing.
 */
export async function isOfAnotherPlan(
  take: { medicationId: string; userId: string; userTz: string; named: Date },
  recorded: { takenAt: Date | null; scheduledFor: Date },
): Promise<boolean> {
  const { medicationId, userId, userTz } = take;
  // On no slot: it is no plan's.
  if (+recorded.scheduledFor === +(recorded.takenAt ?? NaN)) return false;
  const plans = await prisma.medicationSchedule.findMany({
    where: { medicationId, medication: { userId } },
    select: { timesOfDay: true },
  });
  const [named, held] = [take.named, recorded.scheduledFor].map((at) => {
    const clock = clockAt(at, userTz);
    return plans.filter(({ timesOfDay }) => timesOfDay.includes(clock));
  });
  return (
    named!.length > 0 &&
    held!.length > 0 &&
    !held!.some((plan) => named!.includes(plan))
  );
}
