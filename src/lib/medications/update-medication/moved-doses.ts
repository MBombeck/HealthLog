/**
 * The doses of fixed days that stand at another time after a plan change.
 *
 * Another time on the same day: the day's dose moves with it, taken, skipped or
 * open. Asked for again at the new time, a tablet already taken would be taken
 * twice. One left open is due once, at the new time, also when that had passed.
 *
 * Another day, once a week or more rarely: the first date of the new plan that
 * is closer to the last take than half the rhythm is that take's. Monday's dose
 * moved to Tuesday is due again on Tuesday next week, not tomorrow. Left open,
 * it goes over to that date; a skip stays where it is, and the date is asked
 * for.
 */
import type { Prisma } from "@/generated/prisma/client";
import {
  attributeTakenToSlot,
  resolveForcedSlotBand,
} from "@/lib/medications/scheduling/attribute-intake";
import { isBeforeLiveEra } from "@/lib/medications/scheduling/live-era";
import { movedSlotsOf } from "@/lib/medications/scheduling/moved-slots";
import { planFactOfMove } from "@/lib/medications/scheduling/plan-line";
import type { PlannedDose } from "@/lib/medications/scheduling/planned-doses";
import {
  occurrencesBetween,
  type CanonicalSchedule,
} from "@/lib/medications/scheduling/recurrence";
import type { loadAttributeMedication } from "@/lib/medications/scheduling/slot-upsert";
import { buildRecurrenceContext } from "@/lib/medications/scheduling/worker-helpers";
import { userDayKey } from "@/lib/tz/format";
import { getUserTodayBounds } from "@/lib/tz/local-day";
import type { MovedDose } from "./plan-handover";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A rhythm of a week, also over the night the clocks change. */
const WEEK_MS = 7 * DAY_MS - 2 * 60 * 60 * 1000;
/** How far apart the doses of a plan can be, and how far it is looked through. */
const REACH_DAYS = 400;
const REACH_MS = REACH_DAYS * DAY_MS;

/** How many days of the user's calendar lie between two instants. */
const daysApart = (a: Date, b: Date, userTz: string): number =>
  Math.abs(
    Date.parse(userDayKey(a, userTz)) - Date.parse(userDayKey(b, userTz)),
  ) / DAY_MS;

export interface ShiftedDose {
  /** The plan it was a dose of. */
  scheduleId: string;
  from: Date;
  to: Date;
  /** The row that answers it where that stands on no slot of its own. */
  intakeId: string | null;
}

type Loaded = NonNullable<Awaited<ReturnType<typeof loadAttributeMedication>>>;
type Row = Prisma.MedicationIntakeEventGetPayload<object>;

const isTake = (row: Row) => row.takenAt !== null && !row.skipped;

