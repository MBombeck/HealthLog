/**
 * Decimal places a vital reading is shown at, in the unit it is shown in.
 *
 * The transform's own `decimals` covers the converted units (lb, °F,
 * mmol/L); body temperature and weight read at one decimal; the rest
 * (pulse, blood pressure, HRV, SpO2, respiratory rate, the cumulative
 * same-hours metrics) are whole numbers on every device and in every chart
 * that shows them.
 *
 * One answer for every server-side text that prints a vital or a difference
 * of one: the Today overview's value and range labels, the signals of the
 * day the briefing prompt is given, and the delta under the hero lead. A
 * difference is read at the precision of the readings it was taken from, so
 * "+34 bpm", never "+33.72 bpm".
 */
export function vitalDisplayDecimals(
  type: string,
  transformDecimals: number,
): number {
  switch (type) {
    case "BODY_TEMPERATURE":
    case "SKIN_TEMPERATURE":
    case "WEIGHT":
      return 1;
    case "BLOOD_GLUCOSE":
      return transformDecimals;
    default:
      return 0;
  }
}

/**
 * Types read in whole numbers wherever a client or server text writes one
 * at its own precision (counts, pressures, pulses, HRV, SpO2, breathing
 * rate). The one list; the sleep overlays, the day values, the charts and
 * the period narrative all ask it.
 */
const WHOLE_NUMBER_TYPES: ReadonlySet<string> = new Set([
  "ACTIVITY_STEPS",
  "FLIGHTS_CLIMBED",
  "ACTIVE_ENERGY_BURNED",
  "BASAL_ENERGY_BURNED",
  "TIME_IN_DAYLIGHT",
  "BLOOD_PRESSURE_SYS",
  "BLOOD_PRESSURE_DIA",
  "PULSE",
  "RESTING_HEART_RATE",
  "HEART_RATE_VARIABILITY",
  "HRV_RMSSD",
  "OXYGEN_SATURATION",
  "RESPIRATORY_RATE",
]);

/** True for a type read in whole numbers. */
export function isWholeNumberType(type: string): boolean {
  return WHOLE_NUMBER_TYPES.has(type);
}

/** Round to `decimals` fraction digits. Non-finite input passes through. */
export function roundToDisplay(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return value;
  const scale = 10 ** decimals;
  return Math.round(value * scale) / scale;
}
