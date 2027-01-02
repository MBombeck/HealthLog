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
 * one is near (`bindTakenDose`, `repeatsHeldRollingDose`).
 *
 * The bulk route bound by the band alone, so the same take answered a slot on
 * one route and an extra dose on the other, and two doses whose windows
 * overlap went to whichever anchor sat nearer, not to the one the person
 * tapped.
 */
import type {
  IntakeTakenVia,
  MedicationIntakeEvent,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { SlotBand } from "@/lib/medications/scheduling/attribution";
import {
  dateNearest,
  daysBetween,
  isBetweenDates,
  isLaterDateOf,
} from "@/lib/medications/scheduling/counted-dates";
import { clockAt } from "@/lib/medications/scheduling/planned-doses";
import {
  NEAR_SLOT_CEILING_MINUTES,
  ON_TIME_MINUTES,
} from "@/lib/medications/dose-state/take-rule";
import { DOSE_WINDOW_DEFAULTS } from "@/lib/medications/scheduling/dose-window-defaults";
import {
  holdsAnswer,
  holdsTake,
} from "@/lib/medications/scheduling/holds-take";
import { underTimeNow } from "@/lib/medications/scheduling/name-under-time-now";
import { resolveNewTake } from "@/lib/medications/scheduling/nearest-open-slot";
import { pinSource } from "@/lib/medications/scheduling/pin-conflict";
import { isExtra } from "@/lib/medications/scheduling/rows-before-change";
import { namesRemovedDose } from "@/lib/medications/scheduling/removed-doses";
import {
  loadRollingAnchors,
  openDoseOfEachPlan,
} from "@/lib/medications/scheduling/rolling-anchor";
import {
  REPEAT_WINDOW_MS,
  doseSource,
  isTakenAsNeeded,
  takeAmongPlans,
} from "@/lib/medications/scheduling/take-among-plans";
import {
  doseMovedAhead,
  slotOfTakeBeforeChange,
} from "@/lib/medications/scheduling/take-before-change";
import { takeBeforeMove } from "@/lib/medications/scheduling/take-before-move";
import {
  findSlotRows,
  loadAttributeMedication,
  resolveForcedSlotBandForWrite,
  resolveForcedSlotForWrite,
} from "@/lib/medications/scheduling/slot-upsert";
import { buildCanonicalSchedule } from "@/lib/medications/scheduling/worker-helpers";
import { userDayKey } from "@/lib/tz/format";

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
export async function bindNamedTake(
  sent: NamedTake,
): Promise<NamedTakeBinding> {
  const input = await underTimeNow(sent);
  const same = await sameTakeOnItsSlot(input);
  if (same) return { canonicalSlot: same, attributionSource: "AUTO" };
  const bound = await bindToSlot(input);
  if (input.external) return bound;
  // Whatever the plan and the clock make of it, a name whose slot holds a take
  // is that take. On the slot itself the write finds it.
  const name = input.namedSlot;
  if (name && name.getTime() !== bound.canonicalSlot?.getTime()) {
    const answered = await bindTakenDose(
      input,
      name,
      await rollingIntervalMs(input.userId, input.medicationId),
    );
    if (answered?.canonicalSlot) return answered;
  }
  if (!bound.canonicalSlot) {
    const { namedSlot, takenAt } = input;
    const isUnnamed = !namedSlot || +namedSlot === +takenAt;
    const take = { ...input, named: isUnnamed ? undefined : namedSlot };
    const moved = bound.heldByAnotherDose
      ? null
      : ((await slotOfTakeBeforeChange(take)) ?? (await doseMovedAhead(take)));
    return moved
      ? { canonicalSlot: moved, attributionSource: pinSource(moved, takenAt) }
      : bound;
  }
  const taken = await takeBeforeMove({
    userId: input.userId,
    medicationId: input.medicationId,
    slot: bound.canonicalSlot,
  });
  // On the slot of that take the write answers "already taken".
  return taken
    ? { canonicalSlot: taken.scheduledFor, attributionSource: "AUTO" }
    : bound;
}

interface NamedTake {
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
  /**
   * Where a take comes from that goes by the open doses when it names none
   * (`nearest-open-slot.ts`). Left out, the caller asks for them itself.
   */
  takenVia?: IntakeTakenVia;
}

/**
 * The slot of the take recorded for this very instant, when a phone knows the
 * dose only by that time. A change of plan moves the take onto a slot of the
 * new one (`plan-handover.ts`), and the repeat still waiting was stored beside
 * it. Two doses taken as needed in one moment are two.
 */
async function sameTakeOnItsSlot(input: NamedTake): Promise<Date | null> {
  const { userId, medicationId, takenAt, namedSlot } = input;
  if (
    input.external ||
    input.pinned ||
    namedSlot?.getTime() !== takenAt.getTime()
  ) {
    return null;
  }
  const row = await prisma.medicationIntakeEvent.findFirst({
    where: {
      userId,
      medicationId,
      deletedAt: null,
      takenAt,
      scheduledFor: { not: takenAt },
      attributionSource: "USER_PIN",
    },
    orderBy: { id: "asc" },
  });
  return row && holdsTake(row) && !(await isTakenAsNeeded(userId, medicationId))
    ? row.scheduledFor
    : null;
}

async function bindToSlot(input: NamedTake): Promise<NamedTakeBinding> {
  const byBand: NamedTakeBinding = {
    canonicalSlot: input.bandSlot,
    attributionSource: "AUTO",
  };
  if (input.namedSlot === undefined) return bindByClock(input, byBand);
  // The usual case: the band already put the take on the slot it names. No
  // second read of the schedule (the bulk route runs this per entry).
  if (input.bandSlot?.getTime() === input.namedSlot.getTime()) return byBand;
  // Its own moment names no dose. Looked up as a slot it was the injection
  // taken a minute before, and the tablet was stored on that one.
  if (
    !input.pinned &&
    !input.external &&
    input.namedSlot.getTime() === input.takenAt.getTime()
  ) {
    return bindByClock(input, byBand);
  }
  const band = await resolveForcedSlotBandForWrite({
    userId: input.userId,
    medicationId: input.medicationId,
    userTz: input.userTz,
    slotInstant: input.namedSlot,
    asOf: input.takenAt,
  });
  // Asked first: a dose taken at the very minute it was due is a slot of the
  // plan and holds a take at once. Its row can stand on the named instant,
  // seconds beside the plan's slot, so both are asked.
  const rhythm = await rollingIntervalMs(input.userId, input.medicationId);
  const taken =
    rhythm === null
      ? null
      : ((band && (await bindTakenDose(input, band.at, rhythm))) ??
        (await bindTakenDose(input, input.namedSlot, rhythm)));
  if (taken) return taken;
  const ofItsDay = rhythm === null ? null : await takeOfNamedDay(input);
  if (ofItsDay) {
    // Hours apart they are two times of taking: yesterday's dose at night, and
    // today's in the morning, which was answered "already taken" and lost.
    // On its own date, a second phone that sends it finds it there.
    const { row, isSameDose } = ofItsDay;
    const isRepeat =
      isSameDose ||
      Math.abs(+row.takenAt! - +input.takenAt) <= REPEAT_WINDOW_MS;
    const slot = isRepeat ? row.scheduledFor : input.namedSlot;
    return {
      canonicalSlot: slot,
      attributionSource: isRepeat ? "AUTO" : pinSource(slot, input.takenAt),
    };
  }
  if (band === null) return bindOpenRollingDose(input, input.namedSlot, byBand);
  // The open dose of a plan counted from the last take is answered however
  // early: the next one is counted from this take.
  if (
    !namedSlotCountsForTake(band, input.takenAt) &&
    (input.external ||
      (!isWithinReach(band.at, input.takenAt) &&
        !(await namesOpenRollingDose({ ...input, named: band.at }))))
  ) {
    return bindBesideHeld(input, byBand);
  }
  if (band.at.getTime() === input.bandSlot?.getTime()) return byBand;
  return {
    canonicalSlot: band.at,
    attributionSource: pinSource(band.at, input.takenAt),
  };
}

/**
 * A released pin on the take's own instant: no reader binds it to the open
 * dose whose window reaches back to it, so that dose keeps asking.
 */
const EXTRA_DOSE: NamedTakeBinding = {
  canonicalSlot: null,
  attributionSource: "USER_PIN",
};

/** A take no name places. With one plan it is the band's. */
async function bindByClock(
  input: NamedTake,
  byBand: NamedTakeBinding,
): Promise<NamedTakeBinding> {
  const among = input.external ? null : await takeAmongPlans(input);
  switch (among?.kind) {
    case undefined:
      return bindToOpenDose(input, byBand);
    case "repeat":
      // On the slot of that take the write answers "already taken".
      return {
        canonicalSlot: among.row.scheduledFor,
        attributionSource: "AUTO",
      };
    case "dose":
      return {
        canonicalSlot: among.at,
        attributionSource: doseSource(among, input),
      };
    case "window":
      return {
        canonicalSlot: among.slot,
        attributionSource: among.slot
          ? doseSource({ at: among.slot, isSlot: true }, input)
          : "AUTO",
      };
    case "extra":
      return EXTRA_DOSE;
  }
}

/**
 * With one rhythm: the open dose the take is for, as on the page. By the window
 * alone 08:00 taken at 12:30 was an extra dose in the app and in Telegram, and
 * 08:00 was reminded on.
 */
async function bindToOpenDose(
  input: NamedTake,
  byBand: NamedTakeBinding,
): Promise<NamedTakeBinding> {
  const { takenVia, namedSlot, takenAt } = input;
  const isUnnamed = !namedSlot || namedSlot.getTime() === takenAt.getTime();
  const found =
    takenVia && isUnnamed && !input.external
      ? await resolveNewTake({ ...input, takenVia })
      : null;
  if (found?.kind === "slot") {
    const { slot, attributionSource } = found;
    return { canonicalSlot: slot, attributionSource };
  }
  if (found?.kind === "alreadyTaken") {
    return { ...byBand, canonicalSlot: found.row.scheduledFor };
  }
  return found?.kind === "adHoc" && found.extra
    ? EXTRA_DOSE
    : (await isHeldByEarlierTake(input))
      ? EXTRA_DOSE
      : byBand;
}

/**
 * Whether the band's slot holds a take this one does not repeat: a second
 * tablet three hours after the first was answered "already taken" and stored
 * nowhere.
 */
async function isHeldByEarlierTake(input: NamedTake): Promise<boolean> {
  const { userId, medicationId, bandSlot, takenAt } = input;
  if (input.external || bandSlot === null) return false;
  const rows = await findSlotRows(prisma, userId, medicationId, bandSlot);
  const held = rows.find(holdsTake)?.takenAt;
  return held ? Math.abs(+held - +takenAt) > REPEAT_WINDOW_MS : false;
}

/** The take controls offer a dose up to six hours ahead (`take-rule.ts`). */
function isWithinReach(slot: Date, takenAt: Date): boolean {
  const ahead = slot.getTime() - takenAt.getTime();
  return ahead <= NEAR_SLOT_CEILING_MINUTES * 60_000;
}

/**
 * A take that names a dose too far ahead of it to count for. It is still not
 * the dose the band finds taken or skipped already: it is stored, as an extra
 * one.
 */
async function bindBesideHeld(
  input: NamedTake,
  byBand: NamedTakeBinding,
): Promise<NamedTakeBinding> {
  const { userId, medicationId, bandSlot } = input;
  if (input.external || bandSlot === null) return byBand;
  const rows = await findSlotRows(prisma, userId, medicationId, bandSlot);
  return rows.some(holdsAnswer) ? EXTRA_DOSE : byBand;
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
          asOf: takenAt,
          includeOpenRollingOccurrence: true,
        });
  if (!open && (input.pinned || (await namesPassedDate(input, named)))) {
    // Pinned, {@link pinnedOpenRollingDose} found it, due before the plan changed.
    return {
      canonicalSlot: named,
      attributionSource: pinSource(named, takenAt),
    };
  }
  const since = open ? null : await openDoseOfLaterDate(input, named);
  if (since) {
    return {
      canonicalSlot: since.at,
      attributionSource: pinSource(since.at, takenAt),
    };
  }
  if (!open) {
    const bound = await bindByClock(input, byBand);
    if (!(await isRemovedDose(input, named))) return bound;
    return (await isAnotherDose(input, named, bound.canonicalSlot))
      ? EXTRA_DOSE
      : bindBesideHeld({ ...input, bandSlot: bound.canonicalSlot }, bound);
  }
  return namedSlotCountsForTake(open, takenAt) ||
    isWithinReach(open.at, takenAt)
    ? {
        canonicalSlot: open.at,
        attributionSource: pinSource(open.at, takenAt),
      }
    : bindBesideHeld(input, byBand);
}

