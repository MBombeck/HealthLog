/**
 * What a schedule replace does to the doses already on record.
 *
 * The reminder's row of a dose that is taken off the medication goes with it,
 * also when the dose was already due: nobody is asked for it any more.
 *
 * A dose counted from the last one is stored at the minute it was taken. When
 * its plan goes over to fixed days later that day, the new plan has a slot of
 * its own for the dose just taken, and asked for it again. The take is moved
 * onto that slot, where every reader finds it. So it is with a date of a weekly
 * plan too close to the take (`same-dose.ts`).
 *
 * So does a dose of fixed days whose time or weekday was changed
 * (`moved-doses.ts`), and so does one still open under a plan counted from the
 * last dose.
 */
import type { Prisma } from "@/generated/prisma/client";
import { planFactOfMove } from "@/lib/medications/scheduling/plan-line";
import {
  clockAt,
  plannedDosesOf,
  type PlannedDose,
} from "@/lib/medications/scheduling/planned-doses";
import {
  nextOccurrenceAfter,
  occurrencesBetween,
  type CanonicalSchedule,
} from "@/lib/medications/scheduling/recurrence";
import {
  canonicalSchedulesFromRevision,
  type ScheduleRevisionEntry,
} from "@/lib/medications/scheduling/schedule-eras";
import { anchorPastSkipsOf } from "@/lib/medications/scheduling/rolling-anchor";
import {
  firstDateOf,
  isSameDose,
} from "@/lib/medications/scheduling/same-dose";
import { lockSlots } from "@/lib/medications/scheduling/slot-lock";
import { loadAttributeMedication } from "@/lib/medications/scheduling/slot-upsert";
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
  type WorkerScheduleRow,
} from "@/lib/medications/scheduling/worker-helpers";
import { getUserTodayBounds } from "@/lib/tz/local-day";
import { applyShifted, shiftedDoses, type ShiftedDose } from "./moved-doses";

const MINUTE_MS = 60 * 1000;

/** A take the change put on another slot; its own time stays. */
export interface MovedDose {
  intakeId: string;
  from: Date;
  to: Date;
}

interface Handover {
  /** The times of day no dose stands at any more, as "HH:mm". */
  removedClocks: ReadonlySet<string>;
  /** Takes that answer a slot of the new plan. */
  moved: readonly MovedDose[];
  /** The slots they stood on, for the archived plan: taken, not open. */
  leftBehind: readonly Omit<ShiftedDose, "intakeId">[];
  /** The doses of fixed days, answered or open, that have another slot now. */
  shifted: readonly ShiftedDose[];
  /** What the one plan counted from, past the doses skipped. */
  countsFrom: Date | null;
}

type Loaded = NonNullable<Awaited<ReturnType<typeof loadAttributeMedication>>>;

/** Read before the replace, from the plan it replaces. */
export async function planHandover(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    medicationId: string;
    userTz: string;
    now: Date;
    before: readonly WorkerScheduleRow[];
    after: readonly ScheduleRevisionEntry[];
  },
): Promise<Handover> {
  const { userId, medicationId, userTz, now } = input;
  const before = input.before.map(buildCanonicalSchedule);
  const after = canonicalSchedulesFromRevision({
    id: "next",
    payload: input.after,
  });
  const [doses = []] = plannedDosesOf([
    { from: new Date(0), schedules: before },
    { from: now, schedules: after },
  ]);
  const left = new Set(doses.filter((d) => !d.removedAt).map((d) => d.clock));
  const removedClocks = new Set(
    doses.filter((d) => d.removedAt && !left.has(d.clock)).map((d) => d.clock),
  );
  const nothing = {
    removedClocks,
    moved: [],
    leftBehind: [],
    shifted: [],
    countsFrom: null,
  };
  const gone = doses.filter((d) => d.rolling && d.next && !d.next.rolling);
  const fixed = doses.filter((d) => !d.rolling && d.next && !d.next.rolling);
  if (gone.length + fixed.length === 0) {
    return nothing;
  }
  const loaded = await loadAttributeMedication({
    userId,
    medicationId,
    userTz,
    client: tx,
  });
  if (!loaded) return nothing;
  const leftBehind: Omit<ShiftedDose, "intakeId">[] = [];
  const moved: MovedDose[] = [];
  for (const dose of gone) {
    const take = await lastTakeOf(tx, input, loaded, dose);
    const to = take && slotAfterChange(loaded, { before, after }, dose, take);
    if (!to) {
      fixed.push(dose);
      continue;
    }
    moved.push({ intakeId: take.id, from: take.slot, to });
    leftBehind.push({ scheduleId: dose.scheduleId, from: take.slot, to });
  }
  const shifted = await shiftedDoses(tx, {
    ...input,
    loaded,
    before,
    after,
    doses: fixed,
  });
  const position =
    gone.length > 0 ? await anchorPastSkipsOf(loaded, input, tx) : null;
  const isMovedOn = position && +position !== +(loaded.lastIntakeAt ?? 0);
  const countsFrom = isMovedOn ? position : null;
  return { removedClocks, moved, leftBehind, shifted, countsFrom };

  /** The first slot of the new plan that is the dose this take was for. */
  function slotAfterChange(
    { medication }: Loaded,
    plans: { before: CanonicalSchedule[]; after: CanonicalSchedule[] },
    dose: PlannedDose,
    take: { takenAt: Date; previous: Date | null },
  ): Date | null {
    const old = plans.before.find((s) => s.id === dose.scheduleId)!;
    const next = plans.after.find((s) => s.id === dose.next!.scheduleId)!;
    const ctxSince = (lastIntakeAt: Date | null) =>
      buildRecurrenceContext({
        medication: { ...medication, rollingPlans: undefined },
        userTz,
        lastIntakeAt,
      });
    const ctx = ctxSince(take.previous);
    const due = nextOccurrenceAfter(
      old,
      take.previous ?? medication.startsOn ?? medication.createdAt,
      ctx,
    )?.at;
    const { end } = getUserTodayBounds(take.takenAt, userTz);
    const until = due && due > end ? due : end;
    const slot = occurrencesBetween(next, now, until, ctx).find(
      ({ at }) =>
        clockAt(at, userTz) === dose.next!.clock &&
        (at <= end || (due && Math.abs(+at - +due) <= MINUTE_MS)),
    );
    if (slot) return slot.at;
    // With the next one open by now, that is the dose that goes over.
    const open = nextOccurrenceAfter(
      old,
      take.takenAt,
      ctxSince(take.takenAt),
    )?.at;
    if (open && open <= now) return null;
    const first = firstDateOf({
      plan: next,
      clock: dose.next!.clock,
      old: { days: old.rollingIntervalDays!, isCounted: true },
      now,
      ctx,
      userTz,
    });
    return first && isSameDose({ at: take.takenAt, ...first, userTz })
      ? first.to
      : null;
  }
}

