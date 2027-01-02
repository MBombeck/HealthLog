// Extracted from the former single-file `compliance.ts`. See `../compliance.ts`
// (the barrel) for the module map. Pure move — no logic changes.

import type { DoseHistoryRow } from "@/lib/medications/scheduling/dose-history";
import {
  buildExpectedLedger,
  openRollingDoses,
  type ExpectedLedger,
} from "@/lib/medications/scheduling/expected-ledger";
import { mixesRollingPlans } from "@/lib/medications/scheduling/rolling-plans";
import { userDayKey } from "@/lib/tz/resolver";
import type {
  ComplianceMedicationContext,
  ComplianceSchedule,
  IntakeEvent,
} from "./types";
import { intakeInstantsAtOrBefore, toScheduleRow } from "./adapters";
import { rollingPositionOf } from "./cycle";

/**
 * v1.15.18 — the unified compliance tally over the dose-history ledger.
 *
 * THE single source of the medication compliance %: a count over the rows of
 * the one dose ledger (`scheduling/expected-ledger.ts`), so the percentage
 * and the history view cannot contradict each other.
 *
 * The tally follows the adherence literature's TAKING-vs-TIMING split:
 *   - numerator (taken) = `taken_on_time` + `taken_late` — a late dose is
 *     still a taken dose; "late" is NOT collapsed into "missed";
 *   - denominator = taken + `missed`;
 *   - EXCLUDED from the denominator: `skipped` (deliberate user decision),
 *     `ad_hoc` (off-schedule top-up — no defensible slot), `upcoming` (the
 *     window hasn't opened), and ENTIRE PRN groups (`hasExpectedSlots:false`
 *     — PRN has no defensible denominator per the literature);
 *   - the rate is capped at 100% (extra doses never inflate it).
 *
 * The on-time / late split is surfaced separately so a caller can show both
 * the TAKING rate (the headline) and the TIMING quality.
 *
 * Pure / synchronous: the bands are minted from pre-fetched schedules +
 * intake instants; no DB access.
 */
export interface LedgerComplianceTally {
  /** Doses taken (on-time + late). The TAKING-adherence numerator. */
  taken: number;
  /** Of `taken`, the count inside the on-time band. */
  takenOnTime: number;
  /** Of `taken`, the count in the late tail (still counts as taken). */
  takenLate: number;
  /** Expected doses never acted on past their miss cutoff. */
  missed: number;
  /** Deliberate user skips — excluded from the denominator. */
  skipped: number;
  /** Off-schedule intakes (PRN groups + ad-hoc rows) — excluded. */
  adHoc: number;
  /** taken + missed (the rate denominator). */
  denominator: number;
  /** round(100 · taken / denominator), capped at 100. 100 on empty. */
  rate: number;
}

export function tallyComplianceFromLedger(
  events: IntakeEvent[],
  schedules: ComplianceSchedule[],
  ctx: ComplianceMedicationContext,
  from: Date,
  to: Date,
  now: Date,
): LedgerComplianceTally {
  return tallyLedgerRows(
    buildComplianceLedgerRows(events, schedules, ctx, from, to, now),
  );
}

/**
 * The dose ledger over `[from, to]` from pre-fetched rows: the slots that
 * were expected, each with what came of it, and the off-schedule takes
 * (`scheduling/expected-ledger.ts`). A caller that needs several trailing
 * windows builds it once over the widest one and tallies each window from the
 * same rows via {@link tallyLedgerRows}.
 */
export function buildComplianceLedgerRows(
  events: IntakeEvent[],
  schedules: ComplianceSchedule[],
  ctx: ComplianceMedicationContext,
  from: Date,
  to: Date,
  now: Date,
): DoseHistoryRow[] {
  if (schedules.length === 0) return [];
  return complianceLedger(events, schedules, ctx, from, to, now).rows;
}

function complianceLedger(
  events: IntakeEvent[],
  schedules: ComplianceSchedule[],
  ctx: ComplianceMedicationContext,
  from: Date,
  to: Date,
  now: Date,
): ExpectedLedger {
  return buildExpectedLedger({
    medicationId: "compliance-tally",
    plan: ctx,
    schedules: schedules.map((s, i) => toScheduleRow(s, `compliance-${i}`)),
    from,
    to,
    now,
    intakeInstants: intakeInstantsAtOrBefore(events, to),
    answers: events,
    // Past the doses skipped since the last take, like the list's next dose.
    rollingAnchor: rollingPositionOf(schedules, ctx, events),
    intakes: events.map((e) => ({
      scheduledFor: e.scheduledFor,
      takenAt: e.takenAt,
      skipped: e.skipped,
      autoMissed: e.autoMissed,
      // A pinned take binds by anchor and tallies as taken-late (slot
      // served, no on-time gain) instead of ad_hoc + missed.
      pinned: e.attributionSource === "USER_PIN",
    })),
  });
}

/**
 * Beside another plan the card asks the ledger, as the list does, which dose
 * is open and which is next: the slots of the coming days and the open doses
 * counted from the last one. None for any other medication: its cycle names
 * its one next dose.
 */
