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
 *   - the slot lies up to six hours ahead, or further with the take inside its
 *     window (from its early grace on): it counts. The 10:15 dose taken with
 *     the 07:00 one was answered as the 07:00 one again, and stored nowhere;
 *   - the slot lies further ahead and the take sits before its window: it
 *     does not count. A late-morning take must never consume the evening
 *     slot; it is an extra dose, never a repeat of another one.
 *
 * A take the name does not place goes by the clock, which with several plans
 * is not the band alone (`take-among-plans.ts`).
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
import {
  isAsNeededBeside,
  isTakenAsNeeded,
} from "@/lib/medications/scheduling/as-needed-take";
import { holdsTake } from "@/lib/medications/scheduling/holds-take";
import { openDoseOfOwnPlan } from "@/lib/medications/scheduling/own-rolling-dose";
import { pinSource } from "@/lib/medications/scheduling/pin-conflict";
import {
  hasSeveralPlans,
  takeAmongPlans,
} from "@/lib/medications/scheduling/take-among-plans";
import {
  findSlotRows,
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
  /** A dose record of Apple Health: it keeps its own rules. */
  external?: boolean;
  /** The id of that record. */
  externalId?: string;
  /** No key in the request: a second tap within a minute repeats the first. */
  isKeyless?: boolean;
}): Promise<NamedTakeBinding> {
  const byBand: NamedTakeBinding = {
    canonicalSlot: input.bandSlot,
    attributionSource: "AUTO",
  };
  if (input.externalId && (await hasSeveralRollingPlans(input))) {
    return bindRecordAmongPlans(input);
  }
  if (input.namedSlot === undefined || (await namesOnlyItself(input))) {
    return bindByClock(input, byBand);
  }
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
  if (band === null) return bindOpenRollingDose(input, input.namedSlot, byBand);
  if (
    !namedSlotCountsForTake(band, input.takenAt) &&
    (input.external || !isWithinReach(band.at, input.takenAt))
  ) {
    return bindBesideHeld(input, byBand);
  }
  if (band.at.getTime() === input.bandSlot?.getTime()) return byBand;
  return { canonicalSlot: band.at, attributionSource: "USER_PIN" };
}

type NamedTake = Parameters<typeof bindNamedTake>[0];

/**
 * A released pin on the take's own instant: no reader binds it to the open
 * dose whose window reaches back to it, so that dose keeps asking.
 */
const EXTRA_DOSE: NamedTakeBinding = {
  canonicalSlot: null,
  attributionSource: "USER_PIN",
};

const onDose = (slot: Date, takenAt: Date): NamedTakeBinding => ({
  canonicalSlot: slot,
  attributionSource: pinSource(slot, takenAt),
});

/**
 * A dose record of Apple Health beside several plans counted from the last dose.
 * The band knows only the day-wide slot at the last take: the copy of the first
 * plan's tablet landed there, on no plan's time, and the second plan's dose was
 * no longer asked for. Always a pin, so that no reader binds it by the clock.
 */
async function bindRecordAmongPlans(
  input: NamedTake,
): Promise<NamedTakeBinding> {
  const { userId, medicationId, takenAt, namedSlot: named } = input;
  if (
    named &&
    named.getTime() !== takenAt.getTime() &&
    isWithinReach(named, takenAt)
  ) {
    const rows = await findSlotRows(prisma, userId, medicationId, named);
    const slot =
      rows.length > 0 ? named : await openDoseOfOwnPlan({ ...input, named });
    if (slot) return onDose(slot, takenAt);
  }
  const among = await takeAmongPlans(input);
  if (among?.kind === "repeat") {
    return onDose(among.row.scheduledFor, takenAt);
  }
  return among?.kind === "dose"
    ? onDose(among.at, takenAt)
    : { ...EXTRA_DOSE, heldByAnotherDose: true };
}

const givesOwnTime = ({ namedSlot, takenAt }: NamedTake) =>
  namedSlot?.getTime() === takenAt.getTime();

/**
 * The app gives the take's own time when it names no dose. Beside another plan,
 * or one for as needed, a slot within a minute of it is the take before it.
 */
async function namesOnlyItself(input: NamedTake): Promise<boolean> {
  return (
    !input.external &&
    !input.pinned &&
    givesOwnTime(input) &&
    ((await hasSeveralPlans(input)) || (await isTakenAsNeeded(input)))
  );
}

