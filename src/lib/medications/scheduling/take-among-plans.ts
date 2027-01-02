/**
 * What a take that names no dose is, on a medication with several plans: a
 * recorded one again, a dose, or an extra one. The one place that decides it,
 * for the page, the batch, the ingest hook and Telegram.
 *
 * With one plan the band answers it: the take falls to its dose, and a dose
 * holds one take. With several it does not. A plan counted from the last dose
 * has a slot at every take, a day wide, and yesterday's tablet took today's;
 * two daily plans share a morning, and the second tablet was read as the
 * first one again. Both answered "already taken" and stored nothing.
 *
 *   1. A dose whose time has passed is open: the take is that dose, unless a
 *      recorded one is less than a minute away. The tablet of 13:00 taken with
 *      the injection was answered as the injection again. A device that
 *      reports on its own repeats one within five minutes all the same.
 *   2. One is open within {@link REPEAT_WINDOW_MS} ahead: the take repeats a
 *      recorded one only within {@link UNSCHEDULED_SAME_DOSE_MS}. Otherwise it
 *      is that dose, or an extra one when the dose nearest to it is answered
 *      already, and the open dose keeps asking. Within an hour of a dose
 *      counted from the last one it is that dose all the same; further ahead
 *      of one it is an extra dose.
 *   3. No such dose: it repeats a recorded one within
 *      {@link REPEAT_WINDOW_MS}. Beyond that it is recorded, on the open dose
 *      whose window holds it or as an extra one.
 *
 * An extra dose answered no planned one, so only a take less than a minute
 * from it repeats it, in all three.
 *
 * Where one of the plans is counted from the last dose, a dose of another day
 * can still be owed, and the list asks for it. There an open dose is taken in
 * this order: the nearest within two hours past, or an hour ahead (two for one
 * on fixed days); a fixed one whose time has passed and whose window holds the
 * take; the only one overdue, from whatever day. Two of them, or none, and the
 * take is an extra dose: nothing says which is meant. Beside an as-needed plan
 * the last of these is left out. A dose open since an earlier date is due again
 * on each later date of its plan (`counted-dates.ts`).
 *
 * Beside a plan taken when needed no take is a repeat: a second tablet minutes
 * later is a second dose, and only a request with the same key counts once
 * (`isTakenAsNeeded`). A take with no planned dose near it is an extra one.
 *
 * A take that names a dose repeats only a take of that dose (`named-slot.ts`),
 * and records of Apple Health have rules of their own (`extra-dose.ts`).
 */
import type {
  IntakeTakenVia,
  MedicationIntakeEvent,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  ON_TIME_MINUTES,
  pastOrComing,
} from "@/lib/medications/dose-state/take-rule";
import { forgetSharedMinutes } from "@/lib/medications/scheduling/plan-line";
import { dateNearest } from "@/lib/medications/scheduling/counted-dates";
import { attributeIntakeToSlot } from "@/lib/medications/scheduling/attribution";
import { buildMedicationDayBands } from "@/lib/medications/scheduling/attribute-intake";
import { UNSCHEDULED_SAME_DOSE_MS } from "@/lib/medications/scheduling/extra-dose";
import { holdsTake } from "@/lib/medications/scheduling/holds-take";
import { pinSource } from "@/lib/medications/scheduling/pin-conflict";
import { withoutCountedPlans } from "@/lib/medications/scheduling/fixed-plans";
import { openDoseOfEachPlan } from "@/lib/medications/scheduling/rolling-anchor";
import { isLongAgo } from "@/lib/medications/scheduling/skipped-dose";
import { loadAttributeMedication } from "@/lib/medications/scheduling/slot-upsert";
import { userDayKey } from "@/lib/tz/format";

/** How close to a recorded take a second one is the same dose: two hours. */
export const REPEAT_WINDOW_MS = 2 * 60 * 60 * 1000;

/**
 * Whether a take was clearly made before the one on record. An old picture is
 * tapped after the dose was taken; an earlier take, sent late by a phone that
 * was offline, is a tablet of its own.
 */
