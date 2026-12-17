/**
 * Import of an openScale CSV export.
 *
 * openScale writes two generations of export, both read here by their header:
 *
 *   - `current` (openScale 3): `DATE` (`yyyy-MM-dd`) and `TIME` (`HH:mm`,
 *     `HH:mm:ss`) in the phone's zone, then one upper-case column per
 *     measurement (`WEIGHT`, `BODY_FAT`, `WATER`, …), a blank cell where the
 *     weigh-in has no value;
 *   - `legacy` (openScale 2): `dateTime` (`yyyy-MM-dd HH:mm`, older files
 *     `dd.MM.yyyy HH:mm`), then lower-case columns (`weight`, `fat`, `water`,
 *     `lbm` or `lbw`, …), with `0.0` where there is no value.
 *
 * Units are openScale's defaults, the ones its own code writes: weight and
 * lean mass in kg, fat, water and muscle in percent of body weight, lengths
 * in cm. Water and muscle become kilograms with the row's own weight, the
 * conversion openScale itself makes when its unit is switched. Bone is not
 * imported: the export gives it as a share of body weight, and HealthLog's
 * bone mass is kilograms of mineral, which no fixed factor turns it into.
 * A figure openScale computes from a formula (BMR, TDEE, caliper fat) is not
 * a measurement and is not imported either. Every value column the file
 * fills is listed on the check with what it becomes or why it does not.
 *
 * Each value is stored under source `IMPORT` with the identity
 * `openscale:<type>:<instant>`, so a re-upload, or a later export repeating
 * older weigh-ins, finds what it wrote. A value the record already holds
 * from another source (the same metric within a minute, the same value) is
 * a duplicate, not a second reading. A value deleted in HealthLog comes
 * back, as on every file import (`importRevives`).
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { readCsvRecords, type CsvRecord } from "@/lib/import/csv-stream";
import { parseCsvDate, parseLocaleNumber } from "@/lib/import/csv-values";
import {
  writeImportedMeasurements,
  type ImportedMeasurement,
} from "@/lib/import/file-import/write-measurements";
import { importZone } from "@/lib/import/import-zone";
import { importValue } from "@/lib/integrations/import-value";
import {
  RecordImportRefusal,
  RecordImportReport,
} from "@/lib/import/record-import-report";
import {
  expectedRange,
  validateMeasurementRange,
} from "@/lib/measurements/value-ranges";
import { ownValue } from "@/lib/own-key";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import { importRevives } from "@/lib/sync/tombstone-repost";
import type {
  OPENSCALE_COLUMN_SKIPS,
  OpenscaleCsvQuery,
  RecordImportResult,
} from "@/lib/validations/record-import";

export const OPENSCALE_CSV_MAX_ROWS = 20_000;

/** Two readings of one metric this close and equal are the same weigh-in. */
export const SAME_READING_WINDOW_MS = 60_000;

const LOOKUP_CHUNK = 200;

type Skip = (typeof OPENSCALE_COLUMN_SKIPS)[number];
type Format = "current" | "legacy";

/** A header cell as both generations compare: `VISCERAL_FAT` = `visceralFat`. */
const fold = (header: string) => header.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Columns that hold a measurement HealthLog keeps, by folded header. */
const METRICS: Record<
  string,
  { type: MeasurementType; percentOfWeight?: true }
> = {
  WEIGHT: { type: "WEIGHT" },
  BMI: { type: "BODY_MASS_INDEX" },
  BODYFAT: { type: "BODY_FAT" },
  FAT: { type: "BODY_FAT" },
  WATER: { type: "TOTAL_BODY_WATER", percentOfWeight: true },
  MUSCLE: { type: "MUSCLE_MASS", percentOfWeight: true },
  LBM: { type: "LEAN_BODY_MASS" },
  LBW: { type: "LEAN_BODY_MASS" },
  VISCERALFAT: { type: "VISCERAL_FAT" },
  WAIST: { type: "WAIST_CIRCUMFERENCE" },
  WHTR: { type: "WAIST_TO_HEIGHT" },
  HEARTRATE: { type: "PULSE" },
};

const SKIPPED: Record<string, Skip> = {
  BONE: "bone_percent",
  BMR: "estimate",
  TDEE: "estimate",
  CALIPER: "estimate",
};

/** Columns that are not a value: time, provenance, free text. */
const STRUCTURAL = new Set([
  "DATE",
  "TIME",
  "DATETIME",
  "SOURCE",
  "USER",
  "COMMENT",
]);

interface Column {
  index: number;
  column: string;
  type: MeasurementType | null;
  percentOfWeight: boolean;
  skip: Skip | null;
  values: number;
}

export interface OpenscaleLayout {
  format: Format;
  date: number;
  time: number | undefined;
  weight: number | undefined;
  columns: Column[];
}