export function unansweredBesidePlans(
  events: IntakeEvent[],
  schedules: ComplianceSchedule[],
  ctx: ComplianceMedicationContext,
  now: Date,
): DoseHistoryRow[] {
  if (!mixesRollingPlans({ ...ctx, schedules })) return [];
  const day = 24 * 60 * 60 * 1000;
  const from = new Date(now.getTime() - 8 * day);
  const to = new Date(now.getTime() + 8 * day);
  const ledger = complianceLedger(events, schedules, ctx, from, to, now);
  const rolling = openRollingDoses(ledger, events).map(
    (band): DoseHistoryRow => ({
      kind: "slot",
      at: band.at,
      timeOfDay: band.timeOfDay,
      status: "upcoming",
      intake: null,
      band,
    }),
  );
  return [
    ...ledger.rows.filter((r) => r.kind === "slot" && r.status === "upcoming"),
    ...rolling,
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
}

/**
 * The dose counted from the last one that nobody answered in its window, as
 * the list names it (`expected-ledger.ts`); undefined without one.
 */
export function stillOpenDose(
  events: IntakeEvent[],
  schedules: ComplianceSchedule[],
  ctx: ComplianceMedicationContext,
  now: Date,
): DoseHistoryRow | undefined {
  if (!schedules.some((s) => s.rollingIntervalDays)) return undefined;
  const ledger = complianceLedger(events, schedules, ctx, now, now, now);
  return ledger
    .stillOpenRollingBands()
    .map((band): DoseHistoryRow => ({
      kind: "slot",
      at: band.at,
      timeOfDay: band.timeOfDay,
      status: "upcoming",
      intake: null,
      band,
    }))
    .sort((a, b) => a.at.getTime() - b.at.getTime())[0];
}

/**
 * Tally pre-built ledger rows into the {@link LedgerComplianceTally}
 * counters. When `window` is supplied only rows whose instant (`row.at`)
 * falls inside `[window.from, window.to]` (inclusive) are counted — that is
 * how a sub-window tally is carved out of a wider single-pass ledger. The
 * window-less call tallies every row, byte-identical to the historical
 * {@link tallyComplianceFromLedger} behaviour.
 */
export function tallyLedgerRows(
  rows: DoseHistoryRow[],
  window?: { from: Date; to: Date },
): LedgerComplianceTally {
  let takenOnTime = 0;
  let takenLate = 0;
  let missed = 0;
  let skipped = 0;
  let adHoc = 0;
  for (const row of rows) {
    if (window) {
      const t = row.at.getTime();
      if (t < window.from.getTime() || t > window.to.getTime()) continue;
    }
    switch (row.status) {
      case "taken_on_time":
        takenOnTime++;
        break;
      case "taken_late":
        takenLate++;
        break;
      case "missed":
        missed++;
        break;
      case "skipped":
        skipped++;
        break;
      case "ad_hoc":
        adHoc++;
        break;
      // `upcoming` slots are future / still-takeable → excluded from every
      // counter so a partial head-of-window day never pollutes the rate.
    }
  }

  const taken = takenOnTime + takenLate;
  const denominator = taken + missed;
  const rate =
    denominator > 0
      ? Math.min(100, Math.round((taken / denominator) * 100))
      : 100;

  return {
    taken,
    takenOnTime,
    takenLate,
    missed,
    skipped,
    adHoc,
    denominator,
    rate,
  };
}

/**
 * Widest trailing window the single-pass compliance ledger has to cover:
 * the top rung of {@link COMPLIANCE_WINDOW_LADDER} (365 days). Every
 * sub-window the per-medication compliance endpoint serves (7 / 30 /
 * cadence-scaled display rows / 90-day heatmap) is a suffix of it.
 */
export const COMPLIANCE_LEDGER_WINDOW_DAYS = 365;

/**
 * The ledger over the trailing {@link COMPLIANCE_LEDGER_WINDOW_DAYS} ending at
 * `now`: the one set of dose rows every per-medication compliance figure is
 * tallied from. A slot before the medication's creation stays in it only when
 * a recorded dose claims it (#1028).
 */
export function trailingComplianceLedger(
  events: IntakeEvent[],
  schedules: ComplianceSchedule[],
  ctx: ComplianceMedicationContext,
  now: Date,
): DoseHistoryRow[] {
  const from = new Date(
    now.getTime() - COMPLIANCE_LEDGER_WINDOW_DAYS * 24 * 60 * 60 * 1000,
  );
  return buildComplianceLedgerRows(events, schedules, ctx, from, now, now);
}

/**
 * The ledger row of one dose that lies ahead of `now`, minted by the same
 * band minter as every other slot: the medication's stored per-dose window,
 * its late tail capped at the next dose and its early reach capped at the
 * previous one. The trailing ledger stops at `now`, so a dose whose window
 * has opened but whose target time has not come (due from 11:30 for 12:00)
 * is not in it; reading that dose from the default band instead is how one
 * dose came to show two windows. `undefined` when the minter has no slot at
 * `at` (a rolling cadence's open occurrence, which it mints only once taken).
 */
export function forwardComplianceSlot(
  events: IntakeEvent[],
  schedules: ComplianceSchedule[],
  ctx: ComplianceMedicationContext,
  at: Date,
  now: Date,
): DoseHistoryRow | undefined {
  // Neighbours on both sides, so both caps apply: a day before, and the next
  // dose of a weekly cadence after.
  const DAY_MS = 24 * 60 * 60 * 1000;
  const rows = buildComplianceLedgerRows(
    events,
    schedules,
    ctx,
    new Date(at.getTime() - DAY_MS),
    new Date(at.getTime() + 8 * DAY_MS),
    now,
  );
  return rows.find(
    (row) => row.kind === "slot" && row.at.getTime() === at.getTime(),
  );
}

/**
 * The tally of the trailing `days` ending at `now`, carved out of
 * {@link trailingComplianceLedger}: the same rows, so the same window reads
 * the same rate on every surface.
 */
export function trailingComplianceTally(
  ledger: DoseHistoryRow[],
  days: number,
  now: Date,
): LedgerComplianceTally {
  return tallyLedgerRows(ledger, {
    from: new Date(now.getTime() - days * 24 * 60 * 60 * 1000),
    to: now,
  });
}

/**
 * One day of the cadence-aware compliance series: the day's compliance %
 * over the doses the schedule actually expected that day, plus the raw
 * taken / missed counts behind it.
 */
export interface DailyComplianceRate {
  /** The day's anchor instant (the first expected slot of the day). */
  date: Date;
  /** round(100 · taken / (taken + missed)), capped at 100. */
  rate: number;
  /** Doses taken (on-time + late) on the day. */
  taken: number;
  /** Expected doses never acted on past their miss cutoff, on the day. */
  missed: number;
}

/**
 * v1.18.0 — collapse unified dose-history ledger rows into a cadence-aware
 * per-day compliance series.
 *
 * Only days the schedule's cadence actually expected a dose produce a point:
 * the series is grouped over the ledger's scheduled `slot` rows, so an
 * off-cadence weekday (a weekly Monday-only med on a Tuesday) or an off-week
 * (the off-week of a bi-weekly schedule) emits no point at all and therefore
 * can never be read as a 0% "miss". Each day's rate uses the SAME
 * taken / (taken + missed) tally — and the SAME on-time-plus-late numerator,
 * skip / ad-hoc / upcoming exclusions — that {@link tallyLedgerRows} applies
 * to `compliance7` / `compliance30`, so the per-day series and the window
 * rates are computed from one ledger and cannot contradict each other.
 *
 * `ad_hoc` rows (off-schedule top-ups, no defensible slot) and `upcoming`
 * rows (the window hasn't opened) are dropped before grouping, exactly as the
 * window tally excludes them. A day whose only ledger rows are skips yields no
 * point (zero denominator) rather than a misleading 0%.
 *
 * Days are bucketed in the USER's timezone (`tz`). Passing the caller's real
 * zone keeps an evening dose on the local day it was actually due: a fixed
 * Berlin key filed a `20:00 America/Los_Angeles` dose (04:00 UTC next day)
 * into the following Berlin day, splitting one local day's two doses across
 * two buckets and skewing every per-day rate for non-Berlin users.
 */
export function dailyComplianceRatesFromLedger(
  ledgerRows: readonly DoseHistoryRow[],
  tz: string,
): DailyComplianceRate[] {
  const byDay = new Map<
    string,
    { taken: number; missed: number; date: Date }
  >();

  for (const row of ledgerRows) {
    // Only scheduled slots have a defensible denominator; ad-hoc top-ups are
    // excluded from the rate exactly as `tallyLedgerRows` excludes them.
    if (row.kind !== "slot") continue;
    const isTaken =
      row.status === "taken_on_time" || row.status === "taken_late";
    const isMissed = row.status === "missed";
    // `skipped` (deliberate) and `upcoming` (window not open) advance neither
    // counter — they never enter the day's denominator.
    if (!isTaken && !isMissed) continue;

    const dayKey = userDayKey(row.at, tz);
    const bucket = byDay.get(dayKey) ?? { taken: 0, missed: 0, date: row.at };
    if (isTaken) bucket.taken += 1;
    else bucket.missed += 1;
    // Keep the earliest slot instant of the day as the point's anchor.
    if (row.at.getTime() < bucket.date.getTime()) bucket.date = row.at;
    byDay.set(dayKey, bucket);
  }

  return Array.from(byDay.values())
    .sort((a, b) => a.date.getTime() - b.date.getTime())
    .map((day) => {
      const denom = day.taken + day.missed;
      return {
        date: day.date,
        rate:
          denom > 0
            ? Math.min(100, Math.round((day.taken / denom) * 100))
            : 100,
        taken: day.taken,
        missed: day.missed,
      };
    });
}