export function isEarlierTake(takenAt: Date, recorded: Date): boolean {
  return +takenAt < +recorded - REPEAT_WINDOW_MS;
}

/** Two taps less than a minute apart are one. */
const DOUBLE_TAP_MS = 59_999;

interface NewTake {
  userId: string;
  medicationId: string;
  userTz: string;
  takenAt: Date;
  /** A device that reports on its own says the same dose twice. */
  takenVia?: IntakeTakenVia;
}

export type TakeAmongPlans =
  | { kind: "repeat"; row: MedicationIntakeEvent }
  /** `isSlot` is false for a dose counted from the last one: not a slot yet. */
  | { kind: "dose"; at: Date; isSlot: boolean }
  | { kind: "extra" }
  /** No dose is near: the open slot whose window holds the take, if any. */
  | { kind: "window"; slot: Date | null };

/**
 * How the take is bound to the dose found here. A take the clock puts on
 * another slot is pinned. The window of a plan on fixed weekdays is a day wide:
 * read by the clock again, Sunday's late 08:00 tablet was Monday's 09:00 one.
 * The list asked for the dose just taken, and for Monday's no more.
 */
export function doseSource(
  dose: { at: Date; isSlot: boolean },
  take: { takenAt: Date; bandSlot: Date | null },
) {
  return dose.isSlot && dose.at.getTime() === take.bandSlot?.getTime()
    ? "AUTO"
    : pinSource(dose.at, take.takenAt);
}

interface DosesAround {
  answered: Date[];
  /** The takes that stand on a planned dose, by row id; the rest are extra. */
  planned: ReadonlySet<string>;
  /** `due` is the date of its plan nearest to the take (`counted-dates.ts`). */
  open: Array<{ at: Date; due: Date; isSlot: boolean }>;
  window: Date | null;
  /** Skipped: a take is such a dose only where no other is open. */
  isSkipped: (at: Date | null) => boolean;
  /** The slot whose window holds the take has a take of its own. */
  isWindowHeld: boolean;
  /**
   * Beside a plan counted from the last dose: the doses whose time has passed,
   * with the fixed ones of today, missed or not. Null without such a plan.
   */
  timePassed: Array<{ at: Date; isSlot: boolean }> | null;
}

const NO_DOSES: DosesAround = {
  answered: [],
  planned: new Set(),
  open: [],
  window: null,
  isSkipped: () => false,
  isWindowHeld: false,
  timePassed: null,
};

