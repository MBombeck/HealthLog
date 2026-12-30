/**
 * v1.15.20 — supply-runway estimate for the medication detail Übersicht.
 *
 * Pure helpers that turn the schedule snapshot the detail GET already
 * carries into an approximate doses-per-day figure, so the Übersicht tab
 * can render "lasts about N more days" from the inventory remaining-doses
 * count without a new endpoint. The estimate is deliberately coarse
 * (calendar months ≈ 30 days) — the copy says "about" and the Bestand tab
 * stays the authoritative per-item readout.
 */

import { hasUnknownContents } from "@/lib/medications/inventory/unknown-contents";
import { parseScheduleRecurrence } from "@/lib/medication-schedule";
import { floorWhole } from "@/lib/medications/units-per-dose";

/** The schedule fields the runway estimate reads. */
export interface RunwaySchedule {
  windowStart: string;
  daysOfWeek: string | null;
  timesOfDay?: string[];
  rrule?: string | null;
  rollingIntervalDays?: number | null;
  /**
   * v1.37.19 (#219 parity) — per-slot units override as a plain number
   * (the wire shape). `null`/`undefined` inherits the medication-level
   * `unitsPerDose`, exactly like the consumption path's resolver.
   */
  unitsPerDose?: number | null;
  /**
   * Schedule type. PRN consumes nothing on a cadence; CYCLIC consumes only
   * in its "on" weeks, so its rate is scaled by on / (on + off).
   */
  scheduleType?: "SCHEDULED" | "PRN" | "CYCLIC" | string | null;
  cyclicOnWeeks?: number | null;
  cyclicOffWeeks?: number | null;
}

/** A positive integer RRULE part (`INTERVAL=3`), or `fallback`. */
function rrulePositiveInt(
  rrule: string,
  key: string,
  fallback: number,
): number {
  const m = new RegExp(`(?:^|;)${key}=(\\d+)(?:;|$)`, "i").exec(rrule);
  const n = m ? Number(m[1]) : NaN;
  return Number.isInteger(n) && n >= 1 ? n : fallback;
}

/** How many comma-separated values an RRULE list part carries, or 0. */
function rruleListCount(rrule: string, key: string): number {
  const m = new RegExp(`(?:^|;)${key}=([^;]+)`, "i").exec(rrule);
  return m ? m[1].split(",").filter((v) => v.trim() !== "").length : 0;
}

/** The raw values of an RRULE list part (`BYDAY=1MO,FR` → `1MO`, `FR`). */
function rruleList(rrule: string, key: string): string[] {
  const m = new RegExp(`(?:^|;)${key}=([^;]+)`, "i").exec(rrule);
  return m ? m[1].split(",").filter((v) => v.trim() !== "") : [];
}

/**
 * Occurrences one period of a monthly or yearly rule holds, with the period
 * `periodDays` long. `BYSETPOS` picks that many of the candidates. A
 * `BYDAY` entry with an ordinal (`1MO`, `-1FR`) is one day of the period;
 * one without (`MO`) is every such weekday in it, about `periodDays / 7`.
 * Counting `FREQ=MONTHLY;BYDAY=MO` as one dose a month made a Monday
 * medication's supply read four times longer than it lasts.
 */
function occurrencesPerPeriod(
  rrule: string,
  periodDays: number,
  fallback: number,
): number {
  const setPos = rruleListCount(rrule, "BYSETPOS");
  if (setPos > 0) return setPos;
  const monthDays = rruleListCount(rrule, "BYMONTHDAY");
  if (monthDays > 0) return monthDays;
  const byDay = rruleList(rrule, "BYDAY");
  if (byDay.length === 0) return fallback;
  let count = 0;
  for (const entry of byDay) {
    count += /^[+-]?\d/.test(entry.trim()) ? 1 : periodDays / 7;
  }
  return count;
}

/**
 * Approximate doses per day for ONE schedule: times-of-day count, scaled
 * down by the cadence (rolling interval, weekly day picks + interval
 * weeks, monthly/yearly RRULEs).
 */
function scheduleDailyDoseCount(s: RunwaySchedule): number {
  if (s.scheduleType === "PRN") return 0;
  const rate = cadenceDailyDoseCount(s);
  if (s.scheduleType === "CYCLIC") {
    // Doses fall only in the "on" weeks of the cycle.
    const on = s.cyclicOnWeeks ?? 0;
    const off = s.cyclicOffWeeks ?? 0;
    if (on > 0 && off > 0) return (rate * on) / (on + off);
  }
  return rate;
}

