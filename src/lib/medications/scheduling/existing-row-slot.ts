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
 *     was minted for. Its anchor wins when it is a real slot of the medication
 *     and does not sit ahead of the take (the forward guard of the
 *     per-medication route: a late-morning take never consumes the evening
 *     slot). Marking an overdue reminder row as taken is that dose, taken late.
 *   - A TAKEN row whose time is corrected follows the band when the corrected
 *     time falls in a slot's window (the time edit says which dose it was);
 *     when it falls in none, the row keeps its own anchor under the same
 *     checks rather than dropping to ad-hoc.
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
import { namesOpenRollingDose } from "@/lib/medications/scheduling/named-slot";
import { pinSource } from "@/lib/medications/scheduling/pin-conflict";
import { openDoseOfEachPlan } from "@/lib/medications/scheduling/rolling-anchor";
import { plansOfRows } from "@/lib/medications/scheduling/rolling-plans-load";
import {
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
  if (
    input.rowAttribution === "USER_PIN" &&
    input.rowTakenAt?.getTime() === rowScheduledFor.getTime() &&
    !(await resolveForcedSlotForWrite({
      ...input,
      slotInstant: rowScheduledFor,
    }))
  ) {
    return { slotInstant: takenAt, attributionSource: "USER_PIN" };
  }
  if (input.rowTakenAt) {
    const kept = await doseOfTake({ ...input, was: input.rowTakenAt });
    if (kept === "extra") {
      return { slotInstant: takenAt, attributionSource: "USER_PIN" };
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
  if (input.rowTakenAt && band.slotInstant !== null) {
    return { slotInstant: band.slotInstant, attributionSource: "AUTO" };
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
  was: Date;
  takenAt: Date;
}): Promise<Date | "extra" | null> {
  const { userTz, was, takenAt, rowScheduledFor } = input;
  const loaded = await loadAttributeMedication({ ...input, client: prisma });
  const { rollingPlans, planRows = [] } = loaded?.medication ?? {};
  if (!loaded || !rollingPlans) return null;
  const takesOf = (id: string) => rollingPlans.get(id)?.takes ?? [];
  const schedules = loaded.medication.schedules.filter(({ id }) =>
    takesOf(id).some((take) => take.getTime() === was.getTime()),
  );
  if (schedules.length === 0) {
    const slot = await resolveForcedSlotForWrite({
      ...input,
      slotInstant: rowScheduledFor,
    });
    if (!slot)
      return rowScheduledFor.getTime() === was.getTime() ? "extra" : null;
    return userDayKey(was, userTz) === userDayKey(takenAt, userTz)
      ? slot
      : null;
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
