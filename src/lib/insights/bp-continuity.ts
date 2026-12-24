/**
 * Blood-pressure medication continuity per day: the share of the doses the
 * blood-pressure medications expected that day that were taken, from each
 * medication's compliance ledger. The status text and the overview's
 * correlation both read it, so a Monday-to-Friday tablet expects nothing at
 * the weekend (no point, not 0 %), a schedule with two times expects two
 * doses, a skipped dose counts for neither side and a due dose nobody
 * recorded counts as missed, as on the medication card.
 *
 * One thing differs from the card. The card states a rate, and this series
 * is set against blood pressure, so a stretch in which the person was not
 * recording at all must not read as a stretch off the medication. Due days
 * before the first record and after the last one have no entry, nor has a
 * run of `SILENT_DUE_DAYS` or more due days without any record between two.
 * A single forgotten day between two recorded ones stays a missed day.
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

/** From this many due days in a row without a record, nobody was recording. */
export const SILENT_DUE_DAYS = 7;

export type ContinuityMedication = Parameters<
  typeof buildComplianceMedicationContext
>[0] & { id: string; schedules: ComplianceSchedule[] };

export type ContinuityIntakeEvent = IntakeEvent & { medicationId: string };

/**
 * The day keys of `due` outside the stretches in which nothing was recorded:
 * the edges before the first and after the last recorded day, and inner runs
 * of `SILENT_DUE_DAYS` or more. A day whose doses were all skipped is a
 * record too, although it is not a due day of the series.
 */
function daysWhileRecording(
  due: Iterable<string>,
  recorded: ReadonlySet<string>,
): string[] {
  const kept: string[] = [];
  let run: string[] | null = null; // null until the first recorded day
  for (const day of [...new Set([...due, ...recorded])].sort()) {
    if (!recorded.has(day)) {
      run?.push(day);
      continue;
    }
    if (run && run.length < SILENT_DUE_DAYS) kept.push(...run);
    kept.push(day);
    run = [];
  }
  return kept;
}

/**
 * Continuity (0 to 1) keyed by the day in `dayZone`, over `[from, now]`.
 * A day on which no blood-pressure dose was due has no entry, nor has a day
 * in a stretch nobody recorded (`daysWhileRecording`). `dayZone` is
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
  const dueByDay = new Map<string, number>();
  for (const day of dailyComplianceRatesFromLedger(rows, dayZone)) {
    const due = day.taken + day.missed;
    if (due === 0) continue;
    dueByDay.set(userDayKey(day.date, dayZone), day.taken / due);
  }
  const recorded = new Set(
    rows
      .filter((row) => row.status !== "missed" && row.status !== "upcoming")
      .map((row) => userDayKey(row.at, dayZone)),
  );
  const byDay = new Map<string, number>();
  for (const day of daysWhileRecording(dueByDay.keys(), recorded)) {
    const continuity = dueByDay.get(day);
    if (continuity !== undefined) byDay.set(day, continuity);
  }
  return byDay;
}
