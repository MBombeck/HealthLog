/**
 * Which scheduled dose a logged intake counts for, said before it is saved.
 *
 * The three ways to log an intake used to ask this three ways: one form had
 * a "Schedule slot" picker, one asked "Attribute to this slot?" after the
 * save, one did not ask at all. The one intake form now reads the answer off
 * the chosen time and says it in words under the fields ("Counts for the
 * 08:00 dose"), and the write carries it:
 *
 *   - a take within the on-time half-window of a slot counts for it
 *     (`scheduledFor`, the server's canonical slot upsert);
 *   - a take further off counts for it too, late however long after a dose of
 *     its day and early up to six hours before, unless the person switches
 *     that off (`forceSlotInstant`);
 *   - anything else, or a day without an open slot, is an extra dose
 *     outside the schedule (no slot);
 *   - a skip always names the slot it skips, chosen the same way.
 *
 * Which slot that is follows the server's rule for a take that names none
 * (`nearest-open-slot.ts`) and the medication card's button: see
 * `slotForTake`.
 *
 * A dose of an earlier day that is still open counts too, when no dose of the
 * chosen time is nearer: the weekly injection due yesterday.
 *
 * The slots come from the server's dose ledger around the chosen day
 * (`openSlotsOf`), never from the schedule on the client: a weekly
 * medication's off day, an interval week that does not fall due and a rolling
 * cadence's gap have no slot there, and a slot already taken or skipped is
 * not offered again. The forced slot the server accepts
 * (`resolveForcedSlotForWrite`) is exactly a ledger slot instant.
 *
 * Pure.
 */

import type { SlotDose } from "@/lib/medications/slot-dose-text";
import {
  NEAR_SLOT_CEILING_MINUTES,
  ON_TIME_MINUTES,
  takeFields,
  takeReach,
  type TakeReach,
} from "@/lib/medications/dose-state/take-rule";

/** A ledger row as `GET /api/medications/[id]/dose-history` sends it. */
export interface DayLedgerRow {
  kind: "slot" | "ad_hoc";
  at: string;
  timeOfDay: string | null;
  state?: string | null;
  /** The last instant the dose can be taken; missed from there on. */
  missedAfter?: string;
  /** The amount the slot is for; null when it is not known. */
  slotDose?: SlotDose | null;
}

/** What the form reads of a day's ledger. */
export interface DayLedger {
  rows: readonly DayLedgerRow[];
  /**
   * The day's slots from before the medication was added that no dose
   * answers. The ledger leaves them out of `rows`, a dose can fill them.
   */
  earlierSlots?: ReadonlyArray<
    Pick<DayLedgerRow, "at" | "missedAfter" | "slotDose"> & {
      timeOfDay: string;
    }
  >;
  /** When the medication was added; sent beside `earlierSlots`. */
  addedAt?: string;
  /** The doses a take can still answer, from whatever day; also in `rows`. */
  openDoses?: ReadonlyArray<
    Pick<DayLedgerRow, "at" | "missedAfter" | "slotDose"> & {
      timeOfDay: string;
    }
  >;
}

/** A slot the chosen day really has: its `HH:mm` label and its instant. */
export interface DaySlot {
  slotHm: string;
  instant: Date;
  /**
   * Counts only when no other dose is in reach: from before the medication was
   * added, for a take from after it, or last evening's dose once missed.
   */
  standsBehind?: true;
  /** Still open at the chosen time, on whatever day. */
  isOpen?: true;
  /** On fixed days, beside a plan counted from the last dose. */
  isFixedBesideRolling?: true;
  /** The amount the slot is for, when the ledger knows it. */
  slotDose?: SlotDose;
}

/** A local day, `[dayStart, dayEnd)`. */
export interface LocalDay {
  dayStart: Date;
  dayEnd: Date;
}

const REACH_MS = NEAR_SLOT_CEILING_MINUTES * 60_000;

/**
 * What a form reads for a take on `day`: the day and the reach of the take
 * rule on either side. A pill swallowed at 00:10 answers the 23:30 dose of the
 * evening before, one at 23:50 the midnight dose of the day after (#2279).
 */
export function takeWindow(day: LocalDay): { from: Date; to: Date } {
  return {
    from: new Date(day.dayStart.getTime() - REACH_MS),
    to: new Date(day.dayEnd.getTime() + REACH_MS),
  };
}

/**
 * The slots of a ledger a dose taken on `day` can still count for: slot rows
 * of the day and within reach of it (`takeWindow`), minus those already taken
 * or skipped, plus the unanswered ones from before the medication was added,
 * sorted.
 */
