/** The windows, the card's block and the bundle, tallied over the one ledger. */
import { resolveLedgerSlot } from "@/lib/medications/dose-state/resolve";
import type { DoseHistoryRow } from "@/lib/medications/scheduling/dose-history";
import { clockAt } from "@/lib/medications/scheduling/planned-doses";
import type {
  ComplianceMedicationContext,
  ComplianceResult,
  ComplianceSchedule,
  IntakeEvent,
} from "./types";
import {
  fieldShapeFamily,
  type CadenceFamily,
} from "@/lib/medications/scheduling/cadence-family";
import { currentDoseOf, type CurrentDose } from "./current-dose";
export type { CurrentDose } from "./current-dose";
import { COMPLIANCE_WINDOW_LADDER, MIN_STABLE_DOSES } from "./windows";
import {
  COMPLIANCE_LEDGER_WINDOW_DAYS,
  forwardComplianceSlot,
  stillOpenDose,
  trailingComplianceLedger,
  trailingComplianceTally,
  unansweredBesidePlans,
  type LedgerComplianceTally,
} from "./ledger";
import { buildCurrentCycle, type CurrentCycle } from "./cycle";
import { streaksFromLedger } from "./streaks";

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The family of an unminted dose: the plan counted from the last dose whose
 * time it stands at, which is the one that has them, else the first plan. A
 * weekly dose beside a daily one read missed after four hours.
 */
function cadenceFamilyAt(
  at: Date | null,
  schedules: ComplianceSchedule[],
  timeZone: string,
): CadenceFamily {
  const clock = at && clockAt(at, timeZone);
  const first =
    schedules.find(
      (s) =>
        s.rollingIntervalDays && (s.timesOfDay?.[0] ?? s.windowStart) === clock,
    ) ?? schedules.find((s) => s.scheduleType !== "PRN");
  return first ? fieldShapeFamily(first) : "daily";
}

/**
 * v1.8.6 — the compliance-display block returned alongside the existing
 * `compliance7` / `compliance30` fields (which iOS + the Health Score read
 * verbatim). The card always renders two percentage rows; the server picks
 * the two windows from the medication's cadence and computes each row's
 * rate over the chosen span. A dense med keeps `7` / `30`; a sparse med
 * steps both windows up so each row covers enough expected doses to be
 * meaningful.
 */

export interface ComplianceDisplay {
  shortDays: number;
  longDays: number;
  /** Realised expected dose count over the short window. */
  expectedShort: number;
  /** Realised expected dose count over the long window. */
  expectedLong: number;
  /** Echo of the density floor so a client can re-derive the rung. */
  minStableDoses: number;
  /**
   * Compliance percentage + counts + day-streak over the short window.
   * `taken` is the numerator the card renders next to the rate so two
   * identical percentages stay distinguishable and trustworthy; `expected`
   * is the rate denominator (taken + missed, EXCLUDING user skips) and
   * `missed` the count counting against the rate. The card can render
   * "26 / 30 · 87%" from `taken` / `expected`.
   */
  short: {
    rate: number;
    taken: number;
    expected: number;
    missed: number;
    /** Whether a decided dose stands behind `rate` (see `ComplianceResult`). */
    scored: boolean;
    streak: number;
  };
  /** Compliance percentage + counts over the long window. */
  long: {
    rate: number;
    taken: number;
    expected: number;
    missed: number;
    scored: boolean;
  };
  /**
   * v1.13.x Fix 4 — the open-cycle state, decoupled from the percentage
   * rows so a between-doses sparse med never renders a scary red number.
   */
  currentCycle: CurrentCycle;
  /**
   * v1.15.9 — the open cycle's per-dose {@link DoseStatus}, server-derived
   * so the card renders its state (green take-window, overdue / heavily-
   * overdue escalation) from one authority instead of re-deriving the window
   * math client-side. `status` is `upcoming` when no dose is open yet and
   * there is no projected next dose (PRN / paused / ended). `targetAt` is the
   * open dose's target instant (echo of `currentCycle.nextDueAt`).
   */
  currentDose: CurrentDose;
}

/**
 * Whether a medication expects any dose at all, and so has an adherence rate
 * worth showing.
 *
 * The ledger answers `rate: 100, totalExpected: 0` for a medication with no
 * schedule. That is arithmetically honest — nothing was
 * expected, so nothing was missed — and it is a lie on every surface that
 * reads the number as adherence. PRN is the obvious arm and every caller
 * already filtered it; the empty schedule on a NON-PRN medication is the arm
 * that got through, and it is reachable: `POST /api/medications` accepts
 * `schedules ?? []` on a scheduled medication. The doctor report has excluded
 * both arms since it was written, so the report never prints a fabricated
 * 100 %; the same reason applies to every other surface, so the two arms live
 * in one predicate rather than being re-derived at each call site. v1.39.1
 * adds the third arm: a medication whose intake tracking is off keeps its
 * schedule rows and still expects nothing.
 */
export function expectsDoses(medication: {
  asNeeded: boolean;
  /**
   * v1.39.1 (#1033) — intake tracking switched off keeps the schedule rows
   * as information but expects nothing from them. Required, not optional,
   * so a caller cannot reach the predicate without having read the flag.
   */
  trackIntake: boolean;
  schedules: readonly unknown[];
}): boolean {
  return (
    !medication.asNeeded &&
    medication.trackIntake !== false &&
    medication.schedules.length > 0
  );
}

type ComplianceWindowResult = Omit<ComplianceResult, "streak">;

function windowResult(tally: LedgerComplianceTally): ComplianceWindowResult {
  return {
    totalExpected: tally.taken + tally.skipped + tally.missed,
    taken: tally.taken,
    skipped: tally.skipped,
    missed: tally.missed,
    rate: tally.rate,
    scored: tally.taken + tally.missed > 0,
  };
}

