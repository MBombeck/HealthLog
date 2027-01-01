/**
 * The shape of an openScale CSV export, read from its header alone: which
 * generation wrote it, where the date and the weight are, and what each value
 * column becomes. Pure and free of the database, so the CSV sheet can tell an
 * openScale export from a HealthLog measurement file on the client and send
 * it to its own route (`openscale-csv.ts`).
 */
import type { MeasurementType } from "@/generated/prisma/client";
import type { DecimalMark } from "@/lib/import/csv-values";
import { ownValue } from "@/lib/own-key";
import type { OPENSCALE_COLUMN_SKIPS } from "@/lib/validations/record-import";

export type Skip = (typeof OPENSCALE_COLUMN_SKIPS)[number];
export type Format = "current" | "legacy";

/** A header cell as both generations compare: `VISCERAL_FAT` = `visceralFat`. */
const fold = (header: string) => header.toUpperCase().replace(/[^A-Z0-9]/g, "");

export interface OpenscaleMetric {
  type: MeasurementType;
  /** openScale gives a percent of the body; HealthLog keeps kilograms. */
  percentOfWeight?: true;
}

/** Columns that hold a measurement HealthLog keeps, by folded header. */
const METRICS: Record<string, OpenscaleMetric> = {
  WEIGHT: { type: "WEIGHT" },
  BMI: { type: "BODY_MASS_INDEX" },
  BODYFAT: { type: "BODY_FAT" },
  FAT: { type: "BODY_FAT" },
  WATER: { type: "TOTAL_BODY_WATER", percentOfWeight: true },
  MUSCLE: { type: "MUSCLE_MASS", percentOfWeight: true },
  BONE: { type: "BONE_MASS" },
  LBM: { type: "LEAN_BODY_MASS" },
  LBW: { type: "LEAN_BODY_MASS" },
  VISCERALFAT: { type: "VISCERAL_FAT" },
  WAIST: { type: "WAIST_CIRCUMFERENCE" },
  WHTR: { type: "WAIST_TO_HEIGHT" },
  HEARTRATE: { type: "PULSE" },
};

const SKIPPED: Record<string, Skip> = {
  BMR: "estimate",
  TDEE: "estimate",
  CALIPER: "estimate",
};

/**
 * The metric an openScale name stands for: a column of the export or a key of
 * the webhook (`visceral_fat`). Undefined for one HealthLog does not keep.
 */
export function openscaleMetric(name: string): OpenscaleMetric | undefined {
  return ownValue(METRICS, fold(name));
}

/** Every type an openScale weigh-in can hold. */
export const OPENSCALE_TYPES: readonly MeasurementType[] = [
  ...new Set(Object.values(METRICS).map((metric) => metric.type)),
];

/** Columns that are not a value: time, provenance, free text. */
const STRUCTURAL = new Set([
  "DATE",
  "TIME",
  "DATETIME",
  "SOURCE",
  "USER",
  "COMMENT",
]);

export interface Column {
  index: number;
  column: string;
  type: MeasurementType | null;
  percentOfWeight: boolean;
  skip: Skip | null;
  values: number;
}

export interface OpenscaleLayout {
  format: Format;
  /** The decimal mark: a point, or a comma in a `;`-separated file. */
  decimal: DecimalMark;
  date: number;
  time: number | undefined;
  weight: number | undefined;
  columns: Column[];
}

/** The layout of an openScale header, or null for any other file. */
export function openscaleLayout(
  header: readonly string[],
  decimal: DecimalMark = "dot",
): OpenscaleLayout | null {
  const folded = header.map(fold);
  const at = (name: string) => {
    const i = folded.indexOf(name);
    return i < 0 ? undefined : i;
  };
  const weight = at("WEIGHT");
  const dateTime = at("DATETIME");
  const date = at("DATE");
  const time = at("TIME");
  let format: Format;
  if (date !== undefined && time !== undefined) format = "current";
  else if (dateTime !== undefined) format = "legacy";
  else return null;
  if (weight === undefined) return null;
  const columns: Column[] = [];
  const seen = new Set<string>();
  folded.forEach((name, index) => {
    if (name === "" || STRUCTURAL.has(name) || seen.has(name)) return;
    seen.add(name);
    const metric = openscaleMetric(name);
    columns.push({
      index,
      column: header[index]!.trim(),
      type: metric?.type ?? null,
      percentOfWeight: metric?.percentOfWeight === true,
      skip: metric ? null : (ownValue(SKIPPED, name) ?? "no_metric"),
      values: 0,
    });
  });
  return {
    format,
    decimal,
    date: format === "current" ? date! : dateTime!,
    time: format === "current" ? time : undefined,
    weight,
    columns,
  };
}

/**
 * Whether a file's first line is an openScale header, separated by commas as
 * openScale writes it, or by semicolons or tabs as a spreadsheet saves it
 * again.
 */
export function isOpenscaleHeader(firstLine: string): boolean {
  const cells = firstLine
    .replace(/^\uFEFF/, "")
    .split(/[,;\t]/)
    .map((c) => c.trim().replace(/^"|"$/g, ""));
  return openscaleLayout(cells) !== null;
}
