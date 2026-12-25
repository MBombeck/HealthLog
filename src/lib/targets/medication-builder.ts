import { adherenceGrade } from "@/lib/medications/adherence-grade";
import { shownRate } from "@/lib/medications/shown-adherence";
import {
  buildComplianceLedgerRows,
  buildComplianceMedicationContext,
  dailyComplianceRatesFromLedger,
  lastNonSkippedTakenAt,
  tallyLedgerRows,
} from "@/lib/analytics/compliance";
import type { DoseHistoryRow } from "@/lib/medications/scheduling/dose-history";
import { userDayKey } from "@/lib/tz/resolver";
import { rollupFromDayMap } from "./consistency";
import type {
  DayBand,
  TargetIntakeEvent,
  TargetItem,
  TargetMedication,
} from "./types";

interface MedicationTargetInput {
  activeMedications: TargetMedication[];
  intakeEvents: TargetIntakeEvent[];
  timezone: string;
  now: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const GRADE_LABEL = {
  "very-good": { category: "Very good", color: "var(--success)" },
  good: { category: "Good", color: "var(--dracula-yellow)" },
  low: { category: "Low", color: "var(--destructive)" },
} as const;

/**
 * The pooled rate over every medication's ledger counts: taken over taken
 * plus missed, the rule each card's rate follows. A skipped dose is not in
 * the denominator; no countable dose is no figure.
 */
function pooledRate(taken: number, missed: number): number | null {
  const denominator = taken + missed;
  if (denominator === 0) return null;
  return Math.min(100, Math.round((taken / denominator) * 100));
}

export function buildMedicationTarget({
  activeMedications,
  intakeEvents,
  timezone,
  now,
}: MedicationTargetInput): TargetItem | null {
  if (activeMedications.length === 0) return null;

  // One ledger per medication over the trailing 30 days; the 7-day figures
  // and the day strip are carved out of the same rows, so the goal, its
  // days and each card read one set of doses.
  const from30 = new Date(now.getTime() - 30 * DAY_MS);
  const from7 = new Date(now.getTime() - 7 * DAY_MS);
  const allRows: DoseHistoryRow[] = [];
  const medicationStats = activeMedications.map((medication) => {
    const events = intakeEvents.filter(
      (event) => event.medicationId === medication.id,
    );
    const medicationContext = buildComplianceMedicationContext(
      medication,
      lastNonSkippedTakenAt(events),
      timezone,
    );
    const rows =
      medication.schedules.length === 0
        ? []
        : buildComplianceLedgerRows(
            events,
            medication.schedules,
            medicationContext,
            from30,
            now,
            now,
          );
    allRows.push(...rows);
    const tally7 = tallyLedgerRows(rows, { from: from7, to: now });
    const tally30 = tallyLedgerRows(rows);
    return {
      name: medication.name,
      compliance7: shownRate(tally7),
      compliance30: shownRate(tally30),
      taken7: tally7.taken,
      missed7: tally7.missed,
      taken30: tally30.taken,
      missed30: tally30.missed,
    };
  });

  const sum = (pick: (m: (typeof medicationStats)[number]) => number) =>
    medicationStats.reduce((total, m) => total + pick(m), 0);
  const complianceRate7 = pooledRate(
    sum((m) => m.taken7),
    sum((m) => m.missed7),
  );
  const complianceRate30 =
    pooledRate(
      sum((m) => m.taken30),
      sum((m) => m.missed30),
    ) ?? complianceRate7;

  // A day's band from the same ledger: a due dose without a row is missed,
  // a skipped one is not counted, and a day with nothing countable has no
  // band.
  const bandsByDay = new Map<string, DayBand | null>();
  for (const day of dailyComplianceRatesFromLedger(allRows, timezone)) {
    bandsByDay.set(
      userDayKey(day.date, timezone),
      day.rate >= 99 ? "in" : day.rate >= 50 ? "near" : "out",
    );
  }

  return {
    type: "MEDICATION_COMPLIANCE",
    label: "serverText.targetLabels.medicationCompliance",
    current: complianceRate7,
    average30: complianceRate30,
    trend: null,
    unit: "%",
    range: { min: 90, max: 100 },
    classification:
      complianceRate7 === null
        ? null
        : GRADE_LABEL[adherenceGrade(complianceRate7)],
    source: "7-day",
    details: {
      medications: medicationStats.map((medication) => ({
        name: medication.name,
        compliance7: medication.compliance7,
        compliance30: medication.compliance30,
      })),
    },
    ...rollupFromDayMap({
      dayBandByKey: bandsByDay,
      timezone,
      now,
    }),
  };
}
