/**
 * What one openScale value becomes in HealthLog, whichever way it came: a
 * cell of the CSV export (`openscale-csv.ts`) or a weigh-in the phone posts
 * (`src/lib/ingest/openscale/`). The names are `openscaleMetric`'s
 * (`openscale-layout.ts`); here are the conversion, the plausible range and
 * the identity, so the two ways store the same figure under the same id and
 * neither counts a weigh-in the other brought.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { importValue } from "@/lib/integrations/import-value";
import type { OpenscaleMetric } from "@/lib/import/openscale-layout";
import { validateMeasurementRange } from "@/lib/measurements/value-ranges";

/** Two readings of one metric this close and equal are the same weigh-in. */
export const SAME_READING_WINDOW_MS = 60_000;

/** What every id of an openScale value starts with. */
export const OPENSCALE_ID_PREFIX = "openscale:";

/** The id of a value: its metric and the weigh-in's local wall-clock time. */
export function openscaleExternalId(
  type: MeasurementType,
  stamp: string,
): string {
  return `${OPENSCALE_ID_PREFIX}${type}:${stamp}`;
}

/** Equal as two copies of one reading are: the same to two decimals. */
export function sameOpenscaleValue(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.005 + Math.abs(a) * 1e-6;
}

/**
 * openScale's figure in HealthLog's unit: water and muscle, a percent of the
 * body, become kilograms of the weigh-in's own weight.
 */
export function openscaleValue(
  metric: OpenscaleMetric,
  read: number,
  weight: number | null,
):
  | { ok: true; value: number }
  | { ok: false; reason: "missing_weight" | "out_of_range" } {
  let value = read;
  if (metric.percentOfWeight) {
    if (weight === null) return { ok: false, reason: "missing_weight" };
    value = importValue((read * weight) / 100);
  }
  return validateMeasurementRange(metric.type, value) === null
    ? { ok: true, value }
    : { ok: false, reason: "out_of_range" };
}