function cadenceDailyDoseCount(s: RunwaySchedule): number {
  const times =
    s.timesOfDay && s.timesOfDay.length > 0 ? s.timesOfDay.length : 1;
  if (typeof s.rollingIntervalDays === "number" && s.rollingIntervalDays >= 1) {
    return times / s.rollingIntervalDays;
  }
  const rrule = s.rrule ?? "";
  // INTERVAL stretches every calendar frequency: FREQ=MONTHLY;INTERVAL=3 is
  // one dose a quarter, not one a month.
  const interval = rrulePositiveInt(rrule, "INTERVAL", 1);
  if (/FREQ=DAILY/i.test(rrule)) {
    return times / interval;
  }
  if (/FREQ=MONTHLY/i.test(rrule)) {
    const perMonth = occurrencesPerPeriod(rrule, 30, 1);
    return (times * perMonth) / (30 * interval);
  }
  if (/FREQ=YEARLY/i.test(rrule)) {
    // Within each BYMONTH month (or the year, without one), the day parts
    // count as they would for a monthly rule.
    const months = rruleListCount(rrule, "BYMONTH");
    const perYear =
      months > 0
        ? months * occurrencesPerPeriod(rrule, 30, 1)
        : occurrencesPerPeriod(rrule, 365, 1);
    return (times * perYear) / (365 * interval);
  }
  // FREQ=WEEKLY;BYDAY=…;INTERVAL=… is the modern weekly encoding (the
  // create path stores the cadence on the rrule and leaves daysOfWeek
  // empty). Honour the BYDAY pick count and the week INTERVAL: a
  // once-weekly injection is one dose per 7 days, a bi-weekly one per
  // 14. Without this branch a weekly rrule fell through to the legacy
  // daysOfWeek fallback below with daysPerWeek=7, over-estimating the
  // rate ~7× (≈14× bi-weekly) and firing low-stock alerts far too early.
  if (/FREQ=WEEKLY/.test(rrule)) {
    const bydayCount = Math.max(1, rruleListCount(rrule, "BYDAY"));
    return (times * bydayCount) / (7 * interval);
  }
  const { daysOfWeek, intervalWeeks } = parseScheduleRecurrence(s.daysOfWeek);
  const daysPerWeek = daysOfWeek.length > 0 ? daysOfWeek.length : 7;
  const weeks = intervalWeeks >= 1 ? intervalWeeks : 1;
  return (times * daysPerWeek) / (7 * weeks);
}

/**
 * Approximate doses per day across every schedule.
 */
export function estimateDailyDoseCount(schedules: RunwaySchedule[]): number {
  let perDay = 0;
  for (const s of schedules) {
    perDay += scheduleDailyDoseCount(s);
  }
  return perDay;
}

/**
 * v1.37.19 (#219 parity) — approximate inventory UNITS consumed per day,
 * honouring each slot's own `unitsPerDose` where set. The pre-fix figure
 * multiplied the dose rate by the medication-level units alone, which
 * over- or under-stated the burn rate for any medication whose slots
 * carry different doses (a whole tablet in the morning, a half at noon).
 */
export function estimateDailyUnitsCount(
  schedules: RunwaySchedule[],
  medicationUnitsPerDose: number,
): number {
  const fallback = medicationUnitsPerDose > 0 ? medicationUnitsPerDose : 1;
  let perDayUnits = 0;
  for (const s of schedules) {
    const perSlot =
      typeof s.unitsPerDose === "number" && s.unitsPerDose > 0
        ? s.unitsPerDose
        : fallback;
    perDayUnits += scheduleDailyDoseCount(s) * perSlot;
  }
  return perDayUnits;
}

/**
 * The schedule-weighted average units one dose consumes — the divisor that
 * turns a units pool into an honest doses-remaining figure for a
 * medication with per-slot doses. Falls back to the medication level when
 * no schedule derives a consumption rate.
 */
export function effectiveUnitsPerDose(
  schedules: RunwaySchedule[],
  medicationUnitsPerDose: number,
): number {
  const fallback = medicationUnitsPerDose > 0 ? medicationUnitsPerDose : 1;
  const perDay = estimateDailyDoseCount(schedules);
  if (perDay <= 0) return fallback;
  const perDayUnits = estimateDailyUnitsCount(
    schedules,
    medicationUnitsPerDose,
  );
  return perDayUnits > 0 ? perDayUnits / perDay : fallback;
}

/**
 * The one runway rule: whole days a count of whole doses covers under the
 * cadence, or `null` when no schedule consumes on a cadence. An exhausted
 * supply with a consuming schedule is honestly 0 days. The card, the iOS
 * wire, the low-stock reminder, the GLP-1 read and the Coach snapshot all
 * reach this function, so a reminder never fires without its card line.
 */
