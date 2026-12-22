/**
 * Blood-pressure medication continuity per day: the share of the doses the
 * blood-pressure medications expected that day that were taken, from each
 * medication's compliance ledger. The status text and the overview's
 * correlation both read it, so a Monday-to-Friday tablet expects nothing at
 * the weekend (no point, not 0 %), a schedule with two times expects two
 * doses, a skipped dose counts for neither side and a due dose nobody
 * recorded counts as missed, as on the medication card.
 */
import {
  buildComplianceLedgerRows,
  buildComplianceMedicationContext,
  dailyComplianceRatesFromLedger,
  lastNonSkippedTakenAt,
  type ComplianceSchedule,
  type IntakeEvent,
} from "@/lib/analytics/compliance";
import type { DoseHistoryRow } from "@/lib/medications/scheduling/dose-history";
import { userDayKey } from "@/lib/tz/format";

export type ContinuityMedication = Parameters<
  typeof buildComplianceMedicationContext
>[0] & { id: string; schedules: ComplianceSchedule[] };

export type ContinuityIntakeEvent = IntakeEvent & { medicationId: string };

/**
 * Continuity (0 to 1) keyed by the day in `dayZone`, over `[from, now]`.
 * A day on which no blood-pressure dose was due has no entry. `dayZone` is
 * the zone the paired systolic series is keyed in, so both sides share one
 * day boundary.
 */
export function bpContinuityByDay(args: {
  medications: ContinuityMedication[];
  events: ContinuityIntakeEvent[];
  from: Date;
  now: Date;
  /** The zone the medication's own days resolve in. */
  timeZone: string;
  dayZone: string;
}): Map<string, number> {
  const { medications, events, from, now, timeZone, dayZone } = args;
  const rows: DoseHistoryRow[] = [];
  for (const medication of medications) {
    if (medication.schedules.length === 0) continue;
    const own = events.filter((e) => e.medicationId === medication.id);
    const ctx = buildComplianceMedicationContext(
      medication,
      lastNonSkippedTakenAt(own),
      timeZone,
    );
    rows.push(
      ...buildComplianceLedgerRows(
        own,
        medication.schedules,
        ctx,
        from,
        now,
        now,
      ),
    );
  }
  const byDay = new Map<string, number>();
  for (const day of dailyComplianceRatesFromLedger(rows, dayZone)) {
    const due = day.taken + day.missed;
    if (due === 0) continue;
    byDay.set(userDayKey(day.date, dayZone), day.taken / due);
  }
  return byDay;
}