/**
 * The dose a plan counted from the last one still asks for, when the take names
 * a later date of it: the phone shows today's, and the dose open since days ago
 * is the one taken.
 */
export async function openDoseOfLaterDate(
  input: Omit<NamedTake, "bandSlot" | "namedSlot">,
  named: Date,
): Promise<{ at: Date; days: number } | null> {
  const { takenAt, userTz } = input;
  if (input.external) return null;
  const all = await openCountedDosesOf(input);
  const doses = all.filter(
    (dose) =>
      (!dose.since || takenAt > dose.since) &&
      ((isLaterDateOf(dose, named, userTz) &&
        (isWithinReach(named, takenAt) ||
          +dateNearest(dose, takenAt, userTz) === +named)) ||
        (all.length === 1 &&
          named <= takenAt &&
          clockAt(named, userTz) === clockAt(dose.at, userTz) &&
          isBetweenDates(dose, named, userTz))),
  );
  return doses.length === 1 ? doses[0]! : null;
}

/**
 * The row of the take a plan counted from the last dose stands at, when the
 * name is that plan's dose of the same day. Taken on the 4th, the dose open
 * since the 1st is held there; sent again with the 4th as its name it was
 * stored a second time.
 */
async function takeOfNamedDay(
  input: NamedTake,
): Promise<{ row: MedicationIntakeEvent; isSameDose: boolean } | null> {
  const { userId, medicationId, userTz, namedSlot } = input;
  if (input.external || !namedSlot) return null;
  const loaded = await loadAttributeMedication({ ...input, client: prisma });
  const clock = clockAt(namedSlot, userTz);
  const plans = loaded?.medication.schedules ?? [];
  // The tablet of a plan on fixed days at the same time is another dose.
  if (plans.some((p) => !p.rollingIntervalDays && p.timesOfDay.includes(clock)))
    return null;
  const day = userDayKey(namedSlot, userTz);
  const lines = await openCountedDosesOf(input);
  const line = lines.find(
    ({ at, since }) =>
      since !== null &&
      clockAt(at, userTz) === clock &&
      (userDayKey(since, userTz) === day ||
        (lines.length === 1 && namedSlot <= since)),
  );
  if (!line?.since) return null;
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: { userId, medicationId, deletedAt: null, takenAt: line.since },
    orderBy: { id: "asc" },
  });
  // Two plans taken in one moment: the row of this one is at its time of day.
  const row =
    rows.length === 1
      ? rows[0]!
      : rows.find((r) => clockAt(r.scheduledFor, userTz) === clock);
  if (!row || !holdsTake(row) || isExtra(row) || row.scheduledFor >= namedSlot)
    return null;
  const isSameDose = isBetweenDates(
    { at: row.scheduledFor, days: line.days },
    namedSlot,
    userTz,
  );
  return isSameDose || userDayKey(line.since, userTz) === day
    ? { row, isSameDose }
    : null;
}

