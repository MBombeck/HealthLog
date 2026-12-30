/**
 * The medication card's dose, read from the server-resolved open dose
 * (`complianceDisplay.currentDose`, see `./resolve.ts`). The card no longer
 * derives windows in the browser: the server names the slot and its three
 * instants, the card only compares them with the clock so a dose fetched a
 * few minutes ago still turns due, overdue or missed on time.
 *
 *   - `due`     -> pill `in_window`, showing the dose window;
 *   - `overdue` -> pill `late`, and `very_late` past the midpoint between the
 *                  end of the on-time window and the miss cutoff, naming
 *                  the slot's time instead of the closed window;
 *   - anything else -> no pill (the card body states missed / taken itself).
 *
 * While the compliance block is still loading there is no dose and no pill;
 * the card shows the list's next-due line meanwhile.
 *
 * Client-safe: no server imports. Instants may arrive as ISO strings (JSON).
 */
import type { SlotDose } from "@/lib/medications/slot-dose-text";
import { wallClockInTz } from "@/lib/tz/wall-clock";

import { openDoseStateAt, type DoseState } from "./resolve";
import {
  asksBeforeRecording,
  pastOrComing,
  takeReach,
  type TakeBinding,
} from "./take-rule";
import { doseStateFromWire } from "./terms";

type Instant = Date | string | null;

/** The take-window tier a card pill shows, null for none. */
export type MedicationWindowStatus = "in_window" | "late" | "very_late" | null;

export interface ResolvedDoseWire {
  state: string | null;
  /** The slot the resolved dose is about (`currentDose.targetAt`). */
  targetAt?: Instant;
  /** With `state: taken`: taken after the on-time window. */
  takenLate?: boolean;
  dueAt: Instant;
  overdueSince: Instant;
  missedAfter: Instant;
  /** The most recent past dose still open (`currentDose.pastOpenAt`). */
  pastOpenAt?: Instant;
  /** The amount of the dose at `targetAt` (`currentDose.slotDose`). */
  slotDose?: SlotDose | null;
}

export interface DosePill {
  status: Exclude<MedicationWindowStatus, null>;
  windowStart: string;
  windowEnd: string;
  /** The amount of the open dose. */
  slotDose?: SlotDose | null;
}

function ms(value: Instant | undefined): number | null {
  if (value == null) return null;
  const t = typeof value === "string" ? Date.parse(value) : value.getTime();
  return Number.isFinite(t) ? t : null;
}

