/**
 * The doses of fixed days that stand at another time after a plan change.
 *
 * Another time on the same day: the day's dose moves with it, taken, skipped or
 * open. Asked for again at the new time, a tablet already taken would be taken
 * twice. One left open is due once, at the new time, also when that had passed.
 *
 * Another day, once a week or more rarely: the first date of the new plan that
 * is closer to the last take than half the rhythm is that take's
 * (`same-dose.ts`). Monday's dose moved to Tuesday is due again on Tuesday next
 * week, not tomorrow. Left open, it goes over to that date; a skip stays where
 * it is, and the date is asked for.
 *
 * The take may be one of the plan before this one: a wrong weekday put right a
 * minute later left it behind, and tomorrow's date was asked for
 * (`earlier-plans.ts`).
 *
 * So it is with the open dose of a plan counted from the last one that goes
 * over to fixed days (`open-rolling-dose.ts`), also one due days ago.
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
import {
  daysApart,
  firstDateOf,
  isSameDose,
  REACH_DAYS,
  rhythmOf,
} from "@/lib/medications/scheduling/same-dose";
import type { loadAttributeMedication } from "@/lib/medications/scheduling/slot-upsert";
import { buildRecurrenceContext } from "@/lib/medications/scheduling/worker-helpers";
import { getUserTodayBounds } from "@/lib/tz/local-day";
import { earlierOpen, earlierTake } from "./earlier-plans";
import { takeMovedBefore } from "./moved-take";
import { rollingDosesAt } from "./open-rolling-dose";
import type { MovedDose } from "./plan-handover";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A rhythm of a week, also over the night the clocks change. */
const WEEK_MS = 7 * DAY_MS - 2 * 60 * 60 * 1000;
const REACH_MS = REACH_DAYS * DAY_MS;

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

