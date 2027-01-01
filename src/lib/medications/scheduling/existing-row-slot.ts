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
 * With several plans counted from the last dose the row keeps what it is,
 * whatever the new time. The band there is the day-wide slot at any plan's last
 * take: a time corrected by three minutes moved the take onto the other plan's
 * dose, and its own was asked for again.
 */
import { prisma } from "@/lib/db";
import { hasSeveralRollingPlans } from "@/lib/medications/scheduling/named-slot";
import { isOnTimeOf } from "@/lib/medications/scheduling/plan-of-take";
import { pinSource } from "@/lib/medications/scheduling/pin-conflict";
import {
  mayConvergeOntoSuppliedSlot,
  resolveForcedSlotForWrite,
  resolveSlotForWriteByBand,
} from "@/lib/medications/scheduling/slot-upsert";

export interface ExistingRowTakeSlot {
  slotInstant: Date;
  attributionSource: "AUTO" | "USER_PIN";
}

/**
 * Whether the row stood on its own time and not on a dose. One taken at the
 * very minute of its dose stands on both.
 */
async function isOnNoDose(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  rowScheduledFor: Date;
  rowBefore: { takenAt: Date | null; attributionSource: "AUTO" | "USER_PIN" };
}): Promise<boolean> {
  const { userId, medicationId, userTz, rowScheduledFor, rowBefore } = input;
  if (rowBefore.takenAt?.getTime() !== rowScheduledFor.getTime()) return false;
  if (rowBefore.attributionSource === "USER_PIN") return true;
  const plans = await prisma.medicationSchedule.findMany({
    where: { medicationId, medication: { userId } },
    select: { timesOfDay: true, windowStart: true },
  });
  return !plans.some((plan) =>
    (plan.timesOfDay.length > 0 ? plan.timesOfDay : [plan.windowStart]).some(
      (time) =>
        isOnTimeOf({ ...plan, timesOfDay: [time] }, rowScheduledFor, userTz),
    ),
  );
}

export async function resolveTakeSlotForExistingRow(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  rowScheduledFor: Date;
  /** Whether the row was already taken before this write. */
  rowWasTaken: boolean;
  /** The time and the binding the row had before this write. */
  rowBefore: {
    takenAt: Date | null;
    attributionSource: "AUTO" | "USER_PIN";
  };
  takenAt: Date;
}): Promise<ExistingRowTakeSlot> {
  const { userId, medicationId, userTz, rowScheduledFor, takenAt } = input;
  // Recorded as an extra dose, it stays one; only assigning it makes it the
  // planned dose.
  const isExtra =
    input.rowWasTaken &&
    input.rowBefore.attributionSource === "USER_PIN" &&
    input.rowBefore.takenAt?.getTime() === rowScheduledFor.getTime();
  if (isExtra) return { slotInstant: takenAt, attributionSource: "USER_PIN" };
  if (await hasSeveralRollingPlans(input)) {
    const { attributionSource } = input.rowBefore;
    return (await isOnNoDose(input))
      ? { slotInstant: takenAt, attributionSource }
      : {
          slotInstant: rowScheduledFor,
          attributionSource: pinSource(rowScheduledFor, takenAt),
        };
  }
  const band = await resolveSlotForWriteByBand({
    userId,
    medicationId,
    userTz,
    takenAt,
  });
  if (input.rowWasTaken && band.slotInstant !== null) {
    return { slotInstant: band.slotInstant, attributionSource: "AUTO" };
  }
  if (
    mayConvergeOntoSuppliedSlot({
      skipped: false,
      takenAt,
      suppliedSlot: rowScheduledFor,
    })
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
