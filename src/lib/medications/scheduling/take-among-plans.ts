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
 *   1. Another dose is due within {@link REPEAT_WINDOW_MS} of the take and
 *      open: the take repeats a recorded one only within
 *      {@link UNSCHEDULED_SAME_DOSE_MS}. Otherwise it is that dose, or an
 *      extra one when the dose nearest to it is answered already, and the open
 *      dose keeps asking. Within an hour of a dose counted from the last one
 *      it is that dose all the same.
 *   2. No such dose: it repeats a recorded one within
 *      {@link REPEAT_WINDOW_MS}. Beyond that it is recorded, on the open dose
 *      whose window holds it or as an extra one. With a calendar dose open, a
 *      take for the plan counted from the last one is repeated as in 1: the
 *      tablet of 13:00, tapped at 15:30, is not the injection of 14:07.
 *
 * With several plans counted from the last dose, a take hours after an open
 * dose is that dose: on no slot it could be either plan's and hid both.
 *
 * A take that names a dose repeats only a take of that dose (`named-slot.ts`),
 * and records of Apple Health have rules of their own (`extra-dose.ts`). Beside
 * several plans counted from the last dose such a record is never refused. It
 * is a recorded take again or the open dose, whichever is nearer in time.
 */
import type { MedicationIntakeEvent } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  ON_TIME_MINUTES,
  pastOrComing,
} from "@/lib/medications/dose-state/take-rule";
import { attributeIntakeToSlot } from "@/lib/medications/scheduling/attribution";
import { buildMedicationDayBands } from "@/lib/medications/scheduling/attribute-intake";
import { UNSCHEDULED_SAME_DOSE_MS } from "@/lib/medications/scheduling/extra-dose";
import { holdsTake } from "@/lib/medications/scheduling/holds-take";
import { isOnAnotherPlan } from "@/lib/medications/scheduling/plan-of-take";
import { loadAttributeMedication } from "@/lib/medications/scheduling/slot-upsert";

/** How close to a recorded take a second one is the same dose: two hours. */
export const REPEAT_WINDOW_MS = 2 * 60 * 60 * 1000;

interface NewTake {
  userId: string;
  medicationId: string;
  userTz: string;
  takenAt: Date;
  /** The dose record of Apple Health this take is. */
  externalId?: string;
}

export type TakeAmongPlans =
  | { kind: "repeat"; row: MedicationIntakeEvent }
  /** `isSlot` is false for a dose counted from the last one: not a slot yet. */
  | { kind: "dose"; at: Date; isSlot: boolean }
  | { kind: "extra" }
  /** No dose is near: the open slot whose window holds the take, if any. */
  | { kind: "window"; slot: Date | null };

interface DosesAround {
  answered: Date[];
  open: Array<{ at: Date; isSlot: boolean }>;
  window: Date | null;
  /** Takes that are doses counted from the last one, each on its own time. */
  rolling: ReadonlySet<MedicationIntakeEvent>;
  /** The latest open dose before the take that is not missed yet. */
  behind: Date | null;
}

/**
 * The last take that may be the plan's own. Null when there was none yet,
 * undefined when it is so long ago that no dose counted from it is near.
 */
function lastOwnTake(
  takes: readonly MedicationIntakeEvent[],
  intervalDays: number,
  isAnotherPlans: (row: MedicationIntakeEvent) => boolean,
): Date | null | undefined {
  const newest = takes.at(-1)?.takenAt;
  if (!newest) return null;
  const reach = newest.getTime() - (intervalDays + 1) * 24 * 60 * 60 * 1000;
  for (const row of takes.toReversed()) {
    if ((row.takenAt as Date).getTime() < reach) return undefined;
    if (!isAnotherPlans(row)) return row.takenAt;
  }
  return null;
}

function latestBehind(
  open: ReadonlyArray<{ at: Date; overdueEnd: Date }>,
  takenAt: Date,
): Date | null {
  const behind = open
    .filter(({ at, overdueEnd }) => at <= takenAt && takenAt <= overdueEnd)
    .map(({ at }) => at.getTime());
  return behind.length > 0 ? new Date(Math.max(...behind)) : null;
}