/** The doses around the take, by whether a take is recorded for them. */
async function dosesAround(
  { userId, medicationId, userTz, takenAt }: NewTake,
  takes: readonly MedicationIntakeEvent[],
  skipped: readonly Date[],
): Promise<DosesAround> {
  const loaded = await loadAttributeMedication({
    userId,
    medicationId,
    userTz,
    client: prisma,
    asOf: takenAt,
  });
  if (!loaded) return NO_DOSES;
  const { medication } = loaded;
  const { rollingPlans } = medication;
  const calendar = buildMedicationDayBands({
    medication: withoutCountedPlans(medication),
    userTz,
    around: takenAt,
    now: takenAt,
  }).bands;
  const slots = new Set(calendar.map((band) => band.at.getTime()));
  const rollingTakes = new Set(
    [...(rollingPlans?.values() ?? [])].flatMap((plan) =>
      plan.takes.map((at) => at.getTime()),
    ),
  );
  // By the time each was planned for; an extra dose is no planned one.
  const planned = takes.filter(
    (row) =>
      slots.has(row.scheduledFor.getTime()) ||
      rollingTakes.has((row.takenAt as Date).getTime()),
  );
  const held = new Set(takes.map((row) => row.scheduledFor.getTime()));
  // Nobody is asked for a slot from before the medication was added; beside a
  // dose that is asked for, a take from after that does not mean it.
  const isAskedFor = (at: Date) =>
    !rollingPlans ||
    at >= medication.createdAt ||
    takenAt < medication.createdAt;
  const settled = new Set(skipped.map((at) => at.getTime()));
  const openSlots = calendar.filter(
    ({ at }) =>
      !held.has(at.getTime()) &&
      isAskedFor(at) &&
      !(settled.has(at.getTime()) && isLongAgo(at, takenAt)),
  );
  const openRolling = rollingPlans
    ? openDoseOfEachPlan(
        medication,
        userTz,
        (id) => rollingPlans.get(id)?.anchor ?? null,
      ).filter(({ at }) => !held.has(at.getTime()))
    : [];
  forgetSharedMinutes([...calendar, ...openRolling].map(({ at }) => at));
  const owed = new Set(openRolling.map(({ at }) => at.getTime()));
  const today = userDayKey(takenAt, userTz);
  const inWindow = attributeIntakeToSlot(takenAt, calendar)?.band.at;
  return {
    answered: planned.map((row) => row.scheduledFor),
    planned: new Set(planned.map((row) => row.id)),
    isWindowHeld: inWindow !== undefined && held.has(inWindow.getTime()),
    timePassed: rollingPlans
      ? [
          ...openSlots
            .filter(
              ({ at }) =>
                userDayKey(at, userTz) === today &&
                !settled.has(at.getTime()) &&
                !owed.has(at.getTime()),
            )
            .map(({ at }) => ({ at, isSlot: true })),
          ...openRolling.map(({ at }) => ({ at, isSlot: false })),
        ].filter(({ at }) => at <= takenAt)
      : null,
    open: [
      ...openSlots.map(({ at }) => ({ at, due: at, isSlot: true })),
      ...openRolling
        .filter(({ at }) => !slots.has(at.getTime()))
        .map((dose) => ({
          at: dose.at,
          due: dateNearest(dose, takenAt, userTz),
          isSlot: false,
        })),
    ].sort((a, b) => a.due.getTime() - b.due.getTime()),
    window:
      (
        attributeIntakeToSlot(
          takenAt,
          openSlots.filter(({ at }) => !settled.has(at.getTime())),
        ) ?? attributeIntakeToSlot(takenAt, openSlots)
      )?.band.at ?? null,
    isSkipped: (at) => at !== null && settled.has(at.getTime()),
  };
}

async function hasAsNeededPlan(userId: string, medicationId: string) {
  const plans = await prisma.medicationSchedule.count({
    where: { medicationId, medication: { userId }, scheduleType: "PRN" },
  });
  return plans > 0;
}

/**
 * Whether a dose of the medication can be one taken when needed. Such a dose
 * has no slot and no rhythm, so nothing but its key says it was sent twice: a
 * second emergency dose after a minute was answered "already taken".
 */
export async function isTakenAsNeeded(
  userId: string,
  medicationId: string,
): Promise<boolean> {
  const medication = await prisma.medication.findFirst({
    where: { id: medicationId, userId, asNeeded: true },
    select: { id: true },
  });
  return medication !== null || hasAsNeededPlan(userId, medicationId);
}

/**
 * Null for a medication with one plan or none: the band decides there. One
 * beside an as-needed plan is decided here, whose takes are none of its doses.
 */