export function runwayDaysFromDoses(
  dosesRemaining: number,
  schedules: RunwaySchedule[],
): number | null {
  const perDay = estimateDailyDoseCount(schedules);
  if (perDay <= 0) return null;
  if (!(dosesRemaining > 0)) return 0;
  return floorWhole(dosesRemaining / perDay);
}

/**
 * Whole days a UNITS pool covers: whole doses first (a 0.4-unit remainder
 * is not a dose), then the cadence through `runwayDaysFromDoses`. `null`
 * when no consuming schedule exists.
 */
export function estimateUnitsRunwayDays(
  unitsRemaining: number,
  schedules: RunwaySchedule[],
  medicationUnitsPerDose: number,
): number | null {
  const doses = floorWhole(
    Math.max(0, unitsRemaining) /
      effectiveUnitsPerDose(schedules, medicationUnitsPerDose),
  );
  return runwayDaysFromDoses(doses, schedules);
}

/**
 * A pen medication's supply in whole doses and the runway they cover. The
 * usable items (ACTIVE or IN_USE with units left) pool their units over the
 * slot-aware units per dose; a ledger-only account (the pre-item delta
 * writer) counts pens times doses per pen. Items win whenever any exist;
 * `null` with neither. The GLP-1 read and the Coach snapshot count from it.
 */
export function penSupply(
  med: {
    inventoryItems: ReadonlyArray<{
      state: string;
      unitsTotal: unknown;
      unitsRemaining: unknown;
    }>;
    inventoryEvents: ReadonlyArray<{ delta: number }>;
    dosesPerUnit: number | null;
    unitsPerDose: unknown;
  },
  schedules: RunwaySchedule[],
): {
  pensRemaining: number;
  dosesRemaining: number;
  runwayDays: number | null;
} | null {
  let pensRemaining: number;
  let dosesRemaining: number;
  if (med.inventoryItems.some(hasUnknownContents)) return null;
  if (med.inventoryItems.length > 0) {
    const usable = med.inventoryItems.filter(
      (item) =>
        (item.state === "ACTIVE" || item.state === "IN_USE") &&
        Number(item.unitsRemaining) > 0,
    );
    const units = usable.reduce(
      (s, item) => s + Number(item.unitsRemaining),
      0,
    );
    pensRemaining = usable.length;
    dosesRemaining = floorWhole(
      units / effectiveUnitsPerDose(schedules, Number(med.unitsPerDose)),
    );
  } else if (med.dosesPerUnit && med.inventoryEvents.length > 0) {
    const pens = med.inventoryEvents.reduce((s, ev) => s + ev.delta, 0);
    pensRemaining = Math.max(0, pens);
    dosesRemaining = pensRemaining * med.dosesPerUnit;
  } else {
    return null;
  }
  return {
    pensRemaining,
    dosesRemaining,
    runwayDays: runwayDaysFromDoses(dosesRemaining, schedules),
  };
}

/**
 * Whole days the remaining supply covers, or `null` when no estimate is
 * possible (no supply, no consuming schedule). The client fallback for a
 * stale payload; an exhausted supply reads as no estimate here because the
 * callers show no line for it.
 */
export function estimateRunwayDays(
  dosesRemaining: number,
  schedules: RunwaySchedule[],
): number | null {
  if (dosesRemaining <= 0) return null;
  return runwayDaysFromDoses(dosesRemaining, schedules);
}

/**
 * v1.17.0 — one dose-interval in whole days for a cadence: the inverse
 * of the daily-dose rate, rounded up. ≈1 for a daily med, ≈7 for a
 * weekly injection, ≈30 for a monthly RRULE. Returns `null` for a
 * schedule with no derivable consumption (as-needed / empty).
 */
export function cadenceIntervalDays(
  schedules: RunwaySchedule[],
): number | null {
  const perDay = estimateDailyDoseCount(schedules);
  if (perDay <= 0) return null;
  return Math.ceil(1 / perDay);
}

/**
 * v1.17.0 — reorder-lead-aware low-stock trigger threshold in days.
 *
 * The bare `lowStockRunwayDays` floor fired the alert only when the
 * runway dropped below it; for a sparse cadence (a weekly injection's
 * 7-day floor ≈ one dose-interval) that warning landed with ~1 dose
 * left — too late to reorder. The effective trigger widens the floor to
 * cover the reorder lead PLUS one dose-interval:
 *
 *   trigger = max(lowStockRunwayDays, leadDays + cadenceIntervalDays)
 *
 * so the alert lands before the LAST dose for any cadence. Because the
 * result is `max(...)` over the user's own floor, it NEVER shrinks
 * anyone's current threshold — only widens it when the lead + cadence
 * demand more headroom. A schedule with no derivable cadence falls back
 * to the bare floor (it has no runway anyway, so it never fires).
 */
