/**
 * Which slot a take recorded on an EXISTING intake row binds to.
 *
 * A row already names its dose: its `scheduledFor`. The status route
 * (`POST /api/medications/intake`) and the per-event PUT both address one
 * concrete row, so that anchor is the binding, the same way the per-medication
 * route honours a slot the client names. Re-binding by the clock time of the
 * take alone moved a confirmed dose off its slot whenever "now" sat in no
 * band: saving the injection site a moment after a late take, or marking an
 * overdue reminder row as taken, tombstoned the slot row, filed the dose as
 * ad-hoc, and left the slot to read as missed.
 *
 * Two cases, by what the row held before the write:
 *
 *   - An OPEN row (pending, or skipped and now taken) answers the dose it
 *     was minted for: the tick names it, and goes by the rule of every named
 *     take (`named-slot.ts`). Held to minutes ahead, the 20:00 dose ticked at
 *     17:00 was an extra one and asked for again, and the 14:00 one ticked at
 *     11:00 was refused beside the morning's.
 *   - A TAKEN row whose time is corrected follows the band when the corrected
 *     time falls in a slot's window (the time edit says which dose it was);
 *     when it falls in none, the row keeps its own anchor under the same
 *     checks rather than dropping to ad-hoc. Put right within the day it also
 *     keeps a dose the person named over the clock, and never goes to one
 *     another take holds (`namedDoseOf`).
 *
 * When the band agrees with the anchor the binding is AUTO; when only the
 * row's anchor holds it, it is USER_PIN, which is what the read ledger and the
 * compliance engine bind by anchor rather than by clock. Everything else is
 * band attribution, ad-hoc at the take's time on a miss.
 *
 * A dose counted from the last one, beside another plan, is no slot once it is
 * taken, and the band gives a corrected time to whatever dose is near: 09:05
 * put right to 09:02 went to the other plan, and the dose just taken was asked
 * for again. Such a take keeps the dose it answered (`doseOfTake`). So does one
 * of the plan on fixed days there: 13:05 put right to 10:05 went to the weekly
 * dose of 9 o'clock, which was not asked for any more. Put on another day it is
 * that day's dose.
 *
 * A take the person recorded as an extra dose stays one, on every plan: put
 * right by minutes it silenced a dose nobody had taken. Only the person assigns
 * it to a dose.
 */
import { prisma } from "@/lib/db";
import { isBeforeLiveEra } from "@/lib/medications/scheduling/live-era";
import { slotOfTakeBeforeChange } from "@/lib/medications/scheduling/take-before-change";
import {
  bindNamedTake,
  namesOpenRollingDose,
} from "@/lib/medications/scheduling/named-slot";
import { pinSource } from "@/lib/medications/scheduling/pin-conflict";
import { openDoseOfEachPlan } from "@/lib/medications/scheduling/rolling-anchor";
import { plansOfRows } from "@/lib/medications/scheduling/rolling-plans-load";
import { holdsTake } from "@/lib/medications/scheduling/holds-take";
import {
  findSlotRows,
  loadAttributeMedication,
  mayConvergeOntoSuppliedSlot,
  resolveForcedSlotForWrite,
  resolveSlotForWriteByBand,
} from "@/lib/medications/scheduling/slot-upsert";
import { userDayKey } from "@/lib/tz/format";

export interface ExistingRowTakeSlot {
  slotInstant: Date;
  attributionSource: "AUTO" | "USER_PIN";
}

export async function resolveTakeSlotForExistingRow(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  rowScheduledFor: Date;
  /** When the row was taken before this write, or null. */
  rowTakenAt: Date | null;
  /** `USER_PIN` on the take's own time: recorded as an extra dose. */
  rowAttribution?: string | null;
  takenAt: Date;
}): Promise<ExistingRowTakeSlot> {
  const { userId, medicationId, userTz, rowScheduledFor, takenAt } = input;
  if (input.rowTakenAt) {
    const kept = await doseOfTake({ ...input, was: input.rowTakenAt });
    if (kept === "extra") {
      return { slotInstant: takenAt, attributionSource: "USER_PIN" };
    }
    // Put on a day before a plan change: the dose of that day, moved since.
    const moved =
      userDayKey(input.rowTakenAt, userTz) !== userDayKey(takenAt, userTz)
        ? await slotOfTakeBeforeChange(input)
        : null;
    if (moved) {
      return {
        slotInstant: moved,
        attributionSource: pinSource(moved, takenAt),
      };
    }
    if (kept) {
      return {
        slotInstant: kept,
        attributionSource: pinSource(kept, takenAt),
      };
    }
  }
  const band = await resolveSlotForWriteByBand({
    userId,
    medicationId,
    userTz,
    takenAt,
  });
  const same = await namedDoseOf(input, band.slotInstant);
  if (same) {
    return {
      slotInstant: same,
      attributionSource:
        band.slotInstant?.getTime() === same.getTime()
          ? "AUTO"
          : pinSource(same, takenAt),
    };
  }
  if (input.rowTakenAt && band.slotInstant !== null) {
    return { slotInstant: band.slotInstant, attributionSource: "AUTO" };
  }
  // A tick on an open row names its dose: the rule of every named take.
  if (!input.rowTakenAt) {
    const named = await bindNamedTake({
      userId,
      medicationId,
      userTz,
      takenAt,
      bandSlot: band.slotInstant,
      namedSlot: rowScheduledFor,
    });
    const slot = named.canonicalSlot;
    return {
      slotInstant: slot ?? takenAt,
      attributionSource: !slot
        ? named.attributionSource
        : slot.getTime() === band.slotInstant?.getTime()
          ? "AUTO"
          : pinSource(slot, takenAt),
    };
  }
  if (
    mayConvergeOntoSuppliedSlot({
      skipped: false,
      takenAt,
      suppliedSlot: rowScheduledFor,
    }) ||
    // A weekly dose taken hours early is the weekly one, not the daily one
    // due at that time.
    (await namesOpenRollingDose({ ...input, named: rowScheduledFor }))
  ) {
    const own = await resolveForcedSlotForWrite({
      userId,
      medicationId,
      userTz,
      slotInstant: rowScheduledFor,
    });
    if (own !== null) {
      return {
        slotInstant: own,
        attributionSource:
          band.slotInstant?.getTime() === own.getTime() ? "AUTO" : "USER_PIN",
      };
    }
  }
  return {
    slotInstant: band.slotInstant ?? takenAt,
    attributionSource: "AUTO",
  };
}

