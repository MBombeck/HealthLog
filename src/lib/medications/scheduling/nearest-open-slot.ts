/**
 * Which scheduled dose a take answers when the band alone cannot say, and
 * whether a take repeats a dose already recorded.
 *
 * Band attribution binds a take to the slot whose window holds its time. That
 * is not enough for a take that names no dose. Outside every window (a pill
 * box opened after the morning dose's window closed) it used to land ad hoc,
 * the reminder kept firing and a second dose was one tap away. And a band
 * reaches ahead of its dose, so a take at 12:30 sat in the 14:00 dose's band
 * while the 08:00 dose was still open. For the writes that record a NEW take
 * without naming a slot (the ingest hook and the per-medication route) the
 * take is settled by the rule the take controls follow (`pastOrComing`):
 *
 *   1. The most recent dose at or before it still open: one of its local day,
 *      or the band's own (last evening's while it can still be taken).
 *   2. The next open dose instead when it is at most an hour ahead and
 *      nearer; with none open behind, the next within
 *      {@link TAKE_AHEAD_REACH_MS} (six hours) or the band's own.
 *   3. Repeat. A take within {@link REPEAT_WINDOW_MS} of one a dose already
 *      holds is that dose reported twice (a sensor and a tap, a lid closed
 *      and opened again), so it never uses up a dose that is not due yet.
 *      Nothing is written; the writer answers with the recorded row and
 *      `alreadyTaken: true`. Once a later open dose is due, or at most an
 *      hour ahead and nearer, the take is that dose: 08:00 taken at 12:30
 *      must not swallow the 14:00 dose taken at 14:05.
 *   4. A dose of a plan counted from the last one, beside another plan, takes
 *      a person's own tap from an hour before it is due, also right after the
 *      other dose: both are taken at breakfast. Earlier it takes none while a
 *      dose already answered is nearer, as `rolling-plans.ts` reads it.
 *
 * With several plans the second dose may be another plan's, so these rules
 * only place a take that is near no dose (`take-among-plans.ts`).
 *
 * A take no rule answers is recorded ad hoc, as an extra dose. It is never
 * dropped: a pill box has no screen to warn on. A dose other than the band's
 * is recorded USER_PIN, so every reader binds it by anchor rather than by
 * clock.
 *
 * Slots are the medication's live rows in that reach whose anchor is a real
 * slot of its schedule, and those from today on the schedule expects without
 * a row yet. Asking writes nothing: only the dose the take answers gets a row.
 * An as-needed medication has no slots, so the rules are inert for it.
 */
import type {
  IntakeTakenVia,
  MedicationIntakeEvent,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  doseMovedAhead,
  slotOfTakeBeforeChange,
} from "@/lib/medications/scheduling/take-before-change";
import { pinSource } from "@/lib/medications/scheduling/pin-conflict";
import { getUserTodayBounds } from "@/lib/tz/local-day";
import { expectedSlots } from "@/lib/medications/scheduling/project-today-intakes";
import { resolveForcedSlotForWrite } from "@/lib/medications/scheduling/slot-upsert";
import { clockAt } from "@/lib/medications/scheduling/planned-doses";
import { claimTake } from "@/lib/medications/scheduling/slot-move";
import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import {
  NEAR_SLOT_CEILING_MINUTES,
  ON_TIME_MINUTES,
  pastOrComing,
} from "@/lib/medications/dose-state/take-rule";
import {
  holdsAnswer,
  holdsTake,
} from "@/lib/medications/scheduling/holds-take";
import {
  REPEAT_WINDOW_MS,
  doseSource,
  takeAmongPlans,
} from "@/lib/medications/scheduling/take-among-plans";

/**
 * How far ahead of a dose a take that names no slot may still settle it, when
 * no earlier dose of the day is open: six hours, the same constant the web's
 * take controls measure by (`NEAR_SLOT_CEILING_MINUTES`).
 */
export const TAKE_AHEAD_REACH_MS = NEAR_SLOT_CEILING_MINUTES * 60 * 1000;
const NEAR_MS = ON_TIME_MINUTES * 60 * 1000;

interface NearestSlot {
  slot: Date;
  /** The live row on the slot that carries an outcome, if any. */
  answered: MedicationIntakeEvent | null;
}

/** Whether a slot is of a plan counted from the last dose beside another. */
type IsRollingSlot = (slot: Date) => boolean;

/**
 * The real slots from the start of the take's local day up to
 * {@link TAKE_AHEAD_REACH_MS} after it, across midnight: at 23:50 the dose due
 * at 00:00 is the nearest one.
 */
