/**
 * The insight features' medication block: each active scheduled medication
 * with its 7-, 30- and 90-day compliance, from one batched intake read.
 * Undefined when the record has none.
 */
import type { ComplianceReportDays } from "@/lib/analytics/compliance";
import { shownRate } from "@/lib/medications/shown-adherence";
import { getMedicationCategories } from "@/lib/medication-category";
import {
  readAdherence,
  readDosedMedications,
} from "@/lib/medications/adherence";
import { sanitizeForPrompt } from "@/lib/insights/sanitize";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import type { AggregatedFeatures } from "@/lib/insights/features";

/** Max chars of the free-text medication name / dose that may enter the Coach prompt. */
const MED_NAME_MAX_CHARS = 60;
const MED_DOSE_MAX_CHARS = 40;
const DAY_MS = 86_400_000;

export async function readMedicationFeatures(
  userId: string,
  historyFloor: Date | null,
): Promise<AggregatedFeatures["medications"]> {
  const medications = await readDosedMedications(userId);
  if (medications.length === 0) return undefined;
  const now = new Date();
  const [categoryMap, userTz] = await Promise.all([
    getMedicationCategories(medications.map((med) => med.id)),
    resolveUserTimezone(userId),
  ]);
  const adherence = await readAdherence({ userId, userTz, now, medications });
  // The days the model may see. The streak runs over a year of doses, so it
  // is counted up to there and no further.
  const reachDays = historyFloor
    ? Math.floor((now.getTime() - historyFloor.getTime()) / DAY_MS)
    : Infinity;

  return medications.map((med) => {
    const { compliance7, compliance30, reportWindows } = adherence.get(med.id)!;
    // Null while nothing was due, and for a window that reaches past the
    // history the model may see.
    const rate = (
      result: typeof compliance7,
      days: 7 | ComplianceReportDays,
    ) => (days > reachDays ? null : shownRate(result));

    return {
      // `name` / `dose` are free text and this struct lands in
      // the Coach SNAPSHOT as `medications`. The category is resolved from
      // `med.id` above, so sanitising the label cannot change any
      // classification. Found by the snapshot free-text guard once its file
      // list was derived from the import graph instead of hardcoded.
      name: sanitizeForPrompt(med.name, MED_NAME_MAX_CHARS),
      dose: sanitizeForPrompt(med.dose, MED_DOSE_MAX_CHARS),
      category: categoryMap[med.id] ?? "OTHER",
      compliance7: rate(compliance7, 7),
      compliance30: rate(compliance30, 30),
      compliance90: rate(reportWindows[90], 90),
      streak: Math.min(compliance7.streak, reachDays),
      missedLast7: compliance7.missed,
    };
  });
}
