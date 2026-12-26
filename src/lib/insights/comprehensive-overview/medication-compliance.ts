/**
 * The overview's medication block: per-medication compliance over 7 and 30
 * days, and the blood-pressure medication continuity × systolic correlation
 * that pairs the BP medications' intake days with the daily systolic means.
 */
import { prisma } from "@/lib/db";
import {
  buildComplianceMedicationContext,
  COURSES_COMPLIANCE_SELECT,
  calculateCompliance,
  expectsDoses,
  lastNonSkippedTakenAt,
  SCHEDULE_COMPLIANCE_SELECT,
} from "@/lib/analytics/compliance";
import { significantPearsonCorrelation } from "@/lib/analytics/correlations";
import { resolveMedicationCategories } from "@/lib/medication-category";
import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import {
  bpContinuityByDay,
  type ContinuityIntakeEvent,
  type ContinuityMedication,
} from "@/lib/insights/bp-continuity";

import type { DailyValue } from "./daily-series";

/** Read the tracked scheduled medications with what compliance needs. */
export async function readScheduledMedications(userId: string) {
  const medicationRows = await prisma.medication.findMany({
    // As-needed (PRN) medications never surface a compliance rate (no
    // expected doses).
    where: { userId, active: true, asNeeded: false, ...TRACKED_INTAKE_WHERE },
    include: {
      // Schedules through the shared compliance select so the configured
      // per-dose windows reach this surface like every other.
      schedules: { select: SCHEDULE_COMPLIANCE_SELECT },
      // Archived schedule eras for era-aware compliance.
      scheduleRevisions: { orderBy: [{ validFrom: "asc" }, { id: "asc" }] },
      // Pause eras so paused days drop out of the denominator.
      pauseEras: { select: { pausedAt: true, resumedAt: true } },
      // The courses, so a gap between two expects nothing (#1024).
      courses: COURSES_COMPLIANCE_SELECT,
    },
  });
  // A medication with no schedule expects no dose, and `calculateCompliance`
  // answers 100 % for that case. The `asNeeded: false` filter above catches
  // only the PRN arm; the empty schedule is reachable on a scheduled
  // medication and would otherwise report perfect adherence.
  return medicationRows.filter(expectsDoses);
}

/**
 * Per-medication compliance, plus the intake events of the blood-pressure
 * medications for the continuity correlation.
 */
export async function readMedicationCompliance(args: {
  userId: string;
  since: Date;
  timezone: string;
}) {
  const { userId, since, timezone } = args;
  const medications = await readScheduledMedications(userId);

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
  // Single round-trip for all medications instead of N+1: one query keyed
  // on `medicationId IN (...)`, then group in memory.
  const allEvents = medications.length
    ? await prisma.medicationIntakeEvent.findMany({
        where: {
          medicationId: { in: medications.map((m) => m.id) },
          userId,
          // Tombstoned rows are excluded.
          deletedAt: null,
          scheduledFor: { gte: since },
        },
        orderBy: [{ scheduledFor: "desc" }, { id: "desc" }],
      })
    : [];

  const eventsByMed = new Map<string, typeof allEvents>();
  for (const ev of allEvents) {
    const list = eventsByMed.get(ev.medicationId);
    if (list) list.push(ev);
    else eventsByMed.set(ev.medicationId, [ev]);
  }

  for (const med of medications) {
    const events = eventsByMed.get(med.id) ?? [];
    // The fields the ledger reads, as on the medication detail page: an
    // auto-missed row and a take pinned to its slot count the same here.
    const mapped = events.map((e) => ({
      takenAt: e.takenAt,
      skipped: e.skipped,
      scheduledFor: e.scheduledFor,
      autoMissed: e.autoMissed,
      attributionSource: e.attributionSource,
    }));
    // Engine-routed denominator.
    const medicationContext = buildComplianceMedicationContext(
      med,
      lastNonSkippedTakenAt(mapped),
      timezone,
    );
    const c7 = calculateCompliance(mapped, med.schedules, 7, med.createdAt, {
      medicationContext,
    });
    const c30 = calculateCompliance(mapped, med.schedules, 30, med.createdAt, {
      medicationContext,
    });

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
      bpMedicationEvents.push(
        ...mapped.map((e) => ({ ...e, medicationId: med.id })),
      );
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
