/**
 * Reading a file takes time in proportion to its size, whatever it holds.
 *
 * A pattern with two neighbouring repeats takes the square or the cube of a
 * cell's length to say no. One Daylio scale of spaces held the server for
 * eighteen seconds at eighty kilobytes, and an import may be sixteen
 * megabytes. Every file reader is given one long run of repeated characters
 * in each place its format has, first alone and then as a file of the largest
 * size.
 */
import { describe, expect, it } from "vitest";

import { readLabValues } from "@/lib/labs/lab-text-parser";
import { looksLikeLabDocument } from "@/lib/documents/auto-stage-labs";
import { mapFhirLabRecord } from "@/lib/labs/fhir-import/map-observation";
import { parseAutoExportCsv } from "@/lib/medications/import/auto-export-parse";
import type {
  LabsCsvQuery,
  MedicationsCsvQuery,
} from "@/lib/validations/record-import";

import { parseCsvMeasurements } from "../csv-measurements";
import { MAX_FIELD_CHARS, readCsvRecords, textToStream } from "../csv-stream";
import { readDaylioRow } from "../daylio-csv";
import { daylioColumns } from "../daylio-parse";
import { DaylioMoodBook } from "../daylio-vocabulary";
import { normaliseLabRow } from "../labs-csv";
import { normaliseMedicationRow } from "../medications-csv";
import { readOpenscaleRow } from "../openscale-csv";
import { openscaleLayout } from "../openscale-layout";
import { RECORD_IMPORT_MAX_BYTES } from "../record-import-route";

const NOW = new Date("2026-06-01T00:00:00Z");
const TZ = "Europe/Berlin";

const PREFIXES = [
  "",
  "1",
  "a",
  "12:34",
  "2025-03-02",
  "1/2",
  "x: ",
  "http://h",
];
// prettier-ignore
const REPEATED = [
  " ", "\t", "\u00a0", "1", "1 ", "1/", "1.", "1,", ".", ";", "/", "(", "a(",
  "-", "|", "=", ":", "_", "a", "a ", "< ", "<br",
];
const SUFFIXES = ["x", "!", "1/2"];

/** Every shape, `length` characters long. */
const shapes = (
  length: number,
  prefixes = PREFIXES,
  suffixes = SUFFIXES,
): string[] =>
  prefixes.flatMap((prefix) =>
    REPEATED.flatMap((part) =>
      suffixes.map(
        (suffix) =>
          prefix +
          part
            .repeat(Math.ceil(length / part.length))
            .slice(0, length - prefix.length - suffix.length) +
          suffix,
      ),
    ),
  );

