/**
 * The slot a take binds to when the client names one (`scheduledFor`), for
 * both intake write routes: `POST /api/medications/{id}/intake` and every
 * entry of `POST /api/medications/intake/bulk`.
 *
 * Band attribution answers which slot the take's clock time falls into. A
 * named slot answers which dose the person meant, and it outranks the band
 * when it is a real slot of the medication and the take counts for it:
 *
 *   - the slot lies behind the take (a late take, a backfill from an earlier
 *     day): it counts, however late, because the person named that dose;
 *   - the slot lies at most an hour ahead of the take: it counts. With own
 *     dose windows the late tail of the previous dose can reach up to the
 *     slot itself and leave it no early grace, so the window alone would hand
 *     a dose named for 11:15 to the one at 09:30 (#2279);
 *   - the slot lies further ahead, and the take sits inside the slot's window
 *     (from its early grace on): it counts;
 *   - the slot lies further ahead and the take sits before its window: it
 *     does not count. A late-morning take must never consume the evening
 *     slot; a take meant for a dose that is not open yet names it as
 *     `forceSlotInstant`.
 *
 * A slot that already holds a take keeps it (`slot-upsert.ts`). That is asked
 * of the stored rows too, not only of the plan: a plan counted from the last
 * take moves on with each one, so the dose just taken is no slot of it any
 * more, and a second phone still naming it means that dose, until the next
 * one is near (`repeatsHeldRollingDose`).
 *
 * The bulk route bound by the band alone, so the same take answered a slot on
 * one route and an extra dose on the other, and two doses whose windows
 * overlap went to whichever anchor sat nearer, not to the one the person
 * tapped.
 */
import { prisma } from "@/lib/db";
import type { SlotBand } from "@/lib/medications/scheduling/attribution";
import {
  NEAR_SLOT_CEILING_MINUTES,
  ON_TIME_MINUTES,
} from "@/lib/medications/dose-state/take-rule";
import { DOSE_WINDOW_DEFAULTS } from "@/lib/medications/scheduling/dose-window-defaults";
import { holdsTake } from "@/lib/medications/scheduling/holds-take";
import { pinSource } from "@/lib/medications/scheduling/pin-conflict";
import { openDoseOfEachPlan } from "@/lib/medications/scheduling/rolling-anchor";
import {
  findSlotRows,
  loadAttributeMedication,
  resolveForcedSlotBandForWrite,
} from "@/lib/medications/scheduling/slot-upsert";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How far ahead of the take a named slot counts whatever its window. */
const NAMED_AHEAD_MS = ON_TIME_MINUTES * 60_000;

/** Whether a take at `takenAt` counts for the named slot's band. */
export function namedSlotCountsForTake(
  band: Pick<SlotBand, "at" | "earlyStart">,
  takenAt: Date,
): boolean {
  const take = takenAt.getTime();
  return (
    band.at.getTime() <= take + NAMED_AHEAD_MS ||
    take >= band.earlyStart.getTime()
  );
}

export interface NamedTakeBinding {
  canonicalSlot: Date | null;
  /**
   * `AUTO` when the band decided (or agrees with the named slot), `USER_PIN`
   * when the named slot overrode it: the read ledger then binds the take by
   * its stored anchor rather than by the clock.
   */
  attributionSource: "AUTO" | "USER_PIN";
  /** The named slot is held by an earlier dose: no row there takes this one. */
  heldByAnotherDose?: true;
}

/**
 * Bind a take: the named slot when it counts for the take, otherwise the
 * band's slot (or none).
 */
export async function bindNamedTake(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  takenAt: Date;
  /** The slot the band put the take on, or null. */
  bandSlot: Date | null;
  /** The client's `scheduledFor`, when it sent one. */
  namedSlot: Date | undefined;
  /** The name is a pin: a row waiting on that instant is the dose as well. */
  pinned?: boolean;
}): Promise<NamedTakeBinding> {
  const byBand: NamedTakeBinding = {
    canonicalSlot: input.bandSlot,
    attributionSource: "AUTO",
  };
  if (input.namedSlot === undefined) return byBand;
  // The usual case: the band already put the take on the slot it names. No
  // second read of the schedule (the bulk route runs this per entry).
  if (input.bandSlot?.getTime() === input.namedSlot.getTime()) return byBand;
  const band = await resolveForcedSlotBandForWrite({
    userId: input.userId,
    medicationId: input.medicationId,
    userTz: input.userTz,
    slotInstant: input.namedSlot,
  });
  // Asked first: a dose taken at the very minute it was due is a slot of the
  // plan and holds a take at once. Its row can stand on the named instant,
  // seconds beside the plan's slot, so both are asked.
  const passed =
    (band && (await bindPassedRollingDose(input, band.at))) ??
    (await bindPassedRollingDose(input, input.namedSlot));
  if (passed) return passed;
  if (band === null) return byBand;
  if (!namedSlotCountsForTake(band, input.takenAt)) return byBand;
  if (band.at.getTime() === input.bandSlot?.getTime()) return byBand;
  return {
    canonicalSlot: band.at,
    attributionSource: pinSource(band.at, input.takenAt),
  };
}

