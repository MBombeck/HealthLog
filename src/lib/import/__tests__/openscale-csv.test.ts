/**
 * Reading an openScale export, both generations, from the synthetic fixtures
 * in `tests/fixtures/openscale/` (built from openScale's own export code: the
 * openScale 3 `ImportExportUseCases` and the openScale 2 `CsvHelper`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { splitCsvRows } from "@/lib/import/csv-measurements";
import { readOpenscaleRow } from "@/lib/import/openscale-csv";
import {
  isOpenscaleHeader,
  openscaleLayout,
  type OpenscaleLayout,
} from "@/lib/import/openscale-layout";

const fixture = (name: string) =>
  splitCsvRows(
    readFileSync(join(process.cwd(), "tests/fixtures/openscale", name), "utf8"),
  ).map((row) => row.cells);

const NOW = new Date("2026-12-01T12:00:00Z");

function readAll(grid: string[][]) {
  const layout = openscaleLayout(grid[0]!) as OpenscaleLayout;
  const rows = grid.slice(1).map((fields, i) =>
    readOpenscaleRow({ line: i + 2, fields }, layout, {
      timezone: "Europe/Berlin",
      now: NOW,
    }),
  );
  return { layout, rows };
}

const valuesOf = (row: ReturnType<typeof readOpenscaleRow>) =>
  Object.fromEntries(row.values.map((v) => [v.type, v.value]));

describe("openScale 3 export", () => {
  const { layout, rows } = readAll(fixture("current.csv"));

  it("is told apart by its header", () => {
    expect(layout.format).toBe("current");
  });

  it("reads each value in openScale's default unit", () => {
    expect(valuesOf(rows[0]!)).toEqual({
      BODY_MASS_INDEX: 24.6,
      BODY_FAT: 22.4,
      PULSE: 64,
      LEAN_BODY_MASS: 62.1,
      // Percent of the row's own weight, in kg.
      MUSCLE_MASS: 33.04,
      VISCERAL_FAT: 9,
      WAIST_CIRCUMFERENCE: 92,
      TOTAL_BODY_WATER: 44.16,
      WEIGHT: 80,
      WAIST_TO_HEIGHT: 0.51,
    });
    // 07:12 in Berlin in March is 06:12 UTC.
    expect(rows[0]!.values[0]!.measuredAt.toISOString()).toBe(
      "2025-03-01T06:12:00.000Z",
    );
    expect(rows[0]!.values[0]!.externalId).toBe(
      // The file's wall clock, not the instant: the same export read in
      // another zone keeps its identity.
      "openscale:BODY_MASS_INDEX:2025-03-01T07:12:00",
    );
  });

  it("never imports bone, and names why", () => {
    const bone = layout.columns.find((c) => c.column === "BONE");
    expect(bone).toMatchObject({ type: null, skip: "bone_percent" });
    for (const row of rows) {
      expect(row.values.some((v) => v.type === "BONE_MASS")).toBe(false);
    }
    expect(layout.columns.find((c) => c.column === "BMR")?.skip).toBe(
      "estimate",
    );
    expect(layout.columns.find((c) => c.column === "IMPEDANCE")?.skip).toBe(
      "no_metric",
    );
  });

  it("refuses an out-of-range value with its band and keeps the rest", () => {
    expect(valuesOf(rows[2]!)).toEqual({ BODY_MASS_INDEX: 24.4, WEIGHT: 79.4 });
    expect(rows[2]!.refusals).toEqual([
      {
        reason: "out_of_range",
        expected: { type: "BODY_FAT", min: 1, max: 80, unit: "%" },
      },
    ]);
  });

  it("needs the row's weight for a percentage of it", () => {
    expect(valuesOf(rows[3]!)).toEqual({ BODY_FAT: 21.9 });
    // Only what cannot be stored is left out: the two percent-of-weight
    // values, each named by its metric.
    expect(rows[3]!.refusals).toEqual([
      { reason: "missing_weight", field: "MUSCLE_MASS" },
      { reason: "missing_weight", field: "TOTAL_BODY_WATER" },
    ]);
  });
});

describe("openScale 2 export", () => {
  const { layout, rows } = readAll(fixture("legacy.csv"));

  it("is told apart by its header", () => {
    expect(layout.format).toBe("legacy");
  });

  it("reads 0.0 as no value and both date shapes", () => {
    expect(valuesOf(rows[0]!)).toEqual({
      // openScale 2 kept bone in kg.
      BONE_MASS: 3.1,
      BODY_FAT: 23,
      LEAN_BODY_MASS: 60.4,
      MUSCLE_MASS: 32.64,
      VISCERAL_FAT: 10,
      WAIST_CIRCUMFERENCE: 94,
      TOTAL_BODY_WATER: 43.85,
      WEIGHT: 81.2,
    });
    expect(rows[0]!.values[0]!.measuredAt.toISOString()).toBe(
      "2018-03-01T06:30:00.000Z",
    );
    expect(Object.keys(valuesOf(rows[1]!)).sort()).toEqual([
      "BODY_FAT",
      "BONE_MASS",
      "LEAN_BODY_MASS",
      "MUSCLE_MASS",
      "TOTAL_BODY_WATER",
      "WEIGHT",
    ]);
    // `dd.MM.yyyy HH:mm`, the date shape openScale wrote before 2.1.2.
    expect(rows[1]!.values[0]!.measuredAt.toISOString()).toBe(
      "2018-03-02T06:45:00.000Z",
    );
    expect(layout.columns.find((c) => c.column === "bone")).toMatchObject({
      type: "BONE_MASS",
      skip: null,
    });
  });
});

describe("cells and times", () => {
  const read = (header: string[], fields: string[]) =>
    readOpenscaleRow(
      { line: 2, fields },
      openscaleLayout(header) as OpenscaleLayout,
      { timezone: "Europe/Berlin", now: NOW },
    );

  it("reads 0 as a value in openScale 3, where an empty cell is blank", () => {
    const row = read(
      ["DATE", "TIME", "WEIGHT", "VISCERAL_FAT"],
      ["2025-01-01", "07:00", "80", "0"],
    );
    expect(valuesOf(row)).toEqual({ WEIGHT: 80, VISCERAL_FAT: 0 });
  });

  it("reads a weigh-in without a time at noon in the import's zone", () => {
    const legacy = read(["dateTime", "weight"], ["2018-03-05", "80"]);
    const current = read(["DATE", "TIME", "WEIGHT"], ["2018-03-05", "", "80"]);
    for (const row of [legacy, current]) {
      expect(row.values[0]!.measuredAt.toISOString()).toBe(
        "2018-03-05T11:00:00.000Z",
      );
      expect(row.values[0]!.externalId).toBe(
        "openscale:WEIGHT:2018-03-05T12:00:00",
      );
    }
  });

  it("refuses water once on an unreadable weight, as the weight's own refusal", () => {
    const row = read(
      ["DATE", "TIME", "WEIGHT", "WATER"],
      ["2025-01-01", "07:00", "8o", "55"],
    );
    expect(row.refusals).toEqual([
      { reason: "invalid_number", field: "WEIGHT" },
    ]);
  });
});

describe("another file", () => {
  it("is not read as openScale", () => {
    expect(openscaleLayout(["type", "value", "unit", "measuredAt"])).toBeNull();
    expect(openscaleLayout(["DATE", "TIME", "MOOD"])).toBeNull();
  });

  it("is told apart on its first line, as the CSV sheet reads it", () => {
    expect(
      isOpenscaleHeader(
        readFileSync(
          join(process.cwd(), "tests/fixtures/openscale/current.csv"),
          "utf8",
        ).split("\n")[0]!,
      ),
    ).toBe(true);
    expect(
      isOpenscaleHeader(
        readFileSync(
          join(process.cwd(), "tests/fixtures/openscale/legacy.csv"),
          "utf8",
        ).split("\n")[0]!,
      ),
    ).toBe(true);
    expect(isOpenscaleHeader("type,value,unit,measuredAt")).toBe(false);
    expect(isOpenscaleHeader("DATE;TIME;WEIGHT;BODY_FAT")).toBe(true);
  });
});

describe("the order a slashed date is read in", () => {
  it("comes from the whole column", async () => {
    const { dateOrderSignal } = await import("@/lib/import/csv-values");
    expect(dateOrderSignal(["7/1/2025", "7/15/2025"])).toBe("mdy");
    expect(dateOrderSignal(["1/7/2025", "15/7/2025"])).toBe("dmy");
    expect(dateOrderSignal(["7/1/2025", "7/2/2025"])).toBeNull();
    expect(dateOrderSignal(["13/1/2025", "1/14/2025"])).toBe("conflict");
  });

  it("falls back to the account's date format", async () => {
    const { accountDayMonthOrder } = await import("@/lib/format-locale");
    expect(accountDayMonthOrder("DMY", "en")).toBe("dmy");
    expect(accountDayMonthOrder("DMY_SLASH", "en")).toBe("dmy");
    expect(accountDayMonthOrder("MDY", "de")).toBe("mdy");
    expect(accountDayMonthOrder("AUTO", "de")).toBe("dmy");
    expect(accountDayMonthOrder("YMD", "de")).toBeNull();
  });
});
