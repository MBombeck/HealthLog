/**
 * The report blocks a person records themselves: the symptoms, the seizure
 * diary, the ECGs their device made and their own metrics. One loader, so the
 * aggregator asks once, and each block is read only when its own leaf (and
 * that leaf's module) admits it.
 */
import { loadSeizureReport } from "@/lib/seizures/report";
import type { SeizureReportSection } from "@/lib/seizures/report-types";

import {
  loadReportCustomMetrics,
  type CustomMetricOtherUnitRow,
  type CustomMetricReportRow,
} from "./custom-metrics";
import { loadReportEcg, type EcgReport } from "./ecg";
import type { ReportGate } from "./selection-gate";
import { loadReportSymptoms, type SymptomReportRow } from "./symptoms";

export interface SelfRecordedReport {
  /**
   * The symptoms logged inside the window, one row per symptom, the most
   * frequent first. Null/absent when the `SYMPTOMS` leaf or the `illness`
   * module refuses them, or nothing was logged. Notes are not part of it.
   */
  symptoms?: SymptomReportRow[] | null;
  /**
   * The seizure diary over the report window (#1368). Populated when the
   * `SEIZURES` leaf is selected AND the `seizures` module is on AND the window
   * holds at least one recorded seizure; null/absent otherwise, and the PDF
   * then skips the section. Every figure is derived server-side.
   */
  seizureDiary?: SeizureReportSection | null;
  /**
   * The ECG recordings inside the window, newest first. Null/absent when the
   * `ECG_RECORDINGS` leaf refuses them or the window holds none.
   */
  ecg?: EcgReport | null;
  /**
   * The person's own metrics with an entry inside the window, by name.
   * Null/absent when the `CUSTOM_METRICS` leaf refuses them or there is none.
   */
  customMetrics?: CustomMetricReportRow[] | null;
  /**
   * How many of a metric's entries in the window the figures leave out for
   * being in another unit. Null/absent when there are none.
   */
  customMetricsOtherUnit?: CustomMetricOtherUnitRow[] | null;
}

export async function loadSelfRecorded(
  userId: string,
  start: Date,
  end: Date,
  tz: string,
  gate: ReportGate,
): Promise<SelfRecordedReport> {
  const [symptoms, seizureDiary, ecg, ownMetrics] = await Promise.all([
    gate.admits("SYMPTOMS") ? loadReportSymptoms(userId, start, end, tz) : null,
    gate.admits("SEIZURES")
      ? loadSeizureReport(userId, start, end, tz, {
          missedDose: gate.admits("MEDICATION_COMPLIANCE"),
          cycle: gate.admits("CYCLE"),
          sleep: gate.admits("SLEEP_DURATION"),
          illness: gate.admits("ILLNESS_EPISODES"),
          medicationMarkers: gate.admits("MEDICATION_LIST"),
        })
      : null,
    gate.admits("ECG_RECORDINGS") ? loadReportEcg(userId, start, end) : null,
    gate.admits("CUSTOM_METRICS")
      ? loadReportCustomMetrics(userId, start, end)
      : null,
  ]);
  return { symptoms, seizureDiary, ecg, ...ownMetrics };
}