/** The shortest rhythm of the medication's plans counted from the last take. */
async function rollingIntervalMs(
  userId: string,
  medicationId: string,
): Promise<number | null> {
  const plan = await prisma.medicationSchedule.findFirst({
    where: {
      medicationId,
      medication: { userId },
      rollingIntervalDays: { gt: 0 },
    },
    orderBy: [{ rollingIntervalDays: "asc" }, { id: "asc" }],
    select: { rollingIntervalDays: true },
  });
  return plan?.rollingIntervalDays ? plan.rollingIntervalDays * DAY_MS : null;
}

/**
 * Whether a take that names a dose held since `heldAt` is that dose: until
 * the early window of the next one opens. From then on the name is a screen
 * that was never refreshed, and the take is the next dose.
 */
export function repeatsHeldRollingDose(
  heldAt: Date,
  takenAt: Date,
  intervalMs: number,
): boolean {
  const early = Math.min(
    DOSE_WINDOW_DEFAULTS.weeklyOnTimeDays * DAY_MS,
    intervalMs / 2,
  );
  return takenAt.getTime() < heldAt.getTime() + intervalMs - early;
}

/**
 * A named instant the plan does not know (any more), on a plan counted from
 * the last take: the dose it was is asked of the stored rows. Null when none
 * answers, and for every other plan.
 */
async function bindPassedRollingDose(
  input: {
    userId: string;
    medicationId: string;
    takenAt: Date;
    pinned?: boolean;
  },
  named: Date,
): Promise<NamedTakeBinding | null> {
  // A take that gives its own moment as its slot names no dose: two of them
  // on one minute (two Apple Health records) are two takes.
  if (!input.pinned && named.getTime() === input.takenAt.getTime()) return null;
  const { userId, medicationId, takenAt } = input;
  const intervalMs = await rollingIntervalMs(userId, medicationId);
  if (intervalMs === null) return null;
  const rows = await findSlotRows(prisma, userId, medicationId, named);
  const heldAt = rows.find(holdsTake)?.takenAt;
  if (heldAt && !repeatsHeldRollingDose(heldAt, takenAt, intervalMs)) {
    return {
      canonicalSlot: null,
      attributionSource: "AUTO",
      heldByAnotherDose: true,
    };
  }
  return heldAt || (input.pinned && rows.length > 0)
    ? { canonicalSlot: named, attributionSource: "AUTO" }
    : null;
}

/**
 * The open dose of a plan counted from the last take that a pin names, or
 * null. It is no slot of the plan yet (the take will be), so the pin cannot
 * hold it to one; it means what a tap on that dose means. The take controls pin
 * a dose up to six hours ahead (`take-rule.ts`); further ahead stays refused.
 */
export async function pinnedOpenRollingDose(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  takenAt: Date;
  pin: Date;
}): Promise<Date | null> {
  const { pin, takenAt, ...medication } = input;
  const ahead = pin.getTime() - takenAt.getTime();
  if (ahead > NEAR_SLOT_CEILING_MINUTES * 60_000) return null;
  const band = await resolveForcedSlotBandForWrite({
    ...medication,
    slotInstant: pin,
    includeOpenRollingOccurrence: true,
  });
  return band?.at ?? null;
}

/**
 * Whether the row at `named` is the open dose of a plan counted from the last
 * take that stands beside another plan, and the take lies in its window.
 */
export async function namesOpenRollingDose(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  takenAt: Date;
  named: Date;
}): Promise<boolean> {
  const { named, takenAt } = input;
  const loaded = await loadAttributeMedication({
    ...input,
    client: prisma,
    until: takenAt,
  });
  const plans = loaded?.medication.rollingPlans;
  if (!loaded || !plans) return false;
  return openDoseOfEachPlan(
    loaded.medication,
    input.userTz,
    (id) => plans.get(id)?.anchor ?? null,
  ).some(
    ({ at, days }) =>
      Math.abs(at.getTime() - named.getTime()) < 60_000 &&
      takenAt.getTime() >= at.getTime() - (days * DAY_MS) / 2,
  );
}
