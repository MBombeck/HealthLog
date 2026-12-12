/**
 * The one rule for which heart-rate-variability measure a surface shows.
 *
 * HRV is stored as two different statistics: RMSSD (`HRV_RMSSD`, the
 * beat-to-beat vagal measure Garmin, Oura, Polar, WHOOP, Fitbit, Google
 * Health and most wearables report per night) and SDNN
 * (`HEART_RATE_VARIABILITY`, Apple Health, Health Connect and Withings).
 * They share a unit and nothing else, so no figure ever combines them.
 *
 * When an account has any RMSSD reading, RMSSD is its HRV: the page summary,
 * the assessment, the source link, the dashboard tile, the trends row, the
 * Coach and the MCP reads all take it. SDNN is used only when there is no
 * RMSSD at all. Readiness applies the same order. Surfaces that list both
 * (charts beneath the primary one, the doctor report's two rows, the source
 * priority) keep them apart and name each with its own label.
 *
 * Every reader that has to choose asks {@link primaryHrvMeasure};
 * `hrv-measure-rule-guard.test.ts` fails on a reader that chooses by itself.
 */

/** The two HRV measures, in the order a surface prefers them. */
export const HRV_MEASURES = ["HRV_RMSSD", "HEART_RATE_VARIABILITY"] as const;

export type HrvMeasure = (typeof HRV_MEASURES)[number];

export function isHrvMeasure(type: string): type is HrvMeasure {
  return (HRV_MEASURES as readonly string[]).includes(type);
}

/**
 * The i18n key naming each measure, "Heart rate variability (RMSSD)" and
 * "Heart rate variability (SDNN)": the same keys the measurement list and the
 * provenance page use.
 */
export const HRV_MEASURE_LABEL_KEY: Readonly<Record<HrvMeasure, string>> = {
  HRV_RMSSD: "measurements.typeHrvRmssd",
  HEART_RATE_VARIABILITY: "measurements.typeHeartRateVariability",
};

/** The English name a model prompt or an MCP read gives each measure. */
export const HRV_MEASURE_DISPLAY_NAME: Readonly<Record<HrvMeasure, string>> = {
  HRV_RMSSD: "Heart-rate variability (RMSSD)",
  HEART_RATE_VARIABILITY: "Heart-rate variability (SDNN)",
};

/**
 * The account's HRV measure: RMSSD whenever it has RMSSD readings, SDNN only
 * without, `null` with neither. `hasReadings` answers for one measure.
 */
export function primaryHrvMeasure(
  hasReadings: (measure: HrvMeasure) => boolean,
): HrvMeasure | null {
  return HRV_MEASURES.find((measure) => hasReadings(measure)) ?? null;
}