/**
 * Whether a dose taken off the medication is clearly not the one the clock
 * finds: the weekly dose of a removed plan answered the evening tablet of a day
 * later.
 */
async function isAnotherDose(
  input: NamedTake,
  named: Date,
  slot: Date | null,
): Promise<boolean> {
  if (!slot || Math.abs(slot.getTime() - named.getTime()) <= DAY_MS / 2) {
    return false;
  }
  const band = await resolveForcedSlotBandForWrite({
    ...input,
    slotInstant: slot,
    includeOpenRollingOccurrence: true,
  });
  return !band || named < band.earlyStart || named > band.overdueEnd;
}

/**
 * Whether the name is a date a plan counted from the last dose went past: missed,
 * and a later one answered since. The answer is that date's, a take as well as a
 * skip. By the clock it went to a dose of another plan. Every way in asks here.
 */
export async function namesPassedDate(
  input: Omit<NamedTake, "bandSlot" | "namedSlot">,
  named: Date,
): Promise<boolean> {
  const { userTz, takenAt } = input;
  if (input.external || named >= takenAt) return false;
  const clock = clockAt(named, userTz);
  const loaded = await loadAttributeMedication({
    ...input,
    client: prisma,
    asOf: takenAt,
  });
  const { schedules = [], rollingPlans } = loaded?.medication ?? {};
  // The tablet of a plan on fixed days at the same time is another dose.
  if (
    schedules.some(
      (p) => !p.rollingIntervalDays && p.timesOfDay.includes(clock),
    )
  ) {
    return false;
  }
  return (await openCountedDosesOf(input)).some(
    ({ id, at, days, since }) =>
      named < at &&
      !isAt(named)({ at }) &&
      clockAt(at, userTz) === clock &&
      [at, ...(since ? [since] : []), ...(rollingPlans?.get(id)?.takes ?? [])]
        .map((date) => daysBetween(named, date, userTz))
        .some((apart) => apart % days === 0),
  );
}