function hhmm(t: number, tz: string): string {
  const p = wallClockInTz(new Date(t), tz);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

const OPEN = new Set(["upcoming", "due", "overdue"]);

/**
 * The resolved dose's state at `now`, in the resolver's own vocabulary
 * (`DoseState`). A dose that records nothing (`upcoming`, `due`, `overdue`
 * on the wire) moves along its own instants through the resolver's ladder
 * (`openDoseStateAt`), so the card and the server cannot disagree about a
 * boundary; a recorded or missed one keeps the server's state. Null for no
 * dose or an unknown state.
 */
export function liveDoseState(
  dose: ResolvedDoseWire | null | undefined,
  now: Date,
): DoseState | null {
  if (!dose || dose.state == null) return null;
  const resolved = doseStateFromWire(dose.state, dose.takenLate === true);
  if (!OPEN.has(dose.state)) return resolved;
  const dueAt = ms(dose.dueAt);
  const overdueSince = ms(dose.overdueSince);
  const missedAfter = ms(dose.missedAfter);
  if (dueAt === null || overdueSince === null || missedAfter === null) {
    return resolved;
  }
  return openDoseStateAt(
    {
      dueAt: new Date(dueAt),
      overdueSince: new Date(overdueSince),
      missedAfter: new Date(missedAfter),
    },
    now,
  );
}

/** The card's pill for the resolved open dose, or null for no pill. */
export function cardWindowPill(
  dose: ResolvedDoseWire | null | undefined,
  now: Date,
  tz: string,
): DosePill | null {
  const state = liveDoseState(dose, now);
  if (!dose || (state !== "due" && state !== "overdue")) return null;
  const dueAt = ms(dose.dueAt);
  const overdueSince = ms(dose.overdueSince);
  const missedAfter = ms(dose.missedAfter);
  if (dueAt === null || overdueSince === null || missedAfter === null) {
    return null;
  }
  const window = {
    windowStart: hhmm(dueAt, tz),
    windowEnd: hhmm(overdueSince, tz),
    slotDose: dose.slotDose,
  };
  if (state === "due") return { status: "in_window", ...window };
  // Past its window an overdue dose names its own time ("Overdue — 08:00"),
  // not the window that has closed: one time, so a 12 h clock fits the row.
  const slot = ms(dose.targetAt);
  const veryLateFrom = overdueSince + (missedAfter - overdueSince) / 2;
  return {
    status: now.getTime() >= veryLateFrom ? "very_late" : "late",
    ...(slot === null
      ? window
      : {
          windowStart: hhmm(slot, tz),
          windowEnd: hhmm(slot, tz),
          slotDose: dose.slotDose,
        }),
  };
}

/**
 * The slot the card shows, and the one "take all due" records: the resolved dose's slot
 * while it is due, overdue or missed (a late take still counts for it), else
 * the list's next due slot. Null for a medication with neither (as needed).
 * The card's own buttons may record another dose ({@link cardTakeSlot}).
 */
export function cardDisplayedSlot(
  dose: ResolvedDoseWire | null | undefined,
  nextDueAt: string | null | undefined,
  now: Date,
): Date | null {
  const state = liveDoseState(dose, now);
  const target = ms(dose?.targetAt);
  if (
    target !== null &&
    (state === "due" || state === "overdue" || state === "missed")
  ) {
    return new Date(target);
  }
  const next = ms(nextDueAt ?? null);
  return next === null ? null : new Date(next);
}

/**
 * The slot a take records and how the take binds to it by the one take rule
 * (`./take-rule`). An early take is not marked: the control reads "Take" as
 * for a due dose, and the toast after the tap names the dose it counted for.
 */
export interface TakeSlot {
  at: Date;
  /**
   * `slot` and `pinned` count the take for `at`; `extra` files it as an
   * extra dose, which the control says before the tap.
   */
  binding: TakeBinding;
  /**
   * Set when `at` is not the dose the card shows: the control then says its
   * time before the tap.
   */
  named?: true;
  /**
   * Set when the medication was taken a moment ago and `at` is still far off
   * (`asksBeforeRecording`): the control opens the intake form.
   */
  asks?: true;
}

/** A take or skip label, with the dose's time when the card shows another. */
export function slotLabel(
  label: string,
  slot: TakeSlot | null | undefined,
  formatTime: (at: Date) => string,
): string {
  return slot?.named ? `${label} (${formatTime(slot.at)})` : label;
}

/**
 * The dose the take and skip buttons record, and what a take now does for it.
 * The most recent past dose still open comes first, its window closed or not;
 * a coming one wins only when it is at most an hour ahead and nearer
 * (`pastOrComing`). With none behind it is the dose the card shows. A dose
 * behind the take, or one whose window is open, counts by its named slot; a
 * pending one is measured by the take rule, so a tap at noon on an evening
 * dose never says "Take" and files an extra dose. Null without a slot.
 * `medication` is the list row or the single read.
 */
export function cardTakeSlot(
  dose: ResolvedDoseWire | null | undefined,
  medication: { nextDueAt?: string | null; lastTakenAt?: string | null },
  now: Date,
): TakeSlot | null {
  const { nextDueAt, lastTakenAt } = medication;
  const shown = cardDisplayedSlot(dose, nextDueAt, now);
  const target = ms(dose?.targetAt);
  const state = liveDoseState(dose, now);
  const openAt =
    state === "due" || state === "overdue" || state === "missed"
      ? target
      : null;
  const t = now.getTime();
  const past = [ms(dose?.pastOpenAt), openAt].filter(
    (at): at is number => at !== null && at <= t,
  );
  const coming = [openAt, ms(nextDueAt)].filter(
    (at): at is number => at !== null && at > t,
  );
  let at = shown?.getTime() ?? null;
  if (past.length > 0) {
    const last = Math.max(...past);
    const next = Math.min(...coming);
    at =
      coming.length > 0 &&
      pastOrComing(new Date(last), new Date(next), now) === "coming"
        ? next
        : last;
  }
  if (at === null) return null;
  const slot = new Date(at);
  const taken = ms(lastTakenAt);
  return {
    at: slot,
    binding:
      at === openAt || past.includes(at) ? "slot" : pendingBinding(slot, now),
    ...(at !== shown?.getTime() && { named: true as const }),
    ...(taken !== null &&
      asksBeforeRecording(slot, new Date(taken), now) && {
        asks: true as const,
      }),
  };
}

/**
 * A take now on a slot that has not opened. The server does not bind a named
 * slot that lies ahead of the take, so within the near ceiling the take is
 * pinned to it (`forceSlotInstant`): it then counts for exactly the slot the
 * button names, and still reads on time when it falls inside the band's
 * early grace. Past the ceiling it is an extra dose.
 */
function pendingBinding(at: Date, now: Date): TakeBinding {
  return takeReach((at.getTime() - now.getTime()) / 60_000) === "extra"
    ? "extra"
    : "pinned";
}
