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
 * conversion openScale itself makes when its unit is switched. openScale 2
 * kept bone in kg, and it lands as bone mass. openScale 3's `BONE` is not
 * imported: its export gives a share of body weight, and HealthLog's bone
 * mass is kilograms of mineral, which no fixed factor turns it into.
 * A figure openScale computes from a formula (BMR, TDEE, caliper fat) is not
 * a measurement and is not imported either. Every value column the file
 * fills is listed on the check with what it becomes or why it does not.
 *
 * Each value is stored under source `IMPORT` with the identity
 * `openscale:<type>:<wall clock>`, the file's own local date and time
 * (`2025-03-01T07:12:00`), so a re-upload, a later export repeating older
 * weigh-ins, or the same file read in another zone finds what it wrote. Two
 * rows of one minute with different values keep the first and refuse the
 * second (`conflicting_value`). A value the record already holds
 * from another source (the same metric within a minute, the same value) is
 * a duplicate, not a second reading. A value deleted in HealthLog comes
 * back, as on every file import (`importRevives`).
 */
import { prisma } from "@/lib/db";
import {
  readCsvRecords,
  type CsvDelimiter,
  type CsvRecord,
} from "@/lib/import/csv-stream";
import {
  dateOrderSignal,
  parseCsvDate,
  parseLocaleNumber,
  type DateOrder,
} from "@/lib/import/csv-values";
import { accountDayMonthOrder } from "@/lib/format-locale";
import { localeFromLanguageTag } from "@/lib/i18n/config";
import {
  writeImportedMeasurements,
  type ImportedMeasurement,
} from "@/lib/import/file-import/write-measurements";
import { importZone } from "@/lib/import/import-zone";
import { importValue } from "@/lib/integrations/import-value";
import {
  openscaleLayout,
  type OpenscaleLayout,
} from "@/lib/import/openscale-layout";
import {
  RecordImportRefusal,
  RecordImportReport,
} from "@/lib/import/record-import-report";
import {
  expectedRange,
  validateMeasurementRange,
} from "@/lib/measurements/value-ranges";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import { importRevives } from "@/lib/sync/tombstone-repost";
import type {
  OpenscaleCsvQuery,
  RecordImportResult,
} from "@/lib/validations/record-import";

export const OPENSCALE_CSV_MAX_ROWS = 20_000;

/** Two readings of one metric this close and equal are the same weigh-in. */
export const SAME_READING_WINDOW_MS = 60_000;

const LOOKUP_CHUNK = 200;

/** One value of a row, read and checked, before anything is written. */
interface PendingValue extends ImportedMeasurement {
  line: number;
}

type RowRefusal = {
  reason: RecordImportResult["errors"][number]["reason"];
  field?: string;
  expected?: RecordImportResult["errors"][number]["expected"];
};

/**
 * A cell as a number, `null` when openScale left it empty: a blank cell, and
 * in openScale 2, which wrote `0.0` for a measurement it did not take, zero.
 *
 * A `;` file is one a spreadsheet saved again, mostly with decimal commas;
 * a cell there without a comma is read with a point, unless it could be a
 * thousands group (`1.234`), which is refused as ambiguous.
 */
function cellNumber(
  raw: string,
  layout: Pick<OpenscaleLayout, "format" | "decimal">,
): number | "invalid_number" | "ambiguous_number" | null {
  const { format } = layout;
  const cell = raw.trim();
  if (cell === "") return null;
  if (layout.decimal === "comma" && !cell.includes(",")) {
    if (/^[+-]?\d{1,3}\.\d{3}$/.test(cell)) return "ambiguous_number";
  }
  const mark =
    layout.decimal === "comma" && cell.includes(",") ? "comma" : "dot";
  const parsed = parseLocaleNumber(cell, mark);
  if (!parsed.ok) return parsed.reason;
  return format === "legacy" && parsed.value === 0 ? null : parsed.value;
}

/**
 * The order a date cell is written in. openScale writes `yyyy-MM-dd` (and
 * openScale 2 at first `dd.MM.yyyy`); a spreadsheet that saved the file again
 * writes its own: `01.07.2025` is day first wherever it is written, and a
 * slashed date takes the file's order (`slashOrder`), which the importer
 * reads once from the whole column (`dateOrderSignal`) or, where no cell
 * decides it, from the account's date format. `null` when neither says.
 */