/** The doses around the take, by whether a take is recorded for them. */
async function dosesAround(
  { userId, medicationId, userTz, takenAt }: NewTake,
  takes: readonly MedicationIntakeEvent[],
): Promise<DosesAround> {
  const loaded = await loadAttributeMedication({
    userId,
    medicationId,
    client: prisma,
  });
  if (!loaded) {
    return {
      answered: [],
      open: [],
      window: null,
      rolling: new Set(),
      behind: null,
    };
  }
  const { medication, lastIntakeAt } = loaded;
  const bandsOf = (
    schedules: typeof medication.schedules,
    around = takenAt,
    countedFrom = lastIntakeAt,
  ) =>
    buildMedicationDayBands({
      medication: { ...medication, schedules },
      userTz,
      around,
      lastIntakeAt: countedFrom,
      intakeInstants: takes
        .map((row) => row.takenAt as Date)
        .filter((at) => at <= takenAt),
      now: takenAt,
      includeOpenRollingOccurrence: true,
    }).bands;
  const fixed = medication.schedules.filter(
    (s) => s.rollingIntervalDays === null,
  );
  const calendar = bandsOf(fixed);
  const slots = new Set(calendar.map((band) => band.at.getTime()));
  // A take on no calendar slot is the dose of the plan counted from the last
  // one, at the time it was taken.
  const hasRolling = fixed.length < medication.schedules.length;
  const answered = takes.flatMap((row) =>
    slots.has(row.scheduledFor.getTime())
      ? [row.scheduledFor]
      : hasRolling
        ? [row.takenAt as Date]
        : [],
  );
  // By the slot it stands on: an injection for 14:00 taken at 13:00 leaves the
  // tablet of 13:00 open.
  const held = new Set(takes.map((row) => row.scheduledFor.getTime()));
  const openSlots = calendar.filter((band) => !held.has(band.at.getTime()));
  // Such a plan has a slot at every take, whatever plan the take was for.
  const takenThen = new Set(takes.map((row) => row.takenAt?.getTime()));
  const rolling = medication.schedules.filter(
    (s) => s.rollingIntervalDays !== null,
  );
  // Every reader counts the plan from the last take of any plan, so a daily
  // tablet hides the injection due an hour later, and the first of two such
  // plans the second one's dose. It is due all the same.
  const isOnCalendar = (slot: Date) =>
    bandsOf(fixed, slot).some(({ at }) => at.getTime() === slot.getTime());
  const ownBands = rolling.flatMap((plan) => {
    const own = lastOwnTake(takes, plan.rollingIntervalDays ?? 0, (row) =>
      isOnAnotherPlan({ plan, rolling, row, userTz, isOnCalendar }),
    );
    return own === undefined ? [] : bandsOf([plan], takenAt, own);
  });
  const openBands = [
    ...(hasRolling ? bandsOf(rolling) : []),
    ...ownBands,
  ].filter(({ at }) => {
    const t = at.getTime();
    return !slots.has(t) && !held.has(t) && !takenThen.has(t);
  });
  const openRolling = new Map(openBands.map(({ at }) => [at.getTime(), at]));
  return {
    answered,
    open: [
      ...openSlots.map(({ at }) => ({ at, isSlot: true })),
      ...[...openRolling.values()].map((at) => ({ at, isSlot: false })),
    ].sort((a, b) => a.at.getTime() - b.at.getTime()),
    window: attributeIntakeToSlot(takenAt, openSlots)?.band.at ?? null,
    rolling: new Set(
      takes.filter(
        (row) =>
          hasRolling &&
          row.attributionSource !== "USER_PIN" &&
          !slots.has(row.scheduledFor.getTime()),
      ),
    ),
    behind:
      rolling.filter((s) => s.scheduleType !== "PRN").length > 1
        ? latestBehind([...openSlots, ...openBands], takenAt)
        : null,
  };
}

/** Whether the medication has several plans, an as-needed one aside. */
export async function hasSeveralPlans({
  userId,
  medicationId,
}: Pick<NewTake, "userId" | "medicationId">): Promise<boolean> {
  const plans = await prisma.medicationSchedule.count({
    where: {
      medicationId,
      medication: { userId, asNeeded: false },
      scheduleType: { not: "PRN" },
    },
  });
  return plans > 1;
}

/** Null for a medication with one plan or none: the band decides there. */
export async function takeAmongPlans(
  take: NewTake,
): Promise<TakeAmongPlans | null> {
  const { userId, medicationId, takenAt } = take;
  if (!(await hasSeveralPlans(take))) return null;

  const takes = (
    await prisma.medicationIntakeEvent.findMany({
      where: { userId, medicationId, deletedAt: null, takenAt: { not: null } },
      orderBy: [{ takenAt: "asc" }, { id: "asc" }],
    })
  ).filter(holdsTake);
  const doses = await dosesAround(take, takes);
  const gap = (at: Date | null) =>
    Math.abs((at as Date).getTime() - takenAt.getTime());
  const near = doses.open.filter(({ at }) => gap(at) <= REPEAT_WINDOW_MS);

  if (take.externalId) return recordAmongPlans(take.externalId);

  const [last] = [...takes].sort((a, b) => gap(a.takenAt) - gap(b.takenAt));
  const isOtherDoseOpen =
    near.length > 0 || (doses.window && last && doses.rolling.has(last));
  const reach = isOtherDoseOpen ? UNSCHEDULED_SAME_DOSE_MS : REPEAT_WINDOW_MS;
  if (last && gap(last.takenAt) <= reach) return { kind: "repeat", row: last };
  if (near.length === 0) {
    return doses.behind
      ? { kind: "dose", at: doses.behind, isSlot: false }
      : { kind: "window", slot: doses.window };
  }
  const dose = nearestOpen();
  const isRollingDose =
    !dose.isSlot && gap(dose.at) <= ON_TIME_MINUTES * 60_000;
  return !isRollingDose && doses.answered.some((at) => gap(at) < gap(dose.at))
    ? { kind: "extra" }
    : { kind: "dose", ...dose };

  function nearestOpen() {
    const past = near.findLast(({ at }) => at <= takenAt);
    const coming = near.find(({ at }) => at > takenAt);
    return past && coming
      ? pastOrComing(past.at, coming.at, takenAt) === "past"
        ? past
        : coming
      : (past ?? coming)!;
  }

  function recordAmongPlans(externalId: string): TakeAmongPlans {
    const same = takes.find((row) => row.externalId === externalId);
    const [last] = [...takes].sort((a, b) => gap(a.takenAt) - gap(b.takenAt));
    if (same) return { kind: "repeat", row: same };
    if (last && gap(last.takenAt) <= UNSCHEDULED_SAME_DOSE_MS) {
      return { kind: "repeat", row: last };
    }
    const at = near.length > 0 ? nearestOpen().at : doses.behind;
    return at && !(last && gap(last.takenAt) <= gap(at))
      ? { kind: "dose", at, isSlot: false }
      : { kind: "extra" };
  }
}
