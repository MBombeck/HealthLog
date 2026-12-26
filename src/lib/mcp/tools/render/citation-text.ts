/**
 * The plain-text citation sentences `fetch` returns as `text`: short,
 * human-readable lines built only from figures the server-authoritative
 * result carried.
 */
import { fenceUserText } from "@/lib/ai/coach/data-fence";
import type { CoachLabReading } from "@/lib/ai/coach/labs-snapshot";
import type { NutrientsDailyResult } from "@/lib/mcp/nutrients-read";
import type { NutrientUpperLimit } from "@/lib/nutrients/catalog";
import { labUnitDisplay } from "@/lib/labs/dimensionless";
import { labReadingDay } from "@/lib/labs/reading-day";

/** One decimal, as every citation sentence rounds. */
export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * One lab reading as a short citation sentence: value, unit, status and day
 * verbatim from the server-authoritative reading.
 */
export function plainLabText(
  reading: Pick<
    CoachLabReading,
    "analyte" | "value" | "valueText" | "unit" | "rangeStatus" | "takenAt"
  >,
  timezone: string,
): string {
  const { rangeStatus } = reading;
  const value = reading.value ?? reading.valueText ?? "—";
  // A value without a unit (a ratio, INR) is stored as "1"; it reads as none.
  const unit = labUnitDisplay(reading.unit);
  // `analyte`, `unit` and a qualitative `valueText` are free text the server
  // did not author — a lab analyte name is transcribed by a model out of an
  // UPLOADED PDF, so a hostile document chooses it. Fence the sentence so the
  // model reads it as data, and so nothing inside can forge a fence boundary.
  return fenceUserText(
    `${reading.analyte}: ${value}${unit ? ` ${unit}` : ""}` +
      `${rangeStatus !== "unknown" ? ` (${rangeStatus})` : ""}` +
      `, measured ${labReadingDay(reading.takenAt, timezone)}.`,
  );
}

/**
 * Render a `fetch` result for a v1.25 clinical signal (grip strength, pain NRS,
 * waist circumference, waist-to-height) as a plain-text citation sentence. These
 * sit off the Coach snapshot, so they hydrate through the rollup-backed baseline
 * read (`get_metric_baseline`) rather than the Coach `get_metric_series` path:
 * the latest reading, where it sits against the user's own usual range, and the
 * population reference band. Quotes only values the result carried; never
 * fabricates a figure or asserts a clinical verdict.
 */
export function plainClinicalText(
  label: string,
  result: {
    present?: boolean;
    reason?: string;
    unit?: string;
    latest?: number;
    placement?: "within" | "above" | "below";
    baseline?: { low: number; high: number };
    referenceBand?: { low: number; high: number } | null;
  },
): string {
  const unit = result.unit ? ` ${result.unit}` : "";
  const band = result.referenceBand
    ? ` Reference band ${result.referenceBand.low}–${result.referenceBand.high}${unit}.`
    : "";
  if (!result.present) {
    if (result.reason === "insufficient_history") {
      return `${label}: still learning your usual range — too little history yet.${band}`;
    }
    return `No recent ${label.toLowerCase()} data is on file.`;
  }
  const parts: string[] = [];
  if (typeof result.latest === "number") {
    parts.push(`latest ${round1(result.latest)}${unit}`);
  }
  if (result.placement && result.baseline) {
    parts.push(
      `${result.placement} your usual ${round1(result.baseline.low)}–${round1(
        result.baseline.high,
      )}${unit}`,
    );
  }
  const head =
    parts.length > 0
      ? `${label}: ${parts.join(", ")}.`
      : `${label}: a reading is on file.`;
  return `${head}${band}`.trim();
}

/** What the EFSA level covers where it is narrower than the nutrient. */
const UPPER_LIMIT_FORM_NOTE: Record<
  NonNullable<NutrientUpperLimit["form"]>,
  string
> = {
  retinol:
    " (preformed vitamin A, retinol, only; beta-carotene does not count toward it)",
  folic_acid: " (folic acid from supplements and fortified foods)",
  magnesium_salts: " (readily dissociable magnesium salts in supplements)",
  alpha_tocopherol: " (alpha-tocopherol)",
};

/**
 * Render a `fetch` result for a nutrient code as a plain-text citation
 * sentence: the most recent non-zero day's total plus the resolved EFSA
 * reference (target vs upper-guidance ceiling), quoting only values the
 * result carried. Never fabricates a figure.
 */
export function plainNutrientText(
  label: string,
  result: NutrientsDailyResult,
): string {
  if (!result.present) {
    return result.reason === "module_disabled"
      ? `${label}: nutrient tracking is turned off for this account.`
      : `No recent ${label.toLowerCase()} data is on file.`;
  }
  const unit = result.unit ? ` ${result.unit}` : "";
  const latestDay = [...(result.days ?? [])]
    .reverse()
    .find((d) => d.amount > 0);
  const parts: string[] = [];
  if (latestDay) {
    parts.push(
      `most recent logged day ${latestDay.day}: ${round1(latestDay.amount)}${unit}`,
    );
  }
  const ref = result.reference;
  if (ref) {
    const verb =
      ref.direction === "upperGuidance" ? "guidance ceiling" : "target";
    parts.push(`EFSA ${verb} ${round1(ref.value)}${unit}`);
  }
  // The upper-limit verdict is the server's, read off the day.
  const limit = result.upperLimit;
  if (limit && latestDay?.aboveUpperLimit) {
    const share =
      limit.scope === "supplemental" ? " for the supplement share" : "";
    const form = limit.form ? UPPER_LIMIT_FORM_NOTE[limit.form] : "";
    parts.push(
      `that day is above the EFSA upper intake level of ${round1(limit.value)}${unit}${share}${form}`,
    );
  }
  return parts.length > 0
    ? `${label}: ${parts.join(", ")}.`
    : `${label}: data is on file for the recent window.`;
}
