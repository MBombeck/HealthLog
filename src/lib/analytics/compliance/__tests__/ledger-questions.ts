/**
 * The questions the compliance tests ask, each answered by the one ledger
 * production reads: what a window holds, what a day expects, what the card
 * shows.
 */
import {
  buildComplianceLedgerRows,
  buildComplianceMedicationContext,
  buildMedicationComplianceBundle,
  lastNonSkippedTakenAt,
  trailingComplianceLedger,
  trailingComplianceTally,
  type ComplianceDisplay,
  type ComplianceMedicationContext,
  type ComplianceResult,
  type ComplianceSchedule,
  type IntakeEvent,
} from "@/lib/analytics/compliance";
import { streaksFromLedger } from "@/lib/analytics/compliance/streaks";

/** A stored row; a test names the outcome flags only when it is about them. */
export type TestIntake = Omit<IntakeEvent, "autoMissed" | "attributionSource"> &
  Partial<Pick<IntakeEvent, "autoMissed" | "attributionSource">>;

export function asIntakes(events: readonly TestIntake[]): IntakeEvent[] {
  return events.map((e) => ({
    ...e,
    autoMissed: e.autoMissed ?? false,
    attributionSource: e.attributionSource ?? "AUTO",
  }));
}

const YEARS_AGO = new Date("2020-01-01T00:00:00Z");

/** The counts, the rate and the streak of a trailing window. */
export function complianceOver(
  events: readonly TestIntake[],
  schedules: ComplianceSchedule[],
  days: number,
  createdAt: Date = YEARS_AGO,
  options: { now?: Date; medicationContext?: ComplianceMedicationContext } = {},
): ComplianceResult {
  const now = options.now ?? new Date();
  const intakes = asIntakes(events);
  const ctx =
    options.medicationContext ??
    buildComplianceMedicationContext(
      {
        startsOn: null,
        endsOn: null,
        endedAt: null,
        oneShot: false,
        createdAt,
      },
      lastNonSkippedTakenAt(intakes),
      "UTC",
    );
  const rows = trailingComplianceLedger(intakes, schedules, ctx, now);
  const tally = trailingComplianceTally(rows, days, now);
  return {
    totalExpected: tally.taken + tally.skipped + tally.missed,
    taken: tally.taken,
    skipped: tally.skipped,
    missed: tally.missed,
    rate: tally.rate,
    scored: tally.taken + tally.missed > 0,
    streak: streaksFromLedger(rows, now, ctx.timeZone).current,
  };
}

/** The card's block. */
export function displayOf(
  events: readonly TestIntake[],
  schedules: ComplianceSchedule[],
  ctx: ComplianceMedicationContext,
  options: { now?: Date } = {},
): ComplianceDisplay {
  return buildMedicationComplianceBundle(
    asIntakes(events),
    schedules,
    ctx,
    options.now ?? new Date(),
  ).complianceDisplay;
}

/** The slots `[from, to)` holds, whatever came of them. */
export function slotsBetween(
  schedules: ComplianceSchedule[],
  from: Date,
  to: Date,
  ctx: ComplianceMedicationContext,
  events: readonly TestIntake[] = [],
): Date[] {
  return buildComplianceLedgerRows(
    asIntakes(events),
    schedules,
    ctx,
    from,
    new Date(to.getTime() - 1),
    to,
  )
    .filter((row) => row.kind === "slot")
    .map((row) => row.at);
}