/** A dose taken off the medication was none of those recorded already. */
async function isRemovedDose(input: NamedTake, named: Date): Promise<boolean> {
  if (input.external || named.getTime() === input.takenAt.getTime()) {
    return false;
  }
  const loaded = await loadAttributeMedication({ ...input, client: prisma });
  if (!loaded) return false;
  const { schedules, scheduleRevisions, oneShot } = loaded.medication;
  return namesRemovedDose(
    {
      schedules: schedules.map(buildCanonicalSchedule),
      revisions: scheduleRevisions ?? [],
      oneShot,
      timeZone: input.userTz,
    },
    named,
  );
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
 * A take that names a dose is that dose, whatever its own time says: with a
 * take on record for it, it is that one once more. Asked of the stored rows, not
 * of the plan: one counted from the last take does not know the time of a dose
 * taken early any more. Null when no take stands there.
 *
 * Every named take comes through here: by `scheduledFor` and by its row in
 * {@link bindNamedTake}, pinned or from a reminder in {@link slotOfPin}.
 */
async function bindTakenDose(
  input: {
    userId: string;
    medicationId: string;
    takenAt: Date;
    pinned?: boolean;
    external?: boolean;
  },
  named: Date,
  intervalMs: number | null,
): Promise<NamedTakeBinding | null> {
  const { userId, medicationId, takenAt } = input;
  // A take that gives its own moment as its slot names no dose, and two of them
  // on one minute (two Apple Health records) are two takes. It is the dose of
  // that time only where a take from another time stands on it.
  const isOwnMoment = !input.pinned && +named === +takenAt;
  if (isOwnMoment && input.external) return null;
  const rows = await findSlotRows(prisma, userId, medicationId, named);
  const heldAt = rows.find(holdsTake)?.takenAt;
  if (isOwnMoment && (!heldAt || +heldAt === +named)) return null;
  if (
    heldAt &&
    intervalMs !== null &&
    !repeatsHeldRollingDose(heldAt, takenAt, intervalMs)
  ) {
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
 * The slot a pin of a new take names, or null: one of the plan, or one that
 * holds a take. Taken early, the dose of a plan counted from the last one is no
 * slot of it any more, and the phone's queue still pins the same dose there.
 */
export async function slotOfPin(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  slotInstant: Date;
}): Promise<Date | null> {
  const slot = await resolveForcedSlotForWrite(input);
  if (slot) return slot;
  const { userId, medicationId, slotInstant } = input;
  const rows = await findSlotRows(prisma, userId, medicationId, slotInstant);
  return rows.some((row) => holdsTake(row) && +row.takenAt! !== +slotInstant)
    ? slotInstant
    : null;
}

/**
 * The open dose of a plan counted from the last take that a pin names, or
 * null. It is no slot of the plan yet (the take will be), so the pin cannot
 * hold it to one; it means what a tap on that dose means. The take controls pin
 * a dose up to six hours ahead (`take-rule.ts`), further ahead stays refused.
 * Beside another plan it counts however early: the next one is counted from the
 * take. A dose after the open one stays refused.
 */
export async function pinnedOpenRollingDose(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  takenAt: Date;
  pin: Date;
}): Promise<Date | null> {
  const { pin, takenAt, ...medication } = input;
  const band = await resolveForcedSlotBandForWrite({
    ...medication,
    slotInstant: pin,
    asOf: takenAt,
    includeOpenRollingOccurrence: true,
  });
  const doses = await openRollingDosesOf(input);
  // Due before the plan's time was changed, it is no slot of the plan now.
  if (!band) {
    const due = await openCountedDosesOf(input);
    return (
      due.filter(isAt(pin)).find(({ since }) => !since || takenAt > since)
        ?.at ?? ((await namesPassedDate(input, pin)) ? pin : null)
    );
  }
  if (doses.length === 0 && !isWithinReach(pin, takenAt)) return null;
  const open = doses.find(isAt(band.at));
  return open?.since && takenAt <= open.since ? null : band.at;
}

const isAt =
  (instant: Date) =>
  ({ at }: { at: Date }) =>
    Math.abs(at.getTime() - instant.getTime()) < 60_000;

/**
 * Whether the row at `named` is the open dose of a plan counted from the last
 * take that stands beside another plan. A take from before the one that plan
 * is counted from answers an older dose.
 */
export async function namesOpenRollingDose(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  takenAt: Date;
  named: Date;
}): Promise<boolean> {
  const { named, takenAt } = input;
  return (await openRollingDosesOf(input))
    .filter(isAt(named))
    .some(({ since }) => !since || takenAt > since);
}