function dateOrderOf(
  cell: string,
  slashOrder: "dmy" | "mdy" | null,
): DateOrder | null {
  if (/^\d{4}-/.test(cell)) return "iso";
  if (/^\d{1,2}\.\d{1,2}\./.test(cell)) return "dmy";
  if (!/^\d{1,2}[/-]\d{1,2}[/-]/.test(cell)) return "iso";
  return slashOrder;
}

/**
 * The order of the file's slashed dates: what its column says
 * (`dateOrderSignal`), else the account's date format. A column that says
 * both, or an account that writes year first, leaves it `null`, and those
 * rows are refused with `date_order_unknown`.
 */
async function fileSlashOrder(
  userId: string,
  dates: string[],
): Promise<"dmy" | "mdy" | null> {
  const slashed = dates.filter((d) => /^\d{1,2}[/-]\d{1,2}[/-]/.test(d));
  if (slashed.length === 0) return null;
  const signal = dateOrderSignal(slashed);
  if (signal === "dmy" || signal === "mdy") return signal;
  if (signal === "conflict") return null;
  const account = await prisma.user.findUnique({
    where: { id: userId },
    select: { dateFormat: true, locale: true },
  });
  if (!account) return null;
  return accountDayMonthOrder(
    account.dateFormat,
    localeFromLanguageTag(account.locale) ?? "en",
  );
}

/** The part of a date cell before its time, as the import reads it. */
const datePartOf = (raw: string) => raw.split(/[ T]/)[0]!;

/**
 * The weigh-in's wall-clock time as the file writes it, `YYYY-MM-DDTHH:mm:ss`
 * without a zone. A value's identity is built on it, not on the instant: the
 * instant depends on the zone the file is read in, and the same export read
 * after a move or with another zone chosen must find what it wrote.
 */
function wallClock(dateKey: string, time: string): string {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(time);
  const pad = (n: string | undefined) => (n ?? "0").padStart(2, "0");
  return `${dateKey}T${pad(m?.[1])}:${pad(m?.[2])}:${pad(m?.[3])}`;
}