/**
 * The report windows a client may ask the batched compliance read for
 * (`GET /api/medications/compliance?days=N`), beyond the 7 and 30 days every
 * payload carries. Each is a suffix of the 365-day ledger window, so all of
 * them are tallies over the rows the bundle already minted.
 */
export const COMPLIANCE_REPORT_DAYS = [30, 60, 90, 180, 365] as const;
export type ComplianceReportDays = (typeof COMPLIANCE_REPORT_DAYS)[number];

export interface MedicationComplianceBundle {
  compliance7: ComplianceResult;
  compliance30: ComplianceResult;
  /** One result per report window, keyed by its length in days. */
  reportWindows: Record<ComplianceReportDays, ComplianceResult>;
  complianceDisplay: ComplianceDisplay;
  /** Unified ledger rows over `[ledgerFrom, now]`, chronological. */
  ledgerRows: DoseHistoryRow[];
  /**
   * Lower bound of the mint window. Not clamped to the medication's
   * creation: the ledger drops pre-creation slots no recorded dose claims.
   */
  ledgerFrom: Date;
}

/**
 * Every block of the per-medication compliance response, from one ledger over
 * the trailing year. Each served window is a suffix of it, so a window is a
 * filter over `row.at` and the streak is one number for all of them.
 */
export function buildMedicationComplianceBundle(
  events: IntakeEvent[],
  schedules: ComplianceSchedule[],
  ctx: ComplianceMedicationContext,
  now: Date,
): MedicationComplianceBundle {
  const ledgerFrom = new Date(
    now.getTime() - COMPLIANCE_LEDGER_WINDOW_DAYS * ONE_DAY_MS,
  );
  const ledgerRows = trailingComplianceLedger(events, schedules, ctx, now);
  const expectedOver = (days: number): number => {
    const from = now.getTime() - days * ONE_DAY_MS;
    let count = 0;
    for (const row of ledgerRows) {
      if (row.kind !== "slot") continue;
      const t = row.at.getTime();
      if (t >= from && t <= now.getTime()) count++;
    }
    return count;
  };

  // The densest rung whose two windows both hold enough doses, else the
  // widest one.
  const [shortDays, longDays] =
    COMPLIANCE_WINDOW_LADDER.find((rung) =>
      rung.every((days) => expectedOver(days) >= MIN_STABLE_DOSES),
    ) ?? COMPLIANCE_WINDOW_LADDER[COMPLIANCE_WINDOW_LADDER.length - 1];
  const selection = {
    shortDays,
    longDays,
    expectedShort: expectedOver(shortDays),
    expectedLong: expectedOver(longDays),
  };

  let currentCycle = buildCurrentCycle(
    schedules,
    ctx,
    now,
    selection.expectedShort,
    events,
  );
  const streak = streaksFromLedger(
    ledgerRows,
    now,
    ctx.timeZone,
    currentCycle.nextDueAt,
  ).current;
  const resultForWindow = (days: number): ComplianceResult => ({
    ...windowResult(trailingComplianceTally(ledgerRows, days, now)),
    streak,
  });
  const compliance7 = resultForWindow(7);
  const compliance30 = resultForWindow(30);
  const short = resultForWindow(selection.shortDays);
  const long = resultForWindow(selection.longDays);
  let rows = [
    ...ledgerRows,
    ...unansweredBesidePlans(events, schedules, ctx, now),
  ];
  const stateOf = (row: DoseHistoryRow) => resolveLedgerSlot(row, now)?.state;
  let nextDueAt =
    rows.slice(ledgerRows.length).find((row) => stateOf(row) !== "missed")
      ?.at ?? currentCycle.nextDueAt;
  // Nothing comes after a dose counted from the last one until it is taken or
  // skipped. A dose that is due now goes first, as on the list.
  const stillOpen = stillOpenDose(events, schedules, ctx, now);
  if (
    stillOpen &&
    !rows.some((row) => ["due", "overdue"].includes(stateOf(row) ?? ""))
  ) {
    nextDueAt = stillOpen.at;
    currentCycle = {
      ...currentCycle,
      state: "missed",
      nextDueAt,
      graceUntil: stillOpen.band!.onTimeEnd,
    };
    rows = [stillOpen, ...rows.filter((r) => +r.at !== +stillOpen.at)];
  }
  const currentDose = currentDoseOf(
    nextDueAt,
    now,
    cadenceFamilyAt(nextDueAt, schedules, ctx.timeZone),
    ctx.timeZone,
    rows,
    (at) => forwardComplianceSlot(events, schedules, ctx, at, now),
  );

  const complianceDisplay: ComplianceDisplay = {
    shortDays: selection.shortDays,
    longDays: selection.longDays,
    expectedShort: selection.expectedShort,
    expectedLong: selection.expectedLong,
    minStableDoses: MIN_STABLE_DOSES,
    short: {
      rate: short.rate,
      taken: short.taken,
      expected: short.taken + short.missed,
      missed: short.missed,
      scored: short.scored,
      streak: short.streak,
    },
    long: {
      rate: long.rate,
      taken: long.taken,
      expected: long.taken + long.missed,
      missed: long.missed,
      scored: long.scored,
    },
    currentCycle,
    currentDose,
  };

  const reportWindows = Object.fromEntries(
    COMPLIANCE_REPORT_DAYS.map((days) => [
      days,
      days === 30 ? compliance30 : resultForWindow(days),
    ]),
  ) as Record<ComplianceReportDays, ComplianceResult>;

  return {
    compliance7,
    compliance30,
    reportWindows,
    complianceDisplay,
    ledgerRows,
    ledgerFrom,
  };
}
