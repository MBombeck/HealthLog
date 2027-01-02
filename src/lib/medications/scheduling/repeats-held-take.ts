/**
 * Whether a take that names a dose with a take on record is that one once more.
 *
 * It is until the early window of the next dose opens, and no longer ago than
 * that either. Further off the name is a screen that was never refreshed, and
 * the take is another dose: the next one, or one before it that a phone without
 * a connection sends late. Asked by every way a take names a dose: its planned
 * time, a pin, and the id of its entry.
 */
import type { MedicationIntakeEvent } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { sameTapAs } from "@/lib/medications/scheduling/as-needed-take";
import { DOSE_WINDOW_DEFAULTS } from "@/lib/medications/scheduling/dose-window-defaults";
import { clockAt } from "@/lib/medications/scheduling/planned-doses";
import { REPEAT_WINDOW_MS } from "@/lib/medications/scheduling/take-among-plans";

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

/** The plans of each change a phone may have missed at `takenAt`, as they were. */
async function replacedPlans(input: {
  userId: string;
  medicationId: string;
  takenAt: Date;
}): Promise<ArchivedPlan[][]> {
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
  return replaced.map(({ payload }) =>
    Array.isArray(payload) ? (payload as unknown as ArchivedPlan[]) : [],
  );
}

/**
 * The shortest rhythm among the plans a phone may still show at `takenAt`. One
 * on yesterday's daily plan names a dose a day, whatever the plan counts now.
 */
async function shortestRhythmShown(
  input: { userId: string; medicationId: string; takenAt: Date },
  clock: string,
  intervalMs: number,
): Promise<number> {
  const days = (await replacedPlans(input))
    .flat()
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

interface ArchivedPlan {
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

type RecordedTake = Pick<
  MedicationIntakeEvent,
  "takenAt" | "scheduledFor" | "attributionSource"
>;

/**
 * Whether a take stands on no slot. A dose ticked at its very planned time
 * looks alike, but an extra one is marked as a pin or moved off that instant
 * (`ad-hoc-intake.ts`).
 */
const isOnNoSlot = (row: RecordedTake) =>
  +row.scheduledFor === +(row.takenAt ?? NaN) &&
  (row.attributionSource === "USER_PIN" || +row.scheduledFor % 60_000 !== 0);

/**
 * Whether a recorded take is the dose of another plan than the one a take
 * names. The injection of 09:05 is not the 09:00 tablet once more, however
 * near. One from before a change is looked up among the plans of that time.
 */
export async function isOfAnotherPlan(
  take: {
    medicationId: string;
    userId: string;
    userTz: string;
    named: Date;
    takenAt: Date;
  },
  recorded: RecordedTake,
): Promise<boolean> {
  const { medicationId, userId, userTz } = take;
  if (isOnNoSlot(recorded)) return false;
  const today: ArchivedPlan[] = await prisma.medicationSchedule.findMany({
    where: { medicationId, medication: { userId } },
    select: { timesOfDay: true },
  });
  const clock = clockAt(take.named, userTz);
  const has = (time: string) => (plan: ArchivedPlan) =>
    plan.timesOfDay?.includes(time) === true;
  // One set at a time: a plan moved to another time is no second plan.
  const sets = [today, ...(await replacedPlans(take))].filter((plans) =>
    plans.some(has(clock)),
  );
  const slotClock = (row: RecordedTake) => clockAt(row.scheduledFor, userTz);
  const held = slotClock(recorded);
  const isOther = sets.some(
    (plans) =>
      plans.some(has(held)) &&
      !plans.some((plan) => has(clock)(plan) && has(held)(plan)),
  );
  if (!isOther) return false;
  const { takenAt } = take;
  const near = await prisma.medicationIntakeEvent.findMany({
    where: {
      userId,
      medicationId,
      deletedAt: null,
      takenAt: {
        gte: new Date(+takenAt - REPEAT_WINDOW_MS),
        lte: new Date(+takenAt + REPEAT_WINDOW_MS),
      },
    },
    select: { takenAt: true, scheduledFor: true, attributionSource: true },
  });
  const tap = sameTapAs(takenAt);
  // Its own dose is on record near by, only further off than the other plan's,
  // maybe under the time it has now; or it was sent before, and is stored
  // beside that dose already.
  return !near.some((row) =>
    isOnNoSlot(row)
      ? row.takenAt! > tap.gt && row.takenAt! < tap.lt
      : slotClock(row) === clock ||
        !sets.some((plans) => plans.some(has(slotClock(row)))),
  );
}
