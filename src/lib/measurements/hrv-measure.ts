/**
 * The one rule for which heart-rate-variability measure a surface shows.
 *
 * HRV is stored as two different statistics: RMSSD (`HRV_RMSSD`, the
 * beat-to-beat vagal measure Garmin, Oura, Polar, WHOOP, Fitbit, Google
 * Health, Health Connect and most wearables report per night) and SDNN
 * (`HEART_RATE_VARIABILITY`, Apple Health and Withings).
 * They share a unit and nothing else, so no figure ever combines them.
 *
 * When an account has any RMSSD reading, RMSSD is its HRV: the page summary,
 * the assessment, the source link, the dashboard tile, the trends row, the
 * Coach, the MCP reads, the readiness score and the return-to-baseline
 * narrative all take it, the last two against that measure's own baseline.
 * SDNN is used only when there is no RMSSD at all. The night overlay breaks a
 * tie between the two in the same order. Surfaces that list both (charts
 * beneath the primary one, the doctor report's two rows, the source priority)
 * keep them apart and name each with its own label.
 *
 * Not every HRV surface chooses: the HRV (SDNN) balance and the stress proxy
 * are SDNN by definition, and a few vital scans read SDNN alone with no RMSSD
 * arm yet. `hrv-measure-rule-guard.test.ts` names each of them with its
 * reason and fails on any other reader that takes SDNN, or chooses, by itself.
 * Every reader that has to choose asks {@link primaryHrvMeasure}, or
 * `readPrimaryHrvMeasure` on the server.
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

/**
 * The measure one day's intraday chart draws: the one with more samples that
 * day, so a watch's SDNN samples beside a single nightly RMSSD value draw a
 * course and not an empty card. The two are never drawn together, and the
 * chart names the one it drew (`HRV_MEASURE_LABEL_KEY`). A tie goes to the
 * account's measure (`primary`), then to the rule's order; `null` with no
 * sample of either. The headline keeps the account's measure.
 */
export function dayChartHrvMeasure(
  samples: (measure: HrvMeasure) => number,
  primary: HrvMeasure | null,
): HrvMeasure | null {
  const order = primary
    ? [primary, ...HRV_MEASURES.filter((m) => m !== primary)]
    : HRV_MEASURES;
  let best: HrvMeasure | null = null;
  for (const measure of order) {
    const n = samples(measure);
    if (n > 0 && (best === null || n > samples(best))) best = measure;
  }
  return best;
}