/** A take no name places. With one plan it is the band's. */
async function bindByClock(
  input: NamedTake,
  byBand: NamedTakeBinding,
): Promise<NamedTakeBinding> {
  const bound = await bindToNearestDose(input, byBand);
  const slot = bound.canonicalSlot;
  const isNamed = input.namedSlot && !givesOwnTime(input);
  return slot &&
    !isNamed &&
    !input.external &&
    (await isAsNeededBeside({ ...input, slot }))
    ? { ...EXTRA_DOSE, heldByAnotherDose: true }
    : bound;
}

async function bindToNearestDose(
  input: NamedTake,
  byBand: NamedTakeBinding,
): Promise<NamedTakeBinding> {
  const among = input.external ? null : await takeAmongPlans(input);
  switch (among?.kind) {
    case undefined:
      return byBand;
    case "repeat":
      // On the slot of that take the write answers "already taken".
      return {
        canonicalSlot: among.row.scheduledFor,
        attributionSource: "AUTO",
      };
    case "dose":
      return {
        canonicalSlot: among.at,
        attributionSource: among.isSlot
          ? "AUTO"
          : pinSource(among.at, input.takenAt),
      };
    case "window":
      return { canonicalSlot: among.slot, attributionSource: "AUTO" };
    case "extra":
      return EXTRA_DOSE;
  }
}

/** The take controls offer a dose up to six hours ahead (`take-rule.ts`). */
function isWithinReach(slot: Date, takenAt: Date): boolean {
  const ahead = slot.getTime() - takenAt.getTime();
  return ahead <= NEAR_SLOT_CEILING_MINUTES * 60_000;
}

/**
 * A take that names a dose too far ahead of it to count for. It is still not
 * the dose the band finds taken already: it is stored, as an extra one.
 */
async function bindBesideHeld(
  input: NamedTake,
  byBand: NamedTakeBinding,
): Promise<NamedTakeBinding> {
  const { userId, medicationId, bandSlot } = input;
  if (input.external || bandSlot === null) return byBand;
  const rows = await findSlotRows(prisma, userId, medicationId, bandSlot);
  return rows.some(holdsTake) ? EXTRA_DOSE : byBand;
}

/**
 * A name the plan has no slot for. The open dose of a plan counted from the
 * last one is such a name: the clock would put the take on another dose, one
 * that is held already or the open one of a second plan.
 */
async function bindOpenRollingDose(
  input: NamedTake,
  named: Date,
  byBand: NamedTakeBinding,
): Promise<NamedTakeBinding> {
  const { userId, medicationId, userTz, takenAt } = input;
  const open =
    input.external || named.getTime() === takenAt.getTime()
      ? null
      : await resolveForcedSlotBandForWrite({
          userId,
          medicationId,
          userTz,
          slotInstant: named,
          includeOpenRollingOccurrence: true,
        });
  if (!open) return bindDoseOfOwnPlan(input, named, byBand);
  // On no slot of its own yet, the take will be the slot. With several such
  // plans it stands on the dose it names, which says what plan it is for.
  if (input.bandSlot === null && !(await hasSeveralRollingPlans(input))) {
    return byBand;
  }
  return namedSlotCountsForTake(open, takenAt) ||
    isWithinReach(open.at, takenAt)
    ? onDose(open.at, takenAt)
    : bindBesideHeld(input, byBand);
}

/**
 * A take of another plan moves the open dose for every reader, but the dose the
 * person names is still open for its own plan (`own-rolling-dose.ts`).
 */
async function bindDoseOfOwnPlan(
  input: NamedTake,
  named: Date,
  byBand: NamedTakeBinding,
): Promise<NamedTakeBinding> {
  const own =
    input.external || named.getTime() === input.takenAt.getTime()
      ? null
      : await openDoseOfOwnPlan({ ...input, named });
  return own && isWithinReach(own, input.takenAt)
    ? onDose(own, input.takenAt)
    : bindByClock(input, byBand);
}

/** Whether the medication has several plans counted from the last dose. */
export async function hasSeveralRollingPlans({
  userId,
  medicationId,
}: Pick<NamedTake, "userId" | "medicationId">): Promise<boolean> {
  const plans = await prisma.medicationSchedule.count({
    where: {
      medicationId,
      medication: { userId },
      rollingIntervalDays: { gt: 0 },
      scheduleType: { not: "PRN" },
    },
  });
  return plans > 1;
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
  if (!isWithinReach(pin, takenAt)) return null;
  const band = await resolveForcedSlotBandForWrite({
    ...medication,
    slotInstant: pin,
    includeOpenRollingOccurrence: true,
  });
  return band?.at ?? openDoseOfOwnPlan({ ...medication, takenAt, named: pin });
}
