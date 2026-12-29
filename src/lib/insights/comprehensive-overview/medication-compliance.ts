/**
 * The overview's medication block: per-medication compliance over 7 and 30
 * days, and the blood-pressure medication continuity × systolic correlation
 * that pairs the BP medications' intake days with the daily systolic means.
 */
import { significantPearsonCorrelation } from "@/lib/analytics/correlations";
import { resolveMedicationCategories } from "@/lib/medication-category";
import {
  readAdherence,
  readDosedMedications,
} from "@/lib/medications/adherence";
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import {
  bpContinuityByDay,
  type ContinuityIntakeEvent,
  type ContinuityMedication,
} from "@/lib/insights/bp-continuity";

import type { DailyValue } from "./daily-series";

/**
 * Per-medication compliance, plus the intake events of the blood-pressure
 * medications for the continuity correlation.
 */
export async function readMedicationCompliance(args: {
  userId: string;
  timezone: string;
}) {
  const { userId, timezone } = args;
  const medications = await readDosedMedications(userId);

  const resolvedCategories = await resolveMedicationCategories(
    medications.map((m) => m.id),
  );
  const categoryMap = Object.fromEntries(
    Object.entries(resolvedCategories).map(([id, r]) => [id, r.category]),
  );

  const medCompliance = [];
  const bpMedicationEvents: ContinuityIntakeEvent[] = [];
  const bpMedications = medications.filter(
    (med) => (categoryMap[med.id] ?? "OTHER") === "BLOOD_PRESSURE",
  );
  const adherence = await readAdherence({
    userId,
    userTz: timezone,
    now: new Date(),
    medications,
  });

  for (const med of medications) {
    const {
      compliance7: c7,
      compliance30: c30,
      events,
    } = adherence.get(med.id)!;

    medCompliance.push({
      id: med.id,
      name: med.name,
      dose: med.dose,
      category: categoryMap[med.id] ?? "OTHER",
      // The label of a custom category; null for a built-in (#1041).
      categoryLabel: resolvedCategories[med.id]?.categoryLabel ?? null,
      compliance7: c7.rate,
      compliance30: c30.rate,
      streak: c7.streak,
      taken7: c7.taken,
      skipped7: c7.skipped,
      missed7: c7.missed,
      // The 30-day rate's denominator: 0 means nothing to score yet, and the
      // rate beside it is then not adherence (the 7-day one reads
      // `taken7 + missed7` the same way).
      expected30: c30.taken + c30.missed,
      // The counts behind the 30-day rate, from the same ledger tally, so a
      // count shown under that rate covers its window.
      taken30: c30.taken,
      skipped30: c30.skipped,
      missed30: c30.missed,
    });

    if ((categoryMap[med.id] ?? "OTHER") === "BLOOD_PRESSURE") {
      bpMedicationEvents.push(...events);
    }
  }

  return { medications, medCompliance, bpMedications, bpMedicationEvents };
}

/**
 * Correlation: BP medication continuity × systolic BP.
 *
 * Uses the same daily BP_SYS series the aggregator pre-computed — no second
 * round-trip. Continuity per day is `bpContinuityByDay`, the one rule the
 * blood-pressure status text reads too: the doses due that day under each
 * medication's cadence, taken over taken plus missed. A day with nothing due
 * has no point, nor has a stretch nobody recorded; a due dose left out between
 * two records is missed, as on the card.
 */
export function bpMedicationContinuity(args: {
  bpMedications: ContinuityMedication[];
  bpMedicationEvents: ContinuityIntakeEvent[];
  sysDaily: DailyValue[];
  since: Date;
  now: Date;
  timezone: string;
}) {
  const { bpMedications, bpMedicationEvents, sysDaily, since, now, timezone } =
    args;
  let bpMedicationCorrelation: {
    r: number;
    strength: string;
    n: number;
    medicationCount: number;
  } | null = null;
  const bpMedicationScatterData: Array<{
    continuityPct: number;
    sysBP: number;
  }> = [];

  if (bpMedications.length > 0) {
    // `sysDaily` keys UTC days (the aggregator's DAY rollups), so the
    // continuity side is keyed on UTC days too and both share one boundary.
    // It moves to the user's day when the rollup tier buckets per user zone.
    const continuityByDay = bpContinuityByDay({
      medications: bpMedications,
      events: bpMedicationEvents,
      from: since,
      now,
      timeZone: timezone,
      dayZone: "UTC",
    });

    const pairs: Array<{ a: number; b: number; date: Date }> = [];
    for (const row of sysDaily) {
      const continuity = continuityByDay.get(row.day);
      if (continuity === undefined) continue;
      pairs.push({
        a: continuity,
        b: row.value,
        date: dayKeyAsUtcMidnight(row.day),
      });
      bpMedicationScatterData.push({
        continuityPct: Math.round(continuity * 100),
        sysBP: Math.round(row.value * 10) / 10,
      });
    }

    const corr = significantPearsonCorrelation(pairs);
    if (corr) {
      bpMedicationCorrelation = {
        ...corr,
        medicationCount: bpMedications.length,
      };
    }
  }

  return { bpMedicationCorrelation, bpMedicationScatterData };
}