/** The best of three, which stops early once it is within `enough`. */
function fastest(run: () => void, enough: number): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 3 && best > enough; i += 1) {
    const start = performance.now();
    run();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

/**
 * The shapes that take longer than `bound` for the wrong reason: half the
 * cell takes less than a third of the time (the square takes a quarter), or
 * the time is far beyond any slow machine. A busy runner alone takes seven
 * times as long for the same linear work.
 */
function slowest(cells: string[], bound: number, read: (cell: string) => void) {
  const over: string[] = [];
  for (const cell of cells) {
    const best = fastest(() => read(cell), bound);
    if (best <= bound) continue;
    const quarter = Math.floor(cell.length / 4);
    const half = cell.slice(0, quarter) + cell.slice(-quarter);
    if (best < bound * 5 && best < fastest(() => read(half), 0) * 3) continue;
    over.push(
      `${Math.round(best)} ms: ${JSON.stringify(cell.slice(0, 16))} … ${JSON.stringify(cell.slice(-4))}`,
    );
    if (over.length > 4) break;
  }
  return over;
}

const DAYLIO_HEADER =
  "full_date,date,weekday,time,mood,activities,scales,note_title,note".split(
    ",",
  );
const OPENSCALE_HEADER = "DATE,TIME,WEIGHT,FAT,BONE".split(",");
const labQuery = {
  dateOrder: "iso",
  decimal: "dot",
  analyte: 0,
  value: 1,
  unit: 2,
  date: 3,
  time: 4,
  referenceLow: 5,
  referenceHigh: 6,
  referenceRange: 7,
  panel: 8,
  note: 9,
} as unknown as LabsCsvQuery;
const medicationQuery = {
  dateOrder: "iso",
  name: 0,
  dose: 1,
  times: 2,
  asNeeded: 3,
  startsOn: 4,
  endsOn: 5,
} as unknown as MedicationsCsvQuery;

/** The readers of a streamed CSV, each with a row it accepts. */
const ROW_READERS: Record<
  string,
  { row: string[]; read: (fields: string[]) => unknown }
> = {
  daylio: {
    row: [
      "2025-03-02",
      "March 2",
      "Sunday",
      "21:15",
      "good",
      "walk",
      "Pain: Mild 2/5",
      "",
      "a",
    ],
    read: (fields) =>
      readDaylioRow({ line: 2, fields }, daylioColumns(DAYLIO_HEADER)!, {
        dateOrder: "iso",
        timezone: TZ,
        now: NOW,
        moods: new DaylioMoodBook({}),
      }),
  },
  labs: {
    row: [
      "Ferritin",
      "80",
      "ng/mL",
      "2025-03-02",
      "08:00",
      "30",
      "400",
      "30 - 400 ng/mL",
      "Blood",
      "a",
    ],
    read: (fields) => normaliseLabRow({ line: 2, fields }, labQuery, TZ, NOW),
  },
  medications: {
    row: ["Ibuprofen", "400 mg", "08:00 20:00", "no", "2025-03-02", ""],
    read: (fields) =>
      normaliseMedicationRow({ line: 2, fields }, medicationQuery, TZ),
  },
  openscale: {
    row: ["2025-03-02", "08:00", "80.1", "20.2", "3.1"],
    read: (fields) =>
      readOpenscaleRow(
        { line: 2, fields },
        openscaleLayout(OPENSCALE_HEADER)!,
        {
          timezone: TZ,
          now: NOW,
        },
      ),
  },
};

// Hundreds of cells and a sixteen megabyte file take longer than the default.
const SLOW = { timeout: 60_000 };

describe.each(Object.entries(ROW_READERS))("%s rows", SLOW, (_, reader) => {
  const { row, read } = reader;
  it("answers one adversarial cell at once, in every column", () => {
    read(row);
    const cells = shapes(MAX_FIELD_CHARS);
    const over = row.flatMap((_cell, column) =>
      slowest(cells, 4, (cell) => read(row.with(column, cell))).map(
        (line) => `column ${column}, ${line}`,
      ),
    );
    expect(over).toEqual([]);
  });

  it("reads a file of the largest size made of such cells", async () => {
    const cells = shapes(MAX_FIELD_CHARS).map((c) => c.replaceAll('"', ""));
    const lines: string[] = [row.join(",")];
    let bytes = 0;
    for (let i = 0; bytes < RECORD_IMPORT_MAX_BYTES - 40_000; i += 1) {
      const line = row
        .with(i % row.length, cells[i % cells.length]!)
        .map((c) => `"${c}"`)
        .join(",");
      bytes += Buffer.byteLength(line) + 1;
      lines.push(line);
    }
    const start = performance.now();
    for await (const record of readCsvRecords(textToStream(lines.join("\n")), {
      maxBytes: RECORD_IMPORT_MAX_BYTES,
    })) {
      read(record.fields);
    }
    expect(performance.now() - start).toBeLessThan(15_000);
  });
});

describe("readers without a cell limit", SLOW, () => {
  // The square of this length is seconds, a pass over it is a millisecond.
  const LONG = 60_000;
  const READERS: Record<string, (text: string) => unknown> = {
    "measurement CSV": (t) => {
      const row = ["WEIGHT", "80", "kg", "2025-03-02T08:00:00Z", "", "", "a"];
      const file = (cells: string[]) =>
        "type,value,unit,measuredAt,glucoseContext,notes,externalId\n" +
        cells.map((c) => `"${c}"`).join(",");
      row.forEach((_cell, i) => parseCsvMeasurements(file(row.with(i, t))));
    },
    "dose history CSV": (t) => {
      const row = [
        "2025-03-02 08:00:00 +0100",
        "2025-03-02 08:00:00 +0100",
        "Ibuprofen",
        "",
        "1",
        "1",
        "count",
        "Taken",
        "No",
      ];
      const file = (cells: string[]) =>
        "Date,Scheduled Date,Medication,Nickname,Dosage,Scheduled Dosage,Unit,Status,Archived\n" +
        cells.map((c) => `"${c}"`).join(",");
      row.forEach((_cell, i) => parseAutoExportCsv(file(row.with(i, t))));
    },
    "document text": (t) => {
      looksLikeLabDocument(t);
      readLabValues(t);
      readLabValues(`Ferritin 80 ng/mL\nDatum: ${t}`);
      readLabValues((t.match(/[^]{1,230}/gu) ?? []).join("\n"), { ocr: true });
    },
    "FHIR observation": (t) => {
      const base = {
        resourceType: "Observation",
        id: "1",
        status: "final",
        code: { text: "Ferritin" },
        effectiveDateTime: "2025-03-02T08:00:00Z",
        valueQuantity: { value: 80, unit: "ng/mL" },
        referenceRange: [{ text: "30 - 400" }],
      };
      for (const resource of [
        { ...base, id: t },
        { ...base, code: { text: t } },
        { ...base, effectiveDateTime: t },
        { ...base, valueQuantity: { value: 80, unit: t } },
        { ...base, valueQuantity: undefined, valueString: t },
        { ...base, referenceRange: [{ text: t }] },
        { ...base, hasMember: [{ reference: t }] },
      ]) {
        mapFhirLabRecord({ resource }, NOW);
      }
      mapFhirLabRecord({ resource: base, sourceURL: t, sourceName: t }, NOW);
    },
  };

  it("catches a reader that takes the square of the length", () => {
    const cell = " ".repeat(LONG) + "x";
    expect(slowest([cell], 20, (t) => /\s+$/.test(t))).toHaveLength(1);
  });

  it.each(Object.entries(READERS))("%s", (_name, read) => {
    read("a");
    const cells = shapes(LONG, ["", "1"], ["x"]);
    expect(slowest(cells, 700, read)).toEqual([]);
  });
});
