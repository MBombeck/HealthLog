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
 *      dose keeps asking.
 *   2. No such dose: it repeats a recorded one within
 *      {@link REPEAT_WINDOW_MS}. Beyond that it is recorded, on the open dose
 *      whose window holds it or as an extra one.
 *
 * A take that names a dose repeats only a take of that dose (`named-slot.ts`),
 * and records of Apple Health have rules of their own (`extra-dose.ts`).
 */
import type { MedicationIntakeEvent } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { pastOrComing } from "@/lib/medications/dose-state/take-rule";
import { attributeIntakeToSlot } from "@/lib/medications/scheduling/attribution";
import { buildMedicationDayBands } from "@/lib/medications/scheduling/attribute-intake";
import { UNSCHEDULED_SAME_DOSE_MS } from "@/lib/medications/scheduling/extra-dose";
import { holdsTake } from "@/lib/medications/scheduling/holds-take";
import { loadAttributeMedication } from "@/lib/medications/scheduling/slot-upsert";

/** How close to a recorded take a second one is the same dose: two hours. */
export const REPEAT_WINDOW_MS = 2 * 60 * 60 * 1000;

interface NewTake {
  userId: string;
  medicationId: string;
  userTz: string;
  takenAt: Date;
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
  if (!loaded) return { answered: [], open: [], window: null };
  const { medication, lastIntakeAt } = loaded;
  const bandsOf = (schedules: typeof medication.schedules) =>
    buildMedicationDayBands({
      medication: { ...medication, schedules },
      userTz,
      around: takenAt,
      lastIntakeAt,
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
  const held = new Set([
    ...takes.map((row) => row.scheduledFor.getTime()),
    ...answered.map((at) => at.getTime()),
  ]);
  const openSlots = calendar.filter((band) => !held.has(band.at.getTime()));
  // Such a plan has a slot at every take, whatever plan the take was for.
  const takenThen = new Set(takes.map((row) => row.takenAt?.getTime()));
  const openRolling = hasRolling
    ? bandsOf(medication.schedules).filter(({ at }) => {
        const t = at.getTime();
        return !slots.has(t) && !held.has(t) && !takenThen.has(t);
      })
    : [];
  return {
    answered,
    open: [
      ...openSlots.map(({ at }) => ({ at, isSlot: true })),
      ...openRolling.map(({ at }) => ({ at, isSlot: false })),
    ].sort((a, b) => a.at.getTime() - b.at.getTime()),
    window: attributeIntakeToSlot(takenAt, openSlots)?.band.at ?? null,
  };
}

/** Null for a medication with one plan or none: the band decides there. */
export async function takeAmongPlans(
  take: NewTake,
): Promise<TakeAmongPlans | null> {
  const { userId, medicationId, takenAt } = take;
  const plans = await prisma.medicationSchedule.count({
    where: { medicationId, medication: { userId, asNeeded: false } },
  });
  if (plans < 2) return null;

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

  const reach = near.length > 0 ? UNSCHEDULED_SAME_DOSE_MS : REPEAT_WINDOW_MS;
  const [last] = [...takes].sort((a, b) => gap(a.takenAt) - gap(b.takenAt));
  if (last && gap(last.takenAt) <= reach) return { kind: "repeat", row: last };
  if (near.length === 0) return { kind: "window", slot: doses.window };

  const past = near.findLast(({ at }) => at <= takenAt);
  const coming = near.find(({ at }) => at > takenAt);
  const dose =
    past && coming
      ? pastOrComing(past.at, coming.at, takenAt) === "past"
        ? past
        : coming
      : (past ?? coming)!;
  return doses.answered.some((at) => gap(at) < gap(dose.at))
    ? { kind: "extra" }
    : { kind: "dose", ...dose };
}