export function openSlotsOf(
  ledger: DayLedger,
  day: LocalDay,
  takenAt?: string,
): DaySlot[] {
  const { from, to } = takeWindow(day);
  const slots: DaySlot[] = [];
  const taken = takenAt ? new Date(takenAt).getTime() : NaN;
  // Logged for a time before the medication was added, they are like any other.
  const behind =
    !takenAt ||
    !ledger.addedAt ||
    !(new Date(takenAt) < new Date(ledger.addedAt));
  const earlier = (ledger.earlierSlots ?? []).map((slot) => ({
    ...slot,
    kind: "slot" as const,
    state: null,
    ...(behind && { standsBehind: true as const }),
  }));
  const open = new Map(
    (ledger.openDoses ?? [])
      .filter(
        ({ missedAfter }) =>
          !takenAt || !missedAfter || taken <= new Date(missedAfter).getTime(),
      )
      .map((dose) => [new Date(dose.at).getTime(), dose]),
  );
  const rows: (DayLedgerRow & Pick<DaySlot, "standsBehind">)[] = [
    ...ledger.rows,
    ...earlier,
  ];
  const listed = new Set(rows.map((row) => new Date(row.at).getTime()));
  for (const [at, dose] of open) {
    if (!listed.has(at)) rows.push({ ...dose, kind: "slot", state: null });
  }
  for (const row of rows) {
    if (row.kind !== "slot" || !row.timeOfDay) continue;
    if (row.state === "taken" || row.state === "skipped") continue;
    const instant = new Date(row.at);
    const ms = instant.getTime();
    if (Number.isNaN(ms)) continue;
    const isOpen = open.has(ms);
    if ((ms < from.getTime() && !isOpen) || ms > to.getTime()) continue;
    const standsBehind =
      row.standsBehind ||
      // Its `state` says how it stands now, not at the chosen time.
      (instant < day.dayStart &&
        row.missedAfter !== undefined &&
        taken > new Date(row.missedAfter).getTime());
    slots.push({
      slotHm: row.timeOfDay,
      instant,
      ...(standsBehind && { standsBehind: true }),
      ...(isOpen && { isOpen: true }),
      ...(row.slotDose && { slotDose: row.slotDose }),
    });
  }
  return slots.sort((a, b) => a.instant.getTime() - b.instant.getTime());
}

/**
 * The slots a dose at `takenAt` may name: every one of its own day, one of an
 * earlier day while it is still open, and one of a neighbouring day only within
 * the rule's reach. A skip has no reach of its own, so without this it would
 * answer last night's dose at noon.
 */
export function slotsForTake(
  slots: readonly DaySlot[],
  day: LocalDay,
  takenAt: string,
): DaySlot[] {
  const taken = new Date(takenAt).getTime();
  return slots.filter(
    ({ instant, isOpen }) =>
      (instant >= day.dayStart && instant < day.dayEnd) ||
      (isOpen && instant.getTime() <= taken) ||
      Math.abs(instant.getTime() - taken) <= REACH_MS,
  );
}

/**
 * How far ahead a dose on fixed days goes before one already due, beside a
 * plan counted from the last dose: two hours, as on the server
 * (`take-among-plans.ts`). At 06:30 the daily 08:00 tablet is meant, not the
 * weekly injection due yesterday.
 */
const FIXED_AHEAD_MINUTES = 120;

/** Marks the slots of the plans on fixed days, where both kinds stand. */
export function markFixedSlots(
  slots: DaySlot[],
  schedules: ReadonlyArray<{
    timesOfDay?: readonly string[];
    rollingIntervalDays?: number | null;
  }>,
): DaySlot[] {
  const rolling = schedules.filter((s) => s.rollingIntervalDays != null);
  if (rolling.length === 0 || rolling.length === schedules.length) return slots;
  const times = new Set(rolling.flatMap((s) => s.timesOfDay ?? []));
  return slots.map((slot) =>
    times.has(slot.slotHm) ? slot : { ...slot, isFixedBesideRolling: true },
  );
}

export interface SlotForTake {
  slotHm: string;
  instant: Date;
  gapMinutes: number;
  /** The take lies before the slot. */
  early: boolean;
  slotDose?: SlotDose;
}

/**
 * The open slot a dose at the chosen time answers, or null. The most recent
 * one behind it comes first, however late: a take at 14:30 with 08:00 open and
 * 18:00 to come is the morning dose, though 18:00 is nearer. A coming one goes
 * before it only when it is at most an hour ahead and nearer, two hours for a
 * dose on fixed days beside a plan counted from the last one.
 *
 * After the medication was added, its doses from before stand behind the
 * regular ones: nobody was asked for them, so at 16:05 the 18:00 dose is
 * meant, not 08:00. Last evening's dose does too once it is missed: at 05:00
 * the 07:00 dose is meant. With no other dose in reach they count after all.
 */