/** One record → its values and its refusals; counts the filled columns. */
export function readOpenscaleRow(
  record: Pick<CsvRecord, "line" | "fields">,
  layout: OpenscaleLayout,
  opts: {
    timezone: string;
    now: Date;
    /** The file's order for a slashed date; `null` when nothing says. */
    slashOrder?: "dmy" | "mdy" | null;
  },
): { values: PendingValue[]; refusals: RowRefusal[] } {
  const cell = (i: number | undefined) =>
    i === undefined ? "" : (record.fields[i] ?? "").trim();
  const rawDate = cell(layout.date);
  // A weigh-in without a time of day is read at noon in the import's zone,
  // in both generations, so it stays on the day the file names.
  const time =
    layout.format === "current"
      ? cell(layout.time) || "12:00"
      : (/\d{1,2}:\d{2}(?::\d{2})?/.exec(rawDate)?.[0] ?? "12:00");
  const datePart = datePartOf(rawDate);
  const order = dateOrderOf(datePart, opts.slashOrder ?? null);
  if (order === null) {
    return {
      values: [],
      refusals: [{ reason: "date_order_unknown", field: "date" }],
    };
  }
  const date = parseCsvDate(datePart, time, {
    order,
    timezone: opts.timezone,
  });
  if (!date.ok)
    return { values: [], refusals: [{ reason: date.reason, field: "date" }] };
  if (date.instant.getTime() > opts.now.getTime()) {
    return { values: [], refusals: [{ reason: "future_date", field: "date" }] };
  }
  const measuredAt = date.instant;
  const stamp = wallClock(date.dateKey, time);

  const weightCell = cellNumber(cell(layout.weight), layout);
  const weight = typeof weightCell === "number" ? weightCell : null;
  const values: PendingValue[] = [];
  const refusals: RowRefusal[] = [];
  for (const column of layout.columns) {
    const read = cellNumber(cell(column.index), layout);
    if (read === null) continue;
    column.values += 1;
    if (column.type === null) continue;
    if (typeof read === "string") {
      refusals.push({ reason: read, field: column.type });
      continue;
    }
    let value = read;
    if (column.percentOfWeight) {
      if (weight === null) {
        // An unreadable weight is refused on its own column already.
        refusals.push(
          typeof weightCell === "string"
            ? { reason: weightCell, field: "WEIGHT" }
            : { reason: "missing_weight", field: column.type },
        );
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
      externalId: `openscale:${column.type}:${stamp}`,
    });
  }
  if (values.length === 0 && refusals.length === 0) {
    refusals.push({ reason: "missing_value", field: "value" });
  }
  const listed = new Set<string>();
  return {
    values,
    refusals: refusals.filter((r) => {
      const key = `${r.reason}|${r.field ?? ""}|${r.expected?.type ?? ""}`;
      return !listed.has(key) && listed.add(key) !== undefined;
    }),
  };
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
  // The whole file is read before the first row is: a slashed date's order
  // is the column's (bounded by `maxBytes`).
  const records: CsvRecord[] = [];

  // openScale writes commas and a decimal point; the same export saved
  // again by a spreadsheet in a comma-decimal locale has `;` and `81,2`.
  let delimiter: CsvDelimiter | null = null;
  for await (const record of readCsvRecords(args.stream, {
    maxBytes: args.maxBytes,
    onDelimiter: (d) => {
      delimiter = d;
    },
  })) {
    if (layout === null) {
      layout = openscaleLayout(
        record.fields,
        delimiter === ";" ? "comma" : "dot",
      );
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
    records.push(record);
  }
  if (layout === null) throw new RecordImportRefusal("import.openscale.empty");
  const fileLayout: OpenscaleLayout = layout;

  // A slashed date's order is the file's: read once from the whole column,
  // and only where no cell decides it from the account's date format.
  const slashOrder = await fileSlashOrder(
    args.userId,
    records.map((r) => datePartOf((r.fields[fileLayout.date] ?? "").trim())),
  );
  for (const record of records) {
    const row = readOpenscaleRow(record, fileLayout, {
      timezone: zone,
      now,
      slashOrder,
    });
    if (row.refusals.length > 0) refused.set(record.line, row.refusals);
    pending.push(...row.values);
  }

  // A value repeated within the file (two rows of one minute) is one value.
  const firsts = new Map<string, PendingValue>();
  const repeats: PendingValue[] = [];
  for (const v of pending) {
    const key = `${v.type}|${v.externalId}`;
    const first = firsts.get(key);
    if (!first) firsts.set(key, v);
    else if (sameValue(first.value, v.value)) repeats.push(v);
    else {
      // The same minute with another value: not a repeat, and not stored.
      const list = refused.get(v.line) ?? [];
      list.push({ reason: "conflicting_value", field: v.type });
      refused.set(v.line, list);
    }
  }
  const held = await alreadyHeld(userId, [...firsts.values()]);
  const fresh = [...firsts.values()].filter((v) => !held.has(v));

  // Every row counts once, as the other spreadsheet imports count it: a
  // row with a value to write is inserted, one whose every value the record
  // holds is a duplicate, one with nothing to store is failed. A value
  // refused beside stored ones is listed under its row and counted in
  // `skippedValues`; a row passed every check (`valid`) when it counts as
  // written or as a duplicate and nothing in it was refused.
  const freshLines = new Set(fresh.map((v) => v.line));
  const heldLines = new Set([...repeats, ...held].map((v) => v.line));
  for (const line of heldLines) {
    if (!freshLines.has(line)) report.duplicate(line);
  }
  for (const line of new Set([...freshLines, ...heldLines])) {
    if (!refused.has(line)) report.valid += 1;
  }
  for (const [line, refusals] of refused) {
    const counted = freshLines.has(line) || heldLines.has(line);
    refusals.forEach((r, n) => {
      if (counted) report.skipValue(line, r.reason, r.field, r.expected);
      else if (n === 0) report.fail(line, r.reason, r.field, r.expected);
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
