import type { HrvMeasure } from "@/lib/measurements/hrv-measure";
import {
  metricName,
  type MetricName,
} from "@/lib/measurements/type-label-keys";

import { pulseTileMeasure } from "./pulse-tile";

/** What decides the measure behind a tile that can show one of two. */
export interface TileMeasureReads {
  /** How many resting heart rate readings the account has. */
  restingCount: number;
  /** The account's HRV measure, resolved on the server (`tiles.hrvMeasure`). */
  hrvMeasure: HrvMeasure | null | undefined;
}

/**
 * The name of a tile whose measure depends on the record: pulse or resting
 * heart rate, HRV as RMSSD or SDNN. The tile, its chart and its switch under
 * Settings > Dashboard all take it here, so the switch names what the tile
 * shows.
 */
export function measureTileName(
  widget: "pulse" | "hrv",
  { restingCount, hrvMeasure }: TileMeasureReads,
  t: (key: string) => string,
): MetricName {
  if (widget === "hrv") {
    return metricName(hrvMeasure ?? "HEART_RATE_VARIABILITY", t);
  }
  const measure = pulseTileMeasure(restingCount);
  return measure === "PULSE"
    ? { full: t("dashboard.pulse"), short: t("dashboard.pulseShort") }
    : metricName(measure, t);
}