/** The rows of the last two weeks, by the slots they answer. */
async function recordsSince(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    medicationId: string;
    userTz: string;
    now: Date;
    loaded: Loaded;
  },
  start: Date,
) {
  const { userTz, now } = input;
  const { medication, lastIntakeAt } = input.loaded;
  const rows = await tx.medicationIntakeEvent.findMany({
    where: {
      userId: input.userId,
      medicationId: input.medicationId,
      deletedAt: null,
      scheduledFor: { gte: new Date(+start - 2 * WEEK_MS) },
    },
    orderBy: [{ scheduledFor: "desc" }, { id: "asc" }],
  });
  /**
   * The slot the clock gives a take, worked out once per row: it means minting
   * the bands around it, and every slot of every dose asks.
   */
  const byTheClock = new Map<Row, number>();
  const slotByTheClock = (row: Row): number => {
    let slot = byTheClock.get(row);
    if (slot === undefined) {
      slot = +(
        attributeTakenToSlot({
          medication,
          userTz,
          takenAt: row.takenAt!,
          lastIntakeAt,
          intakeInstants: [],
        }).slotInstant ?? 0
      );
      byTheClock.set(row, slot);
    }
    return slot;
  };
  /** What is on record for a slot: on it, or by the clock for a take. */
  const recordOf = (slot: Date): Row | undefined =>
    rows.find((row) => +row.scheduledFor === +slot) ??
    rows.find(
      (row) =>
        isTake(row) &&
        +row.scheduledFor === +row.takenAt! &&
        row.attributionSource !== "USER_PIN" &&
        Math.abs(+row.takenAt! - +slot) < WEEK_MS &&
        slotByTheClock(row) === +slot,
    );
  const isOpen = (slot: Date): boolean => {
    const band = resolveForcedSlotBand({
      medication,
      userTz,
      slotInstant: slot,
      lastIntakeAt,
      intakeInstants: [],
      includeOpenRollingOccurrence: true,
    });
    return band !== null && band.overdueEnd > now;
  };
  return { rows, recordOf, isOpen };
}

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
  const { medication } = input.loaded;
  const changed = input.doses.filter(
    (d) => d.clock !== d.next!.clock || d.rhythm !== d.next!.rhythm,
  );
  if (changed.length === 0) return [];
  const ctx = buildRecurrenceContext({
    medication: { ...medication, rollingPlans: undefined },
    userTz,
    lastIntakeAt: null,
  });
  const rolling = await rollingDosesAt(tx, {
    ...input,
    doses: changed.filter((dose) => dose.rolling),
  });
  const slotsOf = (
    plans: readonly CanonicalSchedule[],
    dose: PlannedDose,
    from: Date,
    to: Date,
  ): Date[] => {
    if (dose.rolling) {
      const slot = rolling.get(dose.scheduleId)?.slot;
      return slot && slot >= from && slot <= to ? [slot] : [];
    }
    return plans
      .filter((plan) => plan.id === dose.scheduleId)
      .flatMap((plan) => occurrencesBetween(plan, from, to, ctx))
      .filter(({ timeOfDay }) => timeOfDay === dose.clock)
      .map(({ at }) => at);
  };
  const { start, end } = getUserTodayBounds(now, userTz);
  const { rows, recordOf, isOpen } = await recordsSince(tx, input, start);
  const revisions = medication.scheduleRevisions ?? [];
  const isExpected = (slot: Date) => !isBeforeLiveEra(slot, revisions);
  const earlier = {
    loaded: input.loaded,
    rows,
    ctx,
    now,
    recordOf,
    isLeftOpen: (slot: Date) => {
      const row = recordOf(slot);
      const isAnswered =
        row && (row.takenAt || (row.skipped && !row.autoMissed));
      return !isAnswered && isOpen(slot);
    },
    newSlots: (dose: PlannedDose, from: Date, to: Date) =>
      slotsOf(after, dose.next!, from, to),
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
    if (!dose.rolling && dose.clock === dose.next!.clock) return undefined;
    // Counted from the last dose it stays open for days, longer than it would
    // on a time of today already past: there it was over the moment it moved.
    const { rolling: isOpenForDays } = dose;
    const [from] = slotsOf(
      before,
      dose,
      isOpenForDays ? new Date(0) : start,
      end,
    );
    const [to] = slotsOf(after, dose.next!, isOpenForDays ? now : start, end);
    if (!from || !to || (!dose.rolling && !isExpected(from))) return undefined;
    if (from < start && !isOpen(from)) return undefined;
    // One missed before the change stays missed, unless it can still be taken
    // at the new time.
    const row = recordOf(from);
    const isMissed = !row?.takenAt && !row?.skipped && !isOpen(from);
    return isMissed && from <= now && to <= now ? undefined : { from, to };
  };

  /** The first date of the new plan, and the old one's dates around today. */
  const datesOf = (dose: PlannedDose) => {
    const plan = before.find(({ id }) => id === dose.scheduleId)!;
    const first = firstDateOf({
      plan: after.find(({ id }) => id === dose.next!.scheduleId)!,
      clock: dose.next!.clock,
      old: {
        days: rhythmOf(plan, dose.clock, now, ctx),
        isCounted: dose.rolling,
      },
      now,
      ctx,
      userTz,
    });
    const near = slotsOf(
      before,
      dose,
      new Date(+now - WEEK_MS - DAY_MS),
      new Date(+now + REACH_MS),
    ).filter(
      (slot) =>
        slot < new Date(+now + WEEK_MS) && (dose.rolling || isExpected(slot)),
    );
    return first && { ...first, near };
  };

  /** The dose of this week, on another day. */
  const otherDay = (
    dose: PlannedDose,
  ): { from: Date; to: Date; row?: Row } | undefined => {
    const dates = datesOf(dose);
    if (!dates) return undefined;
    const isNear = (at: Date) => isSameDose({ at, ...dates, userTz });
    const from = dates.near.findLast((slot) => {
      const row = recordOf(slot);
      if (row && isTake(row)) return isNear(row.takenAt!);
      if (row?.skipped) return false;
      return slot <= now && isNear(slot) && isOpen(slot);
    });
    return from
      ? { from, to: dates.to }
      : (earlierTake(earlier, dose, dates) ??
          earlierOpen(earlier, dose, dates));
  };

  /**
   * Today's dose still to come, of a plan in force since yesterday: weekly, by
   * mistake daily, and weekly again. Today's date is that of the last take.
   */
  const beforeToday = (dose: PlannedDose) => {
    const today = sameDay(dose);
    if (dose.rolling || !today || today.from <= now || recordOf(today.from)) {
      return undefined;
    }
    const dates = datesOf(dose);
    const found = dates && earlierTake(earlier, dose, dates);
    const isToday =
      found && daysApart(found.row.takenAt!, found.to, userTz) === 0;
    return isToday ? undefined : found;
  };

  const unchanged = input.doses.filter((dose) => !changed.includes(dose));
  const isKept = (slot: Date) =>
    unchanged.some((dose) => slotsOf(after, dose.next!, slot, slot).length > 0);
  const out: ShiftedDose[] = [];
  for (const dose of changed) {
    const undone = takeMovedBefore(
      earlier,
      dose,
      after,
      (old, from, to) => slotsOf(before, old, from, to),
      (next, from, to) => slotsOf(after, next, from, to),
    );
    // Counted from the last dose from now on, no dose has a slot to go to.
    const moved = () =>
      wayBack(dose) ?? beforeToday(dose) ?? sameDay(dose) ?? otherDay(dose);
    const found = undone ?? (dose.next!.rolling ? undefined : moved());
    if (!found) continue;
    const { row: last, ...move } = { row: undefined, ...found };
    if (+move.from === +move.to) continue;
    // Another plan has its own dose at that minute, or an extra one stands
    // there: one row is all a minute holds.
    const held = rows.some((row) => +row.scheduledFor === +move.to);
    if (isKept(move.to) || held) continue;
    const skipId = rolling.get(dose.scheduleId)?.skipId;
    const record =
      last ??
      (skipId ? rows.find((row) => row.id === skipId) : recordOf(move.from));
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
