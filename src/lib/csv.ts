/**
 * CSV writing: RFC 4180 cells with the spreadsheet formula-injection guard.
 *
 * Its own module because the admin audit log writes its CSV in the browser:
 * reached through `@/lib/export`, that download pulled the export formatters
 * and the sleep-night collapse (and zod, through their measurement schemas)
 * into the admin bundle. `@/lib/export` re-exports both names for the export
 * routes.
 */
import { ownValue } from "@/lib/own-key";

export interface ExportableRecord {
  [key: string]: unknown;
}

/**
 * Convert records to CSV string.
 *
 * The first record's keys define the column order (callers should pass
 * a stable shape — see `buildAuditLogCsvRecords`). When `headerLabels`
 * is provided, those strings replace the object-key header row so the
 * exported CSV can carry translated column titles without changing
 * the record-key contract that drives the columns.
 *
 * Escapes RFC 4180 special characters: commas, double quotes, line
 * breaks (`\n` and `\r`). Values containing any of these are wrapped
 * in double quotes with embedded quotes doubled (`"` → `""`).
 *
 * Spreadsheet formula injection (CSV injection): free-TEXT cells whose
 * value starts with `=`, `+`, `-`, `@`, TAB, or CR get a leading `'`
 * (the OWASP single-quote neutralisation — Excel / LibreOffice /
 * Google Sheets treat the cell as text and hide the quote). The guard
 * is scoped to STRING-typed record values only: numeric columns
 * (measurement values, mood scores) stay typed `number` all the way to
 * this function, so a negative reading exports as `-5.2`, never
 * `'-5.2`. The text columns are where third-party content can land —
 * mood `note` originates from user input, measurement `notes`
 * from arbitrary clients — and a crafted `=HYPERLINK(...)` /
 * `=cmd|...` there must not execute when an operator opens the export.
 */
export function toCSV(
  records: ExportableRecord[],
  headerLabels?: Record<string, string>,
): string {
  if (records.length === 0) return "";

  const headers = Object.keys(records[0]);
  const headerLine = headerLabels
    ? headers
        .map((h) =>
          escapeCsvCell(
            neutraliseFormulaPrefix(ownValue(headerLabels, h) ?? h),
          ),
        )
        .join(",")
    : headers.map(escapeCsvCell).join(",");
  const lines = [headerLine];

  for (const record of records) {
    const values = headers.map((h) => {
      const val = ownValue(record, h);
      if (val === null || val === undefined) return "";
      if (val instanceof Date) return escapeCsvCell(val.toISOString());
      // Only genuine TEXT cells get the formula-prefix guard; numbers /
      // booleans stringify verbatim so numeric columns are never mangled.
      const str = String(val);
      return escapeCsvCell(
        typeof val === "string" ? neutraliseFormulaPrefix(str) : str,
      );
    });
    lines.push(values.join(","));
  }

  return lines.join("\n");
}

/**
 * OWASP CSV-injection neutralisation: prefix a text cell that starts
 * with a formula trigger (`=`, `+`, `-`, `@`) or a control character
 * Excel interprets as a field continuation (TAB, CR) with a single
 * quote so the spreadsheet renders it as literal text. Applied to
 * string cells only — see `toCSV`.
 */
function neutraliseFormulaPrefix(str: string): string {
  return /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
}

/**
 * RFC 4180 cell escaping. `\r` is treated the same as `\n` so a
 * Windows-newline value (`\r\n`) inside a single field doesn't break
 * row alignment when Excel re-imports the CSV.
 */
function escapeCsvCell(str: string): string {
  if (
    str.includes(",") ||
    str.includes('"') ||
    str.includes("\n") ||
    str.includes("\r")
  ) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}