export function slotForTake(
  takenAt: string,
  slots: readonly DaySlot[],
): SlotForTake | null {
  const taken = new Date(takenAt).getTime();
  if (Number.isNaN(taken)) return null;
  const regular = meantSlot(
    taken,
    slots.filter((s) => !s.standsBehind),
  );
  if (classifyTake(regular) !== "extra") return regular;
  return (
    meantSlot(
      taken,
      slots.filter((s) => s.standsBehind),
    ) ?? regular
  );
}

/** A slot with its distance from the take. */
function measured(
  taken: number,
  { slotHm, instant, slotDose }: DaySlot,
): SlotForTake {
  const ahead = (instant.getTime() - taken) / 60_000;
  return {
    slotHm,
    instant,
    gapMinutes: Math.abs(ahead),
    early: ahead > 0,
    ...(slotDose && { slotDose }),
  };
}

function meantSlot(
  taken: number,
  slots: readonly DaySlot[],
): SlotForTake | null {
  let past: SlotForTake | null = null;
  let next: SlotForTake | null = null;
  let reach: number = ON_TIME_MINUTES;
  for (const daySlot of slots) {
    const slot = measured(taken, daySlot);
    const { gapMinutes } = slot;
    if (slot.early) {
      if (next && gapMinutes >= next.gapMinutes) continue;
      next = slot;
      reach = daySlot.isFixedBesideRolling
        ? FIXED_AHEAD_MINUTES
        : ON_TIME_MINUTES;
    } else if (!past || gapMinutes < past.gapMinutes) past = slot;
  }
  if (!past || !next) return past ?? next;
  return next.gapMinutes <= reach && next.gapMinutes < past.gapMinutes
    ? next
    : past;
}

/**
 * How a take sits against its slot. Ahead of it the shared reach applies
 * (`@/lib/medications/dose-state/take-rule`); behind it the take is that dose,
 * however late, as on the server.
 */
export function classifyTake(slot: SlotForTake | null): TakeReach {
  if (!slot) return "extra";
  const reach = takeReach(slot.gapMinutes);
  return reach === "extra" && !slot.early ? "near" : reach;
}

export type SlotAttribution =
  | { kind: "slot"; slot: SlotForTake }
  /** Near, outside the on-time window: pinned, `early` before the slot. */
  | { kind: "late"; slot: SlotForTake; early: boolean }
  | { kind: "extra"; nearSlot: SlotForTake | null }
  | { kind: "skip"; slot: SlotForTake }
  | { kind: "none" };

/**
 * What the form will record. `countNear` is the person's switch for a take
 * near, but outside, a slot's on-time window (default on).
 */
export function attributeIntake(input: {
  /** The chosen time as an instant (ISO). */
  takenAt: string;
  slots: readonly DaySlot[];
  skipped: boolean;
  countNear: boolean;
  /** The dose the form was opened from: it is meant, not the nearest one. */
  chosen?: DaySlot | null;
}): SlotAttribution {
  const { takenAt, chosen } = input;
  const slot = chosen
    ? measured(new Date(takenAt).getTime(), chosen)
    : slotForTake(takenAt, input.slots);
  const how = classifyTake(slot);
  // A dose out of reach is not skipped either: 10:20 answers no 21:15 dose,
  // unless the person came from that very dose.
  if (input.skipped) {
    return slot && (chosen || how !== "extra")
      ? { kind: "skip", slot }
      : { kind: "none" };
  }
  if (!slot || how === "extra") return { kind: "extra", nearSlot: null };
  if (how === "exact") return { kind: "slot", slot };
  return input.countNear
    ? { kind: "late", slot, early: slot.early }
    : { kind: "extra", nearSlot: slot };
}

/**
 * The slot fields of the intake POST for an attribution. An extra dose says
 * so (`extraDose`): left unnamed, the server would bind a take within reach
 * of a slot to it, and the form would have said "extra dose" for nothing.
 *
 * `countsAnyTake`: the one plan is counted from the last dose. Its open dose is
 * named as a tap on it does. The server takes no pin for one after a skip, and
 * the take would be refused.
 */
export function slotFieldsOf(
  attribution: SlotAttribution,
  countsAnyTake = false,
): {
  scheduledFor?: string;
  forceSlotInstant?: string;
  extraDose?: true;
} {
  switch (attribution.kind) {
    case "slot":
    case "skip":
      return takeFields("slot", attribution.slot.instant);
    case "late":
      return takeFields(
        countsAnyTake ? "slot" : "pinned",
        attribution.slot.instant,
      );
    case "extra":
      return takeFields("extra", new Date(0));
    default:
      return {};
  }
}
