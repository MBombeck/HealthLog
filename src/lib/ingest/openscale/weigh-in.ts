/**
 * One weigh-in from openScale-sync as the values HealthLog stores.
 *
 * Which name is which metric, the conversion to kilograms and the ids are the
 * CSV import's (`openscale-layout.ts`, `openscale-reading.ts`); here is only
 * where the webhook puts a figure and in which unit. Weight, body fat, water
 * and muscle are read from the top of the message, where the app has already
 * turned them into kilograms and percent of the body whatever unit openScale
 * shows. Everything else is read from `values` by its key, in the base unit
 * the app names beside it.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { openscaleMetric } from "@/lib/import/openscale-layout";
import {
  openscaleExternalId,
  openscaleValue,
} from "@/lib/import/openscale-reading";
import { importValue } from "@/lib/integrations/import-value";
import { ownRecord } from "@/lib/own-key";
import {
  wallClockInTz,
  zonedWallClockToUtc,
  type WallClockParts,
} from "@/lib/tz/wall-clock";
import { ENTRY_INSTANT_CLOCK_SKEW_MS } from "@/lib/validations/entry-instant";
import type { OpenscaleWeighIn } from "@/lib/validations/openscale-webhook";

export interface WeighInValue {
  type: MeasurementType;
  value: number;
  measuredAt: Date;
  externalId: string;
}

export interface ReadWeighIn {
  measuredAt: Date;
  values: WeighInValue[];
  /** Every metric the weigh-in names, one with a refused value included. */
  named: Set<MeasurementType>;
  skipped: Record<string, number>;
}

const TOP_LEVEL = ["weight", "body_fat", "water", "muscle"] as const;
const TOP_LEVEL_TYPES = new Set(
  TOP_LEVEL.map((key) => openscaleMetric(key)?.type),
);

/** The unit each metric read from `values` comes in; none for a bare number. */
const UNITS: Partial<Record<MeasurementType, string>> = {
  BONE_MASS: "kg",
  LEAN_BODY_MASS: "kg",
  WAIST_CIRCUMFERENCE: "cm",
  PULSE: "/min",
};

/** Two decimals like every synced value; a ratio near 0.5 needs four. */
const places = (type: MeasurementType) => (type === "WAIST_TO_HEIGHT" ? 4 : 2);

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/**
 * The weigh-in's local time as the CSV export writes it. An hour the clock
 * runs through twice reads the same both times, so its second pass is marked:
 * otherwise a weigh-in then would replace one an hour earlier.
 */
function localStamp(at: Date, tz: string): string {
  const p: WallClockParts = wallClockInTz(at, tz);
  const stamp = `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
  const firstPass = zonedWallClockToUtc(p, tz).getTime();
  return at.getTime() - firstPass >= 60_000 ? `${stamp}+` : stamp;
}

export function readWeighIn(
  weighIn: OpenscaleWeighIn,
  { tz, now }: { tz: string; now: Date },
): ReadWeighIn {
  const measuredAt = new Date(weighIn.date);
  const values: WeighInValue[] = [];
  const named = new Set<MeasurementType>();
  const skipped = ownRecord<number>();
  const leaveOut = (reason: string) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };
  if (measuredAt.getTime() > now.getTime() + ENTRY_INSTANT_CLOCK_SKEW_MS) {
    leaveOut("future_date");
    return { measuredAt, values, named, skipped };
  }
  const stamp = localStamp(measuredAt, tz);

  const take = (key: string, read: number, unit?: string) => {
    const metric = openscaleMetric(key);
    if (!metric || named.has(metric.type)) return;
    named.add(metric.type);
    if (unit !== undefined && unit !== (UNITS[metric.type] ?? unit)) {
      return leaveOut("unknown_unit");
    }
    const stored = openscaleValue(metric, read, weighIn.weight);
    if (!stored.ok) return leaveOut(stored.reason);
    values.push({
      type: metric.type,
      value: importValue(stored.value, places(metric.type)),
      measuredAt,
      externalId: openscaleExternalId(metric.type, stamp),
    });
  };

  for (const key of TOP_LEVEL) {
    const read = weighIn[key];
    // Versions before 0.6.4 wrote 0 for a figure openScale does not have.
    if (read != null && read !== 0) take(key, read);
  }
  for (const { key, unit, value } of weighIn.values ?? []) {
    if (value == null || TOP_LEVEL_TYPES.has(openscaleMetric(key)?.type)) {
      continue;
    }
    take(key, value, unit ?? "");
  }
  return { measuredAt, values, named, skipped };
}
