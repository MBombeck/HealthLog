import { isModuleEnabled } from "@/lib/modules/gate";
import { surfaceModule } from "@/lib/modules/surface";
import { countLiveReadingsPerType } from "@/lib/measurements/newest-per-type";
import type { MetricStatusMeta } from "@/lib/insights/metric-status-registry";
import {
  HRV_MEASURE_DISPLAY_NAME,
  HRV_MEASURES,
  primaryHrvMeasure,
  type HrvMeasure,
} from "@/lib/measurements/hrv-measure";

/**
 * The account's HRV measure read from its live readings (see
 * `hrv-measure.ts`): one descent per measure that stops at the first row.
 *
 * The RMSSD summary is the recovery module's (`summary:HRV_RMSSD`); SDNN's is
 * owned by no module. With recovery off, RMSSD stands in only for an account
 * that has no SDNN at all, exactly as the dashboard's summary gate keeps it
 * (`gateSummariesByModules`), so the server reads and the pages the client
 * renders from the gated summaries land on the same measure.
 *
 * `liveTypes` is a set of the types the account has live readings of that
 * the caller already holds, such as the rollup coverage map (keyed by every
 * type with a live reading); with it, no reading is counted again.
 *
 * With `until` the answer is the one that held then: a device with RMSSD does
 * not take the HRV out of the days before its first reading.
 */
export async function readPrimaryHrvMeasure(
  userId: string,
  liveTypes?: { has(type: string): boolean },
  until?: Date,
): Promise<HrvMeasure | null> {
  // With one measure at most there is nothing to choose, then or now.
  const both = !liveTypes || HRV_MEASURES.every((type) => liveTypes.has(type));
  const present =
    liveTypes && !(until && both)
      ? liveTypes
      : await countLiveReadingsPerType(userId, HRV_MEASURES, 1, null, until);
  const blocked = new Set<HrvMeasure>();
  for (const measure of HRV_MEASURES) {
    const owner = surfaceModule(`summary:${measure}`);
    if (!owner || !present.has(measure)) continue;
    if (!(await isModuleEnabled(userId, owner))) blocked.add(measure);
  }
  const measure = primaryHrvMeasure(
    (type) => present.has(type) && !blocked.has(type),
  );
  return measure ?? primaryHrvMeasure((type) => present.has(type));
}

/**
 * The HRV assessment entry for an account whose HRV measure is `measure`:
 * the same assessment, read from and named after that measure, so a note
 * about RMSSD never says SDNN and the two are never read together.
 */
export function hrvMetricStatusMeta(
  meta: MetricStatusMeta,
  measure: HrvMeasure,
): MetricStatusMeta {
  return {
    ...meta,
    measurementType: measure,
    displayName: HRV_MEASURE_DISPLAY_NAME[measure],
  };
}