/**
 * The slot a take corrected within its day stays on, or null when the new time
 * says it was another dose. 08:00 taken at 13:40 and put right to 13:42 is in
 * the window of 14:00, as it was before: it went there, and 08:00 was asked for
 * again.
 */
async function namedDoseOf(
  input: Parameters<typeof resolveTakeSlotForExistingRow>[0],
  bandSlot: Date | null,
): Promise<Date | null> {
  const { rowTakenAt: was, rowScheduledFor, takenAt, userTz } = input;
  if (
    !was ||
    was.getTime() === rowScheduledFor.getTime() ||
    userDayKey(was, userTz) !== userDayKey(takenAt, userTz)
  ) {
    return null;
  }
  const own = await resolveForcedSlotForWrite({
    ...input,
    slotInstant: rowScheduledFor,
  });
  // The plan was changed since: the dose has no slot in it any more, and the
  // clock gave it to the evening one, which was not asked for.
  if (!own) return rowScheduledFor;
  if (!bandSlot || bandSlot.getTime() === own.getTime()) return own;
  const before = await resolveSlotForWriteByBand({ ...input, takenAt: was });
  if (before.slotInstant?.getTime() === bandSlot.getTime()) return own;
  const rows = await findSlotRows(
    prisma,
    input.userId,
    input.medicationId,
    bandSlot,
  );
  return rows.some(holdsTake) ? own : null;
}

/**
 * The dose a take answered, where a plan counted from the last one stands
 * beside another: for a take of that plan the one open before it, for one of a
 * plan on fixed days its slot, for one on none of them "extra". Null when the corrected time lies past
 * another take of the plan or, for a slot, on another day.
 */
async function doseOfTake(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  rowScheduledFor: Date;
  rowAttribution?: string | null;
  was: Date;
  takenAt: Date;
}): Promise<Date | "extra" | null> {
  const { userTz, was, takenAt, rowScheduledFor } = input;
  const loaded = await loadAttributeMedication({ ...input, client: prisma });
  const { rollingPlans, planRows = [] } = loaded?.medication ?? {};
  // Recorded as an extra dose, also on the minute of a slot.
  const isExtra =
    input.rowAttribution === "USER_PIN" &&
    rowScheduledFor.getTime() === was.getTime();
  if (!loaded || !rollingPlans) return isExtra ? "extra" : null;
  const takesOf = (id: string) => rollingPlans.get(id)?.takes ?? [];
  const schedules = loaded.medication.schedules.filter(({ id }) =>
    takesOf(id).some((take) => take.getTime() === was.getTime()),
  );
  if (schedules.length === 0) {
    if (isExtra) return "extra";
    const slot = await resolveForcedSlotForWrite({
      ...input,
      slotInstant: rowScheduledFor,
    });
    if (!slot && rowScheduledFor.getTime() === was.getTime()) return "extra";
    // Without a slot the plan was changed since, and it is still its dose.
    return userDayKey(was, userTz) === userDayKey(takenAt, userTz)
      ? (slot ?? rowScheduledFor)
      : null;
  }
  // Recorded on a slot of the plan before this one, and now a take of this one:
  // counted anew from the day before, tomorrow's dose was open then, the take
  // went there, and today's was asked for again.
  if (
    +rowScheduledFor !== +was &&
    isBeforeLiveEra(rowScheduledFor, loaded.medication.scheduleRevisions) &&
    userDayKey(was, userTz) === userDayKey(takenAt, userTz)
  ) {
    return rowScheduledFor;
  }
  const [from, to] = was < takenAt ? [was, takenAt] : [takenAt, was];
  const passesAnother = schedules.some(({ id }) =>
    takesOf(id).some(
      (take) => take >= from && take <= to && take.getTime() !== was.getTime(),
    ),
  );
  if (passesAnother) return null;
  const before = plansOfRows(
    loaded.medication,
    userTz,
    planRows.filter((row) => (row.takenAt ?? row.scheduledFor) < was),
  );
  const [open] = openDoseOfEachPlan(
    { ...loaded.medication, schedules },
    userTz,
    (id) => before?.get(id)?.anchor ?? null,
  );
  return open?.at ?? null;
}