/** The layout of an openScale header, or null for any other file. */
export function openscaleLayout(
  header: readonly string[],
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
    const metric = ownValue(METRICS, name);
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
    date: format === "current" ? date! : dateTime!,
    time: format === "current" ? time : undefined,
    weight,
    columns,
  };
}

/** One value of a row, read and checked, before anything is written. */
interface PendingValue extends ImportedMeasurement {
  line: number;
}

type RowRefusal = {
  reason: RecordImportResult["errors"][number]["reason"];
  field?: string;
  expected?: RecordImportResult["errors"][number]["expected"];
};

/** A cell as a number, `null` when openScale left it empty (blank or 0). */
function cellNumber(raw: string): number | "invalid" | null {
  const cell = raw.trim();
  if (cell === "") return null;
  const parsed = parseLocaleNumber(cell, "dot");
  if (!parsed.ok) return "invalid";
  return parsed.value === 0 ? null : parsed.value;
}

/** One record → its values and its refusals; counts the filled columns. */
export function readOpenscaleRow(
  record: Pick<CsvRecord, "line" | "fields">,
  layout: OpenscaleLayout,
  opts: { timezone: string; now: Date },
): { values: PendingValue[]; refusals: RowRefusal[] } {
  const cell = (i: number | undefined) =>
    i === undefined ? "" : (record.fields[i] ?? "").trim();
  const rawDate = cell(layout.date);
  const date =
    layout.format === "current"
      ? parseCsvDate(rawDate, cell(layout.time) || "12:00", {
          order: "iso",
          timezone: opts.timezone,
        })
      : parseCsvDate(rawDate, undefined, {
          order: /^\d{4}-/.test(rawDate) ? "iso" : "dmy",
          timezone: opts.timezone,
        });
  if (!date.ok)
    return { values: [], refusals: [{ reason: date.reason, field: "date" }] };
  if (date.instant.getTime() > opts.now.getTime()) {
    return { values: [], refusals: [{ reason: "future_date", field: "date" }] };
  }
  const measuredAt = date.instant;

  const weightCell = cellNumber(cell(layout.weight));
  const weight = typeof weightCell === "number" ? weightCell : null;
  const values: PendingValue[] = [];
  const refusals: RowRefusal[] = [];
  for (const column of layout.columns) {
    const read = cellNumber(cell(column.index));
    if (read === null) continue;
    column.values += 1;
    if (column.type === null) continue;
    if (read === "invalid") {
      refusals.push({ reason: "invalid_number", field: column.type });
      continue;
    }
    let value = read;
    if (column.percentOfWeight) {
      if (weight === null) {
        refusals.push({ reason: "missing_weight", field: column.type });
        continue;
      }
      value = importValue((read * weight) / 100);
    }
    if (validateMeasurementRange(column.type, value) !== null) {
      const range = expectedRange(column.type);
      refusals.push({
        reason: "out_of_range",
        ...(range ? { expected: { type: column.type, ...range } } : {}),
      });
      continue;
    }
    values.push({
      line: record.line,
      type: column.type,
      value,
      measuredAt,
      externalId: `openscale:${column.type}:${measuredAt.toISOString()}`,
    });
  }
  if (values.length === 0 && refusals.length === 0) {
    refusals.push({ reason: "missing_value", field: "value" });
  }
  return { values, refusals };
}

/** Equal as two exports of one reading are: the same to two decimals. */
function sameValue(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.005 + Math.abs(a) * 1e-6;
}

/**
 * The values this import would repeat: its own earlier import (live), or a
 * reading of the same metric, the same value, within a minute, from any other
 * source. A row of this import's identity that was deleted is not repeated:
 * the file brings it back.
 */
async function alreadyHeld(
  userId: string,
  values: readonly PendingValue[],
): Promise<Set<PendingValue>> {
  const held = new Set<PendingValue>();
  for (let i = 0; i < values.length; i += LOOKUP_CHUNK) {
    const chunk = values.slice(i, i + LOOKUP_CHUNK);
    const own = await prisma.measurement.findMany({
      where: {
        userId,
        source: "IMPORT",
        externalId: { in: chunk.map((v) => v.externalId) },
      },
      select: { type: true, externalId: true, deletedAt: true },
    });
    const ownLive = new Set(
      own
        .filter((row) => !importRevives(row, "file-import"))
        .map((row) => `${row.type}|${row.externalId}`),
    );
    const near = await prisma.measurement.findMany({
      where: {
        userId,
        deletedAt: null,
        OR: chunk.map((v) => ({
          type: v.type,
          measuredAt: {
            gte: new Date(v.measuredAt.getTime() - SAME_READING_WINDOW_MS),
            lte: new Date(v.measuredAt.getTime() + SAME_READING_WINDOW_MS),
          },
        })),
      },
      select: {
        type: true,
        measuredAt: true,
        value: true,
        source: true,
        externalId: true,
      },
      // dense-take: each value's window is two minutes; a stream of up to one
      // reading a second fills at most 121 rows of it, under 125 per value.
      take: LOOKUP_CHUNK * 125,
    });
    for (const v of chunk) {
      if (ownLive.has(`${v.type}|${v.externalId}`)) {
        held.add(v);
        continue;
      }
      const t = v.measuredAt.getTime();
      if (
        near.some(
          (row) =>
            row.type === v.type &&
            !(row.source === "IMPORT" && row.externalId === v.externalId) &&
            Math.abs(row.measuredAt.getTime() - t) <= SAME_READING_WINDOW_MS &&
            sameValue(row.value, v.value),
        )
      ) {
        held.add(v);
      }
    }
  }
  return held;
}