export async function takeAmongPlans(
  take: NewTake,
): Promise<TakeAmongPlans | null> {
  const { userId, medicationId, takenAt } = take;
  const plans = await prisma.medicationSchedule.count({
    where: {
      medicationId,
      medication: { userId, asNeeded: false },
      scheduleType: { not: "PRN" },
    },
  });
  if (plans === 0) return null;
  const isBesideAsNeeded = await hasAsNeededPlan(userId, medicationId);
  if (plans === 1 && !isBesideAsNeeded) return null;

  const answers = await prisma.medicationIntakeEvent.findMany({
    where: {
      userId,
      medicationId,
      deletedAt: null,
      OR: [{ takenAt: { not: null } }, { skipped: true }],
    },
    orderBy: [{ takenAt: "asc" }, { id: "asc" }],
  });
  const takes = answers.filter(holdsTake);
  const doses = await dosesAround(
    take,
    takes,
    answers.filter((row) => row.skipped).map((row) => row.scheduledFor),
  );
  const gap = (at: Date | null) =>
    Math.abs((at as Date).getTime() - takenAt.getTime());
  const near = doses.open.filter(({ due }) => gap(due) <= REPEAT_WINDOW_MS);

  // A dose skipped is nothing to wait for: the take repeats the one before.
  const isOneDue =
    near.some(({ at, due }) => due <= takenAt && !doses.isSkipped(at)) ||
    (doses.window !== null &&
      doses.window <= takenAt &&
      !doses.isSkipped(doses.window)) ||
    // A missed tablet is nothing the take can be, so it may still be a repeat.
    Boolean(doses.timePassed?.some((dose) => !dose.isSlot));
  const reach =
    isOneDue && take.takenVia !== "INTEGRATION"
      ? DOUBLE_TAP_MS
      : near.some(({ at }) => !doses.isSkipped(at))
        ? UNSCHEDULED_SAME_DOSE_MS
        : REPEAT_WINDOW_MS;
  const [repeated] = takes
    .filter(
      ({ id, takenAt: at }) =>
        gap(at) <= (doses.planned.has(id) ? reach : DOUBLE_TAP_MS),
    )
    .sort((a, b) => gap(a.takenAt) - gap(b.takenAt));
  if (!isBesideAsNeeded && repeated) return { kind: "repeat", row: repeated };

  // More than an hour ahead of such a dose the take is an extra one: moving
  // the plan would silence a dose nobody named.
  const isAhead = ({ due, isSlot }: { due: Date; isSlot: boolean }) =>
    !isSlot && due > takenAt && gap(due) > ON_TIME_MINUTES * 60_000;
  const isOpenNear = near.filter((dose) => !isAhead(dose));
  const unanswered = isOpenNear.filter(({ at }) => !doses.isSkipped(at));
  // An open dose goes before one skipped, also one overdue for days.
  const isOverdue =
    !isBesideAsNeeded && doses.timePassed?.some((dose) => !dose.isSlot);
  const meant = unanswered.length > 0 || isOverdue ? unanswered : isOpenNear;
  if (meant.length === 0 && isBesideAsNeeded) {
    if (doses.window) return { kind: "dose", at: doses.window, isSlot: true };
    const isPlannedDoseDone =
      doses.isWindowHeld ||
      doses.answered.some((at) => gap(at) <= REPEAT_WINDOW_MS);
    return doses.timePassed || isPlannedDoseDone || doses.open.length === 0
      ? { kind: "extra" }
      : { kind: "window", slot: null };
  }
  if (meant.length === 0 && doses.timePassed) {
    const isSkipPassed = isOverdue && doses.isSkipped(doses.window);
    if (doses.window && doses.window <= takenAt && !isSkipPassed) {
      return { kind: "dose", at: doses.window, isSlot: true };
    }
    const [only, ...others] = doses.timePassed;
    // A fixed dose still open was the one above; this one is missed.
    return only && !only.isSlot && others.length === 0
      ? { kind: "dose", ...only }
      : { kind: "extra" };
  }
  if (meant.length === 0) {
    return doses.window === null && doses.open.some(isAhead)
      ? { kind: "extra" }
      : { kind: "window", slot: doses.window };
  }

  // As near to a dose open since an earlier date as to another one.
  const least = Math.min(...meant.map(({ due }) => gap(due)));
  const nearest = meant.filter(({ due }) => gap(due) === least);
  if (nearest.length > 1 && nearest.some(({ at, due }) => due > at)) {
    return { kind: "extra" };
  }
  const past = meant.findLast(({ due }) => due <= takenAt);
  const coming = meant.find(({ due }) => due > takenAt);
  const isPastMeant =
    past && coming && doses.timePassed
      ? gap(past.due) <= gap(coming.due)
      : past && coming
        ? pastOrComing(past.due, coming.due, takenAt) === "past"
        : past !== undefined;
  const dose = (isPastMeant ? past : coming)!;
  const isRollingDose =
    !dose.isSlot && gap(dose.due) <= ON_TIME_MINUTES * 60_000;
  return !isRollingDose &&
    !isPastMeant &&
    doses.answered.some((at) => gap(at) < gap(dose.due))
    ? { kind: "extra" }
    : { kind: "dose", at: dose.at, isSlot: dose.isSlot };
}