/**
 * The open dose of every plan counted from its last one. Each plan that stood
 * beside another counts from its own takes, also once it is alone: read from
 * the last take of the medication, the noon dose was answered as taken by the
 * morning tablet of a plan removed since.
 */
export async function openCountedDosesOf(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  takenAt: Date;
}) {
  const { userId, medicationId, userTz } = input;
  const loaded = await loadAttributeMedication({
    userId,
    medicationId,
    userTz,
    client: prisma,
  });
  if (loaded?.medication.rollingPlans) return openRollingDosesOf(input);
  if (!loaded || loaded.medication.schedules.length !== 1) return [];
  const anchorOf = await loadRollingAnchors(prisma, {
    userId,
    userTz,
    medications: [loaded.medication],
    lastIntakeAt: () => loaded.lastIntakeAt,
  });
  return openDoseOfEachPlan(loaded.medication, userTz, () =>
    anchorOf(medicationId),
  );
}

/** The open doses of such plans, none for a medication with one plan. */
async function openRollingDosesOf(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  takenAt: Date;
}) {
  const loaded = await loadAttributeMedication({
    ...input,
    client: prisma,
    until: input.takenAt,
    asOf: input.takenAt,
  });
  const plans = loaded?.medication.rollingPlans;
  if (!loaded || !plans) return [];
  return openDoseOfEachPlan(
    loaded.medication,
    input.userTz,
    (id) => plans.get(id)?.anchor ?? null,
  );
}