export async function importOpenscaleCsv(args: {
  userId: string;
  tz: string;
  stream: ReadableStream<Uint8Array>;
  maxBytes: number;
  query: OpenscaleCsvQuery;
  now?: Date;
  onWritten?: (rows: number) => void;
}): Promise<RecordImportResult> {
  const { userId, query } = args;
  const zone = importZone(query.timezone, args.tz);
  const report = new RecordImportReport("openscale", query.dryRun);
  const now = args.now ?? new Date();
  let layout: OpenscaleLayout | null = null;
  const pending: PendingValue[] = [];
  const refused = new Map<number, RowRefusal[]>();

  for await (const record of readCsvRecords(args.stream, {
    maxBytes: args.maxBytes,
    delimiter: ",",
  })) {
    if (layout === null) {
      layout = openscaleLayout(record.fields);
      if (layout === null) {
        throw new RecordImportRefusal("import.openscale.not_openscale");
      }
      continue;
    }
    report.rows += 1;
    if (report.rows > OPENSCALE_CSV_MAX_ROWS) {
      report.fail(record.line, "row_limit");
      continue;
    }
    if (record.oversized) {
      report.fail(record.line, "oversized_row");
      continue;
    }
    const row = readOpenscaleRow(record, layout, { timezone: zone, now });
    if (row.refusals.length > 0) refused.set(record.line, row.refusals);
    if (row.values.length > 0) report.valid += 1;
    pending.push(...row.values);
  }
  if (layout === null) throw new RecordImportRefusal("import.openscale.empty");

  // A value repeated within the file (two rows of one minute) is one value.
  const firsts = new Map<string, PendingValue>();
  const repeats: PendingValue[] = [];
  for (const v of pending) {
    const key = `${v.type}|${v.externalId}`;
    if (firsts.has(key)) repeats.push(v);
    else firsts.set(key, v);
  }
  const held = await alreadyHeld(userId, [...firsts.values()]);
  const fresh = [...firsts.values()].filter((v) => !held.has(v));

  // Every row counts once, as the other spreadsheet imports count it: a
  // row with a value to write is inserted, one whose every value the record
  // holds is a duplicate, one with nothing to store is failed. A value
  // refused beside stored ones is listed under its row, not counted.
  const freshLines = new Set(fresh.map((v) => v.line));
  const heldLines = new Set([...repeats, ...held].map((v) => v.line));
  for (const line of heldLines) {
    if (!freshLines.has(line)) report.duplicate(line);
  }
  for (const [line, refusals] of refused) {
    const counted = freshLines.has(line) || heldLines.has(line);
    refusals.forEach((r, n) => {
      if (n === 0 && !counted) report.fail(line, r.reason, r.field, r.expected);
      else report.list(line, r.reason, r.field, r.expected);
    });
  }

  if (query.dryRun) {
    report.inserted = freshLines.size;
  } else if (fresh.length > 0) {
    try {
      await writeImportedMeasurements(userId, fresh, {
        imported: (_key, count = 1) => args.onWritten?.(count),
        duplicate: () => {},
        skip: () => {},
        widen: () => {},
      });
      report.inserted = freshLines.size;
    } finally {
      await afterMeasurementMutation(
        userId,
        fresh.map((v) => ({ type: v.type, measuredAt: v.measuredAt })),
        { source: "manual", label: "import.openscale" },
      );
    }
  }

  const byLine = new Map<number, PendingValue[]>();
  for (const v of fresh) {
    const list = byLine.get(v.line) ?? [];
    list.push(v);
    byLine.set(v.line, list);
  }
  for (const [line, values] of byLine) {
    report.addPreview({
      line,
      measuredAt: values[0]!.measuredAt.toISOString(),
      ...Object.fromEntries(values.map((v) => [v.type, v.value])),
    });
  }

  return report.toResult({
    openscale: {
      format: layout.format,
      columns: layout.columns
        .filter((c) => c.values > 0)
        .map((c) => ({
          column: c.column,
          type: c.type,
          values: c.values,
          skip: c.skip,
        })),
    },
  });
}