async function findSlotsForTake(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  takenAt: Date;
}): Promise<{
  slots: NearestSlot[];
  isRolling: IsRollingSlot;
  /** The doses answered within the reach, on a slot or not. */
  answered: Date[];
  /** Slots that are takes stored on the time they were planned for. */
  takes: ReadonlySet<number>;
}> {
  const { userId, medicationId, userTz, takenAt } = input;
  // An as-needed, record-only or schedule-less medication has no slot.
  const medication = await prisma.medication.findFirst({
    where: {
      id: medicationId,
      userId,
      asNeeded: false,
      ...TRACKED_INTAKE_WHERE,
    },
    select: {
      schedules: {
        select: {
          timesOfDay: true,
          windowStart: true,
          rollingIntervalDays: true,
        },
      },
    },
  });
  const plans = medication?.schedules ?? [];
  const isRolling: IsRollingSlot = (slot) =>
    plans.length > 1 &&
    plans.some(
      (p) =>
        p.rollingIntervalDays !== null &&
        (p.timesOfDay[0] ?? p.windowStart) === clockAt(slot, userTz),
    );
  if (plans.length === 0) {
    return { slots: [], isRolling, answered: [], takes: new Set() };
  }
  const day = getUserTodayBounds(takenAt, userTz);
  const until = new Date(takenAt.getTime() + TAKE_AHEAD_REACH_MS);
  const today = getUserTodayBounds(new Date(), userTz);
  const expected =
    day.start.getTime() === today.start.getTime()
      ? await expectedSlots({
          userId,
          medicationId,
          userTz,
          todayStart: day.start,
          todayEnd: new Date(until.getTime() + 1),
        })
      : [];
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: {
      userId,
      medicationId,
      deletedAt: null,
      OR: [
        {
          scheduledFor: {
            gte: new Date(
              Math.min(
                day.start.getTime(),
                takenAt.getTime() - TAKE_AHEAD_REACH_MS,
              ),
            ),
            lte: until,
          },
        },
        {
          takenAt: {
            gte: new Date(takenAt.getTime() - REPEAT_WINDOW_MS),
            lte: new Date(takenAt.getTime() + REPEAT_WINDOW_MS),
          },
        },
      ],
    },
    orderBy: [{ scheduledFor: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  const byInstant = new Map<number, MedicationIntakeEvent[]>(
    expected.map((slot) => [slot.scheduledFor.getTime(), []]),
  );
  for (const row of rows) {
    if (row.scheduledFor < day.start) continue;
    const key = row.scheduledFor.getTime();
    byInstant.set(key, [...(byInstant.get(key) ?? []), row]);
  }
  const slots: NearestSlot[] = [];
  for (const instant of byInstant.keys()) {
    const real = await resolveForcedSlotForWrite({
      userId,
      medicationId,
      userTz,
      slotInstant: new Date(instant),
    });
    if (real === null || real.getTime() !== instant) continue;
    // An outcome the server recorded on its own (auto-miss, auto-skip, an
    // automatic take) leaves the slot open: a real take replaces it.
    const answered = byInstant.get(instant)?.find(holdsAnswer) ?? null;
    slots.push({ slot: real, answered });
  }
  const planned = rows
    .filter(holdsAnswer)
    // An extra dose is no planned one.
    .filter(
      (row) =>
        row.attributionSource !== "USER_PIN" ||
        row.takenAt?.getTime() !== row.scheduledFor.getTime(),
    );
  // A dose of days ago taken a moment ago, or one of a plan counted from the
  // last take, which has no slot at its planned time any more: the next take
  // can repeat it.
  for (const row of planned) {
    if (slots.some(({ slot }) => +slot === +row.scheduledFor)) continue;
    if (+row.scheduledFor === +(row.takenAt ?? NaN)) continue;
    const late = { slot: row.scheduledFor, answered: row };
    if (repeats(late, takenAt)) slots.push(late);
  }
  const answered = planned.map((row) => row.scheduledFor);
  // A plan counted from the last take has a slot at each, and that is no open
  // dose: a tap ten minutes later went there as a second one.
  const takes = new Set(
    plans.length === 1 && plans[0]!.rollingIntervalDays !== null
      ? planned.flatMap(({ takenAt: at, scheduledFor }) =>
          at && +at !== +scheduledFor ? [+at] : [],
        )
      : [],
  );
  return { slots, isRolling, answered, takes };
}

export type TakeResolution =
  | { kind: "slot"; slot: Date; attributionSource: "AUTO" | "USER_PIN" }
  /** `extra`: the dose nearest to it is answered, so no reader may bind it. */
  | { kind: "adHoc"; extra?: true }
  | { kind: "alreadyTaken"; row: MedicationIntakeEvent };

type NewTake = {
  userId: string;
  medicationId: string;
  userTz: string;
  takenAt: Date;
  bandSlot: Date | null;
  /** Where the take comes from, for a dose only Apple Health had recorded. */
  takenVia: IntakeTakenVia;
};

/** The binding of a new take that names no slot, by the rules above. */
export async function resolveNewTake(take: NewTake): Promise<TakeResolution> {
  const found = await resolveOnOpenDoses(take);
  if (found.kind !== "adHoc") return found;
  // Entered late, a dose the plan change has put on another time since.
  const slot =
    (await slotOfTakeBeforeChange(take)) ?? (await doseMovedAhead(take));
  return slot
    ? { kind: "slot", slot, attributionSource: pinSource(slot, take.takenAt) }
    : found;
}

async function resolveOnOpenDoses(take: NewTake): Promise<TakeResolution> {
  const among = await takeAmongPlans(take);
  if (among?.kind === "repeat") {
    const row = await claimTake(prisma, among.row, take.takenVia);
    // Undone since it was read: the take is no repeat of it any more.
    return row ? { kind: "alreadyTaken", row } : resolveNewTake(take);
  }
  if (among?.kind === "extra") return { kind: "adHoc", extra: true };
  if (among?.kind === "dose") {
    return {
      kind: "slot",
      slot: among.at,
      attributionSource: doseSource(among, take),
    };
  }
  // A band slot another plan's take holds is none of this one.
  const input = among ? { ...take, bandSlot: among.slot } : take;
  const t = input.takenAt.getTime();
  const { slots, isRolling, answered } = await slotsWithBand(input);
  const open = slots.filter((s) => s.answered === null).map((s) => s.slot);
  const past = open.findLast((slot) => slot.getTime() <= t);
  const coming = open.find((slot) => slot.getTime() > t);
  const ahead = coming && isRolling(coming) ? coming.getTime() - t : null;

  const repeated = slots.findLast((s) => repeats(s, input.takenAt));
  if (repeated?.answered) {
    const { slot, answered } = repeated;
    const nextIsDue =
      (past && past > slot) ||
      (coming && pastOrComing(slot, coming, input.takenAt) === "coming") ||
      (ahead !== null && ahead <= NEAR_MS && input.takenVia !== "INTEGRATION");
    if (!nextIsDue) {
      const row = await claimTake(prisma, answered, input.takenVia);
      // Undone since it was read: the take is no repeat of it any more.
      return row ? { kind: "alreadyTaken", row } : resolveNewTake(input);
    }
  }
  const slot =
    past && coming
      ? pastOrComing(past, coming, input.takenAt) === "past"
        ? past
        : coming
      : (past ?? coming);
  const answeredIsNearer =
    ahead !== null &&
    ahead > NEAR_MS &&
    answered.some((dose) => Math.abs(dose.getTime() - t) < ahead);
  if (!slot || (slot === coming && answeredIsNearer)) {
    const isBandHeld = slots.some(
      (s) => s.answered !== null && +s.slot === +(input.bandSlot ?? NaN),
    );
    return isBandHeld ? { kind: "adHoc", extra: true } : { kind: "adHoc" };
  }
  return {
    kind: "slot",
    slot,
    attributionSource: doseSource({ at: slot, isSlot: true }, take),
  };
}

/**
 * The slots of the take's day and the band's own, in time order. The band's
 * can lie on another day or further ahead than the reach. A skip on it does
 * not close it, a take inside a dose's own window replaces the skip, unless a
 * later dose is open by now or within two hours: the take is that one.
 */
async function slotsWithBand(
  input: NewTake,
): Promise<Omit<Awaited<ReturnType<typeof findSlotsForTake>>, "takes">> {
  const { slots, takes, ...rest } = await findSlotsForTake(input);
  const { bandSlot } = input;
  if (bandSlot !== null) {
    const rows = await prisma.medicationIntakeEvent.findMany({
      where: {
        userId: input.userId,
        medicationId: input.medicationId,
        scheduledFor: bandSlot,
        deletedAt: null,
      },
    });
    const until = input.takenAt.getTime() + REPEAT_WINDOW_MS;
    const isLaterOpen = slots.some(
      ({ slot, answered }) =>
        answered === null && slot > bandSlot && slot.getTime() <= until,
    );
    const closes = isLaterOpen ? holdsAnswer : holdsTake;
    const band = { slot: bandSlot, answered: rows.find(closes) ?? null };
    const at = slots.findIndex((s) => s.slot.getTime() === bandSlot.getTime());
    if (at === -1) slots.push(band);
    else slots[at] = band;
  }
  slots.sort((a, b) => a.slot.getTime() - b.slot.getTime());
  return { slots: slots.filter(({ slot }) => !takes.has(+slot)), ...rest };
}

/** Whether the slot holds a take this one repeats. */
function repeats(s: NearestSlot, takenAt: Date): boolean {
  return (
    s.answered !== null &&
    holdsTake(s.answered) &&
    Math.abs((s.answered.takenAt as Date).getTime() - takenAt.getTime()) <=
      REPEAT_WINDOW_MS
  );
}