export async function shiftedDoses(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    medicationId: string;
    userTz: string;
    now: Date;
    loaded: Loaded;
    before: readonly CanonicalSchedule[];
    after: readonly CanonicalSchedule[];
    doses: readonly PlannedDose[];
  },
): Promise<ShiftedDose[]> {
  const { userTz, now, before, after } = input;
  const { medication, lastIntakeAt } = input.loaded;
  const changed = input.doses.filter(
    (d) => d.clock !== d.next!.clock || d.rhythm !== d.next!.rhythm,
  );
  if (changed.length === 0) return [];
  const ctx = buildRecurrenceContext({
    medication: { ...medication, rollingPlans: undefined },
    userTz,
    lastIntakeAt: null,
  });
  const slotsOf = (
    plans: readonly CanonicalSchedule[],
    dose: PlannedDose,
    from: Date,
    to: Date,
  ): Date[] =>
    plans
      .filter((plan) => plan.id === dose.scheduleId)
      .flatMap((plan) => occurrencesBetween(plan, from, to, ctx))
      .filter(({ timeOfDay }) => timeOfDay === dose.clock)
      .map(({ at }) => at);
  const { start, end } = getUserTodayBounds(now, userTz);
  const rows = await tx.medicationIntakeEvent.findMany({
    where: {
      userId: input.userId,
      medicationId: input.medicationId,
      deletedAt: null,
      scheduledFor: { gte: new Date(+start - 2 * WEEK_MS) },
    },
    orderBy: [{ scheduledFor: "desc" }, { id: "asc" }],
  });
  const revisions = medication.scheduleRevisions ?? [];
  const isExpected = (slot: Date) => !isBeforeLiveEra(slot, revisions);
  /** What is on record for a slot: on it, or by the clock for a take. */
  const recordOf = (slot: Date): Row | undefined =>
    rows.find((row) => +row.scheduledFor === +slot) ??
    rows.find(
      (row) =>
        isTake(row) &&
        +row.scheduledFor === +row.takenAt! &&
        row.attributionSource !== "USER_PIN" &&
        Math.abs(+row.takenAt! - +slot) < WEEK_MS &&
        +(
          attributeTakenToSlot({
            medication,
            userTz,
            takenAt: row.takenAt!,
            lastIntakeAt,
            intakeInstants: [],
          }).slotInstant ?? 0
        ) === +slot,
    );
  const isOpen = (slot: Date): boolean => {
    const band = resolveForcedSlotBand({
      medication,
      userTz,
      slotInstant: slot,
      lastIntakeAt,
      intakeInstants: [],
    });
    return band !== null && band.overdueEnd > now;
  };

  /** The change before this one, undone: the dose goes back to its slot. */
  const wayBack = (dose: PlannedDose) => {
    const last = revisions.at(-1);
    const was = movedSlotsOf(last?.payload)
      .flat()
      .find(
        ({ from, to }) =>
          to >= start &&
          slotsOf(before, dose, to, to).length > 0 &&
          slotsOf(after, dose.next!, from, from).length > 0,
      );
    const [to] = was ? slotsOf(after, dose.next!, was.from, was.from) : [];
    return was && to && { from: was.to, to };
  };

  /** The dose of today, at another time. */
  const sameDay = (dose: PlannedDose) => {
    if (dose.clock === dose.next!.clock) return undefined;
    const [from] = slotsOf(before, dose, start, end);
    const [to] = slotsOf(after, dose.next!, start, end);
    return from && to && isExpected(from) ? { from, to } : undefined;
  };

  /** The dose of this week, on another day. */
  const otherDay = (dose: PlannedDose) => {
    const ahead = new Date(+now + REACH_MS);
    const [to, second] = slotsOf(after, dose.next!, now, ahead);
    const old = slotsOf(before, dose, new Date(+now - WEEK_MS - DAY_MS), ahead);
    if (!to || (second && +second - +to < WEEK_MS)) return undefined;
    if (old.some((slot, i) => i > 0 && +slot - +old[i - 1]! < WEEK_MS)) {
      return undefined;
    }
    // By the calendar: two minutes late is not nearer to the next date.
    const half = (second ? daysApart(second, to, userTz) : REACH_DAYS) / 2;
    const isNear = (at: Date) => daysApart(to, at, userTz) < half;
    const near = old.filter(
      (slot) => slot < new Date(+now + WEEK_MS) && isExpected(slot),
    );
    const from = near.findLast((slot) => {
      const row = recordOf(slot);
      if (row && isTake(row)) return isNear(row.takenAt!);
      if (row?.skipped) return false;
      return slot <= now && isNear(slot) && isOpen(slot);
    });
    return from && { from, to };
  };

  const unchanged = input.doses.filter((dose) => !changed.includes(dose));
  const isKept = (slot: Date) =>
    unchanged.some((dose) => slotsOf(after, dose.next!, slot, slot).length > 0);
  const out: ShiftedDose[] = [];
  for (const dose of changed) {
    const move = wayBack(dose) ?? sameDay(dose) ?? otherDay(dose);
    if (!move || +move.from === +move.to) continue;
    // Another plan has its own dose at that minute, or an extra one stands
    // there: one row is all a minute holds.
    const held = rows.some((row) => +row.scheduledFor === +move.to);
    if (isKept(move.to) || held) continue;
    const record = recordOf(move.from);
    out.push({
      scheduleId: dose.scheduleId,
      ...move,
      intakeId:
        record && +record.scheduledFor !== +move.from ? record.id : null,
    });
  }
  return out;
}

/** Move the rows of the doses, and say which were answered. */
export async function applyShifted(
  tx: Prisma.TransactionClient,
  { medicationId }: { medicationId: string },
  shifted: readonly ShiftedDose[],
): Promise<MovedDose[]> {
  // Read all before the first is moved: two doses can trade places.
  const found = [];
  for (const { intakeId, from, to } of shifted) {
    const row = await tx.medicationIntakeEvent.findFirst({
      where: {
        medicationId,
        deletedAt: null,
        ...(intakeId ? { id: intakeId } : { scheduledFor: from }),
      },
      orderBy: { id: "asc" },
    });
    if (row) found.push({ row, to });
  }
  const applied: MovedDose[] = [];
  for (const { row, to } of found) {
    await tx.medicationIntakeEvent.update({
      where: { id: row.id },
      data: {
        scheduledFor: to,
        ...planFactOfMove(to),
        autoMissed: false,
        syncVersion: { increment: 1 },
        // Bound by the slot it stands on, not by the clock. On the minute it
        // was taken the clock says so, and a pin there is an extra dose.
        ...(row.takenAt && {
          attributionSource: +row.takenAt === +to ? "AUTO" : "USER_PIN",
        }),
      },
    });
    if (row.takenAt || row.skipped) {
      applied.push({ intakeId: row.id, from: row.scheduledFor, to });
    }
  }
  return applied;
}