export function lowStockTriggerDays(input: {
  lowStockRunwayDays: number;
  leadDays: number;
  schedules: RunwaySchedule[];
}): number {
  const interval = cadenceIntervalDays(input.schedules);
  if (interval === null) return input.lowStockRunwayDays;
  return Math.max(input.lowStockRunwayDays, input.leadDays + interval);
}

/**
 * The runway a medication card shows as "Vorrat: ≈ N Tage", or null for no
 * line. The line is for a supply that is being tracked: `stockDosesRemaining`
 * is null when no container was ever recorded, and zero when the recorded
 * ones are used up or expired and nobody entered the next. Neither is a
 * countdown anyone is following, so neither shows a line; "≈ 0 days" on a
 * medication taken every day said the opposite of what was true. The
 * low-stock reminder is the server's and is not decided here. The server's
 * slot-aware `runwayDays` wins; the client estimate is the stale-payload
 * fallback. The
 * line shows only at a runway at or under the reorder-lead-aware trigger
 * (`lowStockTriggerDays`); a `lowStockRunwayDays` of null is the alert
 * switched off. As-needed has no runway.
 */
export function cardLowStockRunwayDays(input: {
  asNeeded?: boolean;
  stockDosesRemaining?: number | null;
  runwayDays?: number | null;
  schedules: RunwaySchedule[];
  reorderLeadDays?: number | null;
  /** The thresholds read; null or undefined while it has not answered. */
  thresholds:
    | { lowStockRunwayDays: number | null; reorderLeadDays?: number }
    | null
    | undefined;
}): number | null {
  if (
    input.asNeeded ||
    input.stockDosesRemaining == null ||
    input.stockDosesRemaining <= 0
  ) {
    return null;
  }
  const floor =
    input.thresholds == null ? 7 : input.thresholds.lowStockRunwayDays;
  if (floor === null) return null;
  const runway =
    input.runwayDays !== undefined
      ? input.runwayDays
      : estimateRunwayDays(input.stockDosesRemaining, input.schedules);
  if (runway === null) return null;
  const leadDays =
    input.reorderLeadDays != null
      ? input.reorderLeadDays
      : (input.thresholds?.reorderLeadDays ?? 10);
  const trigger = lowStockTriggerDays({
    lowStockRunwayDays: floor,
    leadDays,
    schedules: input.schedules,
  });
  return runway <= trigger ? runway : null;
}

/** v1.17.0 — informational vs actionable low-stock presentation state. */
export type LowStockState = "running_low" | "last_dose";

/**
 * v1.17.0 — classify a runway against its cadence + trigger for the
 * card / push copy. Returns `null` when the supply is comfortably above
 * the trigger (no notice). `"last_dose"` when the runway is down to one
 * dose-interval (informational — about to take the final dose);
 * `"running_low"` otherwise within the trigger (actionable — reorder
 * now). `last_dose` wins when both apply so the final-dose case reads
 * as the calmer, more specific line.
 */
export function classifyLowStockState(input: {
  runwayDays: number;
  triggerDays: number;
  schedules: RunwaySchedule[];
}): LowStockState | null {
  if (input.runwayDays > input.triggerDays) return null;
  const interval = cadenceIntervalDays(input.schedules);
  if (interval !== null && input.runwayDays <= interval) return "last_dose";
  return "running_low";
}

/** A calendar date as a UTC-midnight `Date` — the copy renders day-only. */
function addDaysUtc(base: Date, days: number): Date {
  const d = new Date(base);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

/**
 * v1.17.0 — the two concrete dates the low-stock copy surfaces:
 *   runsOutOn = today + runwayDays  (supply depletes)
 *   reorderBy = runsOutOn − leadDays (order by this date to avoid a gap)
 * Both are clamped to never precede `today` (a deep low-stock state can
 * push `reorderBy` into the past — surface today instead of a past date).
 */
export function supplyRunwayDates(input: {
  today: Date;
  runwayDays: number;
  leadDays: number;
}): { runsOutOn: Date; reorderBy: Date } {
  const runsOutOn = addDaysUtc(input.today, Math.max(0, input.runwayDays));
  const reorderRaw = addDaysUtc(runsOutOn, -input.leadDays);
  const reorderBy =
    reorderRaw < input.today ? new Date(input.today) : reorderRaw;
  return { runsOutOn, reorderBy };
}
