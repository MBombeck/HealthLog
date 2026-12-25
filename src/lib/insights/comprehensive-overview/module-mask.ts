/**
 * The overview body without the data of modules the record has switched off.
 * Applied per request, after the cache: switching a module does not clear the
 * cached body, and the body itself is never changed.
 */
import type { HealthAlertSpec } from "@/lib/analytics/health-alerts";
import { gateSummariesByModules } from "@/lib/dashboard/widget-modules";
import type { ModuleKey } from "@/lib/modules/registry";
import type { ComprehensiveOverviewBody } from "./build";

const MEDICATION_ALERTS: ReadonlySet<string> = new Set([
  "complianceLow",
  "complianceExcellent",
]);

export function alertsForModules(
  alerts: readonly HealthAlertSpec[],
  modules: Partial<Record<ModuleKey, boolean>>,
): HealthAlertSpec[] {
  return modules.medications === false
    ? alerts.filter((alert) => !MEDICATION_ALERTS.has(alert.key))
    : [...alerts];
}

export function overviewForModules(
  body: ComprehensiveOverviewBody,
  modules: Partial<Record<ModuleKey, boolean>>,
): ComprehensiveOverviewBody {
  return {
    ...body,
    summaries: gateSummariesByModules(body.summaries, {}, modules).summaries,
    alerts: alertsForModules(body.alerts, modules),
    ...(modules.medications === false && {
      medications: [],
      bpMedicationCorrelation: null,
      bpMedicationScatterData: [],
    }),
    ...(modules.mood === false && {
      moodSummary: null,
      moodBpCorrelation: null,
      moodBpScatterData: [],
      moodWeightCorrelation: null,
      moodWeightScatterData: [],
      moodPulseCorrelation: null,
      moodPulseScatterData: [],
    }),
  };
}