/**
 * The last take of a plan, with the one before, unless it is another's too. An
 * extra dose was for none: moved onto tonight's dose it kept that one silent.
 */
async function lastTakeOf(
  tx: Prisma.TransactionClient,
  input: { userId: string; medicationId: string; userTz: string; now: Date },
  { medication }: Loaded,
  dose: PlannedDose,
) {
  const own = medication.rollingPlans?.get(dose.scheduleId)?.takes.slice(-2);
  const rows = await tx.medicationIntakeEvent.findMany({
    where: {
      userId: input.userId,
      medicationId: input.medicationId,
      deletedAt: null,
      skipped: false,
      takenAt: own ? { in: own } : { not: null, lte: input.now },
      NOT: {
        attributionSource: "USER_PIN",
        scheduledFor: { equals: tx.medicationIntakeEvent.fields.takenAt },
      },
    },
    orderBy: [{ takenAt: "desc" }, { id: "desc" }],
    take: 2,
    select: { id: true, takenAt: true, scheduledFor: true },
  });
  const [last, previous] = rows;
  if (!last?.takenAt) return null;
  const clock = clockAt(last.scheduledFor, input.userTz);
  const isOwn =
    Math.abs(+last.takenAt - +last.scheduledFor) <= MINUTE_MS ||
    clock === dose.clock;
  return isOwn
    ? {
        id: last.id,
        slot: last.scheduledFor,
        takenAt: last.takenAt,
        previous: previous?.takenAt ?? null,
      }
    : null;
}

/** Move the takes, once the open rows ahead are gone. */
export async function applyHandover(
  tx: Prisma.TransactionClient,
  { userId, medicationId }: { userId: string; medicationId: string },
  { moved, shifted }: Handover,
): Promise<MovedDose[]> {
  const applied: MovedDose[] = [];
  await lockSlots(
    tx,
    [...moved, ...shifted]
      .flatMap(({ from, to }) => [from, to])
      .map((slot) => ({ userId, medicationId, slot })),
  );
  for (const dose of moved) {
    const { intakeId, from, to } = dose;
    const isHeld = await tx.medicationIntakeEvent.count({
      where: {
        userId,
        medicationId,
        deletedAt: null,
        scheduledFor: to,
      },
    });
    if (isHeld > 0) continue;
    // Undone or moved by another write meanwhile: nothing to put there.
    const { count } = await tx.medicationIntakeEvent.updateMany({
      where: { id: intakeId, userId, deletedAt: null, scheduledFor: from },
      data: {
        scheduledFor: to,
        // Bound by the slot it stands on, not by the clock.
        attributionSource: "USER_PIN",
        syncVersion: { increment: 1 },
        ...planFactOfMove(to),
      },
    });
    if (count > 0) applied.push(dose);
  }
  return [...applied, ...(await applyShifted(tx, { medicationId }, shifted))];
}
