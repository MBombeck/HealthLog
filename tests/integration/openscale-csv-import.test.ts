/**
 * The openScale CSV import against a real Postgres, with the synthetic
 * exports of both generations (`tests/fixtures/openscale/`):
 *
 *   - the counts are rows, as the sheet says;
 *   - a check writes nothing, lists what each value column becomes (bone and
 *     the formula figures not imported) and reports each refused value with
 *     the band it had to sit in;
 *   - the import stores each value under source IMPORT in the metric's unit,
 *     water and muscle as kilograms of the row's weight;
 *   - the same file again writes nothing;
 *   - a weigh-in the record already holds from another source (the same
 *     metric, within a minute, the same value) is a duplicate;
 *   - a value deleted in HealthLog since comes back with the file, as on
 *     every file import.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { textToStream } from "@/lib/import/csv-stream";
import { importOpenscaleCsv } from "@/lib/import/openscale-csv";
import { RecordImportRefusal } from "@/lib/import/record-import-report";
import { openscaleCsvQuerySchema } from "@/lib/validations/record-import";

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: vi.fn(() => null),
}));

const prisma = getPrismaClient();
const USER = "openscale-current";
const LEGACY_USER = "openscale-legacy";
const TZ = "Europe/Berlin";
const NOW = new Date("2026-12-01T12:00:00Z");

const fixture = (name: string) =>
  readFileSync(join(process.cwd(), "tests/fixtures/openscale", name), "utf8");

async function run(
  userId: string,
  csv: string,
  dryRun: boolean,
  timezone?: string,
) {
  return importOpenscaleCsv({
    userId,
    tz: TZ,
    stream: textToStream(csv, 64),
    maxBytes: 1_000_000,
    query: openscaleCsvQuerySchema.parse({
      dryRun: dryRun ? "1" : "0",
      ...(timezone ? { timezone } : {}),
    }),
    now: NOW,
  });
}

beforeAll(async () => {
  await truncateAllTables(prisma);
  for (const id of [USER, LEGACY_USER]) {
    await prisma.user.create({ data: { id, username: id, timezone: TZ } });
  }
  // The scale also synced its first weigh-in through another integration,
  // thirty seconds off, the same value.
  await prisma.measurement.create({
    data: {
      userId: USER,
      type: "WEIGHT",
      value: 80,
      unit: "kg",
      source: "WITHINGS",
      measuredAt: new Date("2025-03-01T06:12:30Z"),
    },
  });
});

describe("an openScale 3 export", { shuffle: false }, () => {
  it("is checked without writing", async () => {
    const check = await run(USER, fixture("current.csv"), true);
    expect(check).toMatchObject({
      kind: "openscale",
      dryRun: true,
      rows: 4,
      // Lines 2 and 3 passed every check; 4 and 5 store values beside a
      // refused one.
      valid: 2,
      // Rows, each counted once: every row has a value to write, and the
      // values refused beside them are listed, not counted.
      inserted: 4,
      duplicates: 0,
      failed: 0,
      // Line 4's body fat and line 5's water and muscle: listed and counted
      // as values, so the summary never says nothing went wrong.
      skippedValues: 3,
    });
    expect(check.openscale?.format).toBe("current");
    const columns = Object.fromEntries(
      check.openscale!.columns.map((c) => [c.column, c.skip ?? c.type]),
    );
    expect(columns).toMatchObject({
      BONE: "BONE_MASS",
      BMR: "estimate",
      TDEE: "estimate",
      IMPEDANCE: "no_metric",
      HIPS: "no_metric",
      WHR: "no_metric",
      WATER: "TOTAL_BODY_WATER",
      MUSCLE: "MUSCLE_MASS",
      HEART_RATE: "PULSE",
    });
    expect(check.inserted + check.duplicates + check.failed).toBe(check.rows);
    expect(check.errors).toContainEqual({
      line: 5,
      reason: "missing_weight",
      field: "TOTAL_BODY_WATER",
    });
    expect(check.errors).toContainEqual({
      line: 4,
      reason: "out_of_range",
      expected: { type: "BODY_FAT", min: 1, max: 80, unit: "%" },
    });
    expect(
      await prisma.measurement.count({
        where: { userId: USER, source: "IMPORT" },
      }),
    ).toBe(0);
  });

  it("imports each value once, in the metric's unit", async () => {
    const done = await run(USER, fixture("current.csv"), false);
    expect(done).toMatchObject({ inserted: 4, duplicates: 0, failed: 0 });
    expect(done.inserted + done.duplicates + done.failed).toBe(done.rows);
    const rows = await prisma.measurement.findMany({
      where: { userId: USER, source: "IMPORT" },
      select: { type: true, value: true, unit: true, measuredAt: true },
    });
    expect(rows).toHaveLength(21);
    expect(
      rows.filter((r) => r.type === "BONE_MASS").map((r) => [r.value, r.unit]),
    ).toEqual([
      [3.1, "kg"],
      [3.1, "kg"],
    ]);
    expect(
      rows.find(
        (r) =>
          r.type === "TOTAL_BODY_WATER" &&
          r.measuredAt.toISOString() === "2025-03-01T06:12:00.000Z",
      ),
    ).toMatchObject({ value: 44.16, unit: "kg" });
    // The weigh-in another source holds is not written twice.
    expect(
      await prisma.measurement.count({
        where: { userId: USER, type: "WEIGHT" },
      }),
    ).toBe(3);
  });

  it("writes nothing the second time", async () => {
    const again = await run(USER, fixture("current.csv"), false);
    expect(again).toMatchObject({ inserted: 0, duplicates: 4 });
  });

  it("brings back a value deleted since", async () => {
    const where = {
      userId: USER,
      source: "IMPORT" as const,
      type: "BODY_FAT" as const,
      measuredAt: new Date("2025-03-04T06:08:00Z"),
    };
    await prisma.measurement.updateMany({
      where,
      data: { deletedAt: new Date(), deletedByPersonAt: new Date() },
    });
    const again = await run(USER, fixture("current.csv"), false);
    expect(again.inserted).toBe(1);
    const row = await prisma.measurement.findFirstOrThrow({ where });
    expect(row.deletedAt).toBeNull();
  });
});

describe("an openScale 2 export", () => {
  it("imports both date shapes and 0.0 as no value", async () => {
    const done = await run(LEGACY_USER, fixture("legacy.csv"), false);
    expect(done).toMatchObject({
      rows: 2,
      inserted: 2,
      duplicates: 0,
      failed: 0,
    });
    expect(done.openscale?.format).toBe("legacy");
    expect(
      await prisma.measurement.count({
        where: { userId: LEGACY_USER, source: "IMPORT" },
      }),
    ).toBe(14);
  });
});

describe("a row with nothing to store", () => {
  it("counts once, as failed, beside the rows that land", async () => {
    const csv = [
      "DATE,TIME,BODY_FAT,WATER,WEIGHT",
      "2025-04-01,07:00,,55.0,",
      "2025-04-02,07:00,21.0,,78.0",
      "",
    ].join("\n");
    const check = await run(LEGACY_USER, csv, true);
    expect(check).toMatchObject({
      rows: 2,
      inserted: 1,
      duplicates: 0,
      failed: 1,
    });
    expect(check.errors).toEqual([
      { line: 2, reason: "missing_weight", field: "TOTAL_BODY_WATER" },
    ]);
  });
});

describe("the same export read in another zone", () => {
  it("writes nothing the second time", async () => {
    const user = "openscale-zone";
    await prisma.user.create({
      data: { id: user, username: user, timezone: TZ },
    });
    const first = await run(user, fixture("current.csv"), false);
    expect(first.inserted).toBe(4);
    const count = () =>
      prisma.measurement.count({ where: { userId: user, source: "IMPORT" } });
    const before = await count();
    const again = await run(
      user,
      fixture("current.csv"),
      false,
      "America/New_York",
    );
    expect(again).toMatchObject({ inserted: 0, duplicates: 4 });
    expect(await count()).toBe(before);
  });
});

describe("two rows of one minute", () => {
  it("list a different value as its own refusal", async () => {
    const csv = [
      "DATE,TIME,WEIGHT",
      "2025-05-01,07:00,80.0",
      "2025-05-01,07:00,81.5",
      "2025-05-01,07:00,80.0",
      "",
    ].join("\n");
    const check = await run(LEGACY_USER, csv, true);
    expect(check).toMatchObject({
      rows: 3,
      inserted: 1,
      duplicates: 1,
      failed: 1,
    });
    expect(check.errors).toContainEqual({
      line: 3,
      reason: "conflicting_value",
      field: "WEIGHT",
    });
  });
});

describe("a failed row with several refused values", () => {
  it("counts as failed once and adds nothing to the skipped values", async () => {
    const csv = [
      "DATE,TIME,BODY_FAT,WATER,MUSCLE,WEIGHT",
      "2025-06-01,07:00,x,55.0,40.0,",
      "",
    ].join("\n");
    const check = await run(LEGACY_USER, csv, true);
    expect(check).toMatchObject({
      rows: 1,
      inserted: 0,
      failed: 1,
      skippedValues: 0,
    });
    expect(check.errors).toHaveLength(3);
  });
});

describe("an export saved again by a spreadsheet", () => {
  it("reads German Excel: BOM, semicolons, day-first dates, decimal commas", async () => {
    // What Excel with German settings writes back: it turns the ISO date
    // into 01.07.2025, the separator into `;` and the decimal point into a
    // comma, and puts a byte-order mark in front.
    const csv =
      "\uFEFF" +
      [
        "DATE;TIME;BODY_FAT;WATER;WEIGHT",
        "01.07.2025;07:00;21,5;55,0;80,0",
        "02.07.2025;07:10;21,4;;80",
        "",
      ].join("\r\n");
    const check = await run(LEGACY_USER, csv, true);
    expect(check).toMatchObject({ rows: 2, inserted: 2, failed: 0, valid: 2 });
    expect(check.preview[0]).toMatchObject({
      // 07:00 in Berlin on 1 July.
      measuredAt: "2025-07-01T05:00:00.000Z",
      BODY_FAT: 21.5,
      TOTAL_BODY_WATER: 44,
      WEIGHT: 80,
    });
  });

  it("reads every slashed date in the order the column gives", async () => {
    // American Excel: month first. Only 7/15 says so; 7/1 and 7/2 follow it.
    const csv = [
      "DATE,TIME,WEIGHT",
      "7/1/2025,07:00,80.0",
      "7/2/2025,07:00,80.2",
      "7/15/2025,07:00,80.4",
      "",
    ].join("\n");
    const check = await run(LEGACY_USER, csv, true);
    expect(check).toMatchObject({ rows: 3, inserted: 3, failed: 0 });
    expect(check.preview.map((p) => p.measuredAt)).toEqual([
      "2025-07-01T05:00:00.000Z",
      "2025-07-02T05:00:00.000Z",
      "2025-07-15T05:00:00.000Z",
    ]);
  });

  it("takes the account's date format when no cell decides", async () => {
    const user = "openscale-dmy";
    await prisma.user.create({
      data: { id: user, username: user, timezone: TZ, dateFormat: "DMY" },
    });
    const csv = ["DATE,TIME,WEIGHT", "7/1/2025,07:00,80.0", ""].join("\n");
    const check = await run(user, csv, true);
    expect(check.preview[0]?.measuredAt).toBe("2025-01-07T06:00:00.000Z");
  });

  it("refuses slashed dates of a column that says both orders, and a grouped number", async () => {
    const csv = [
      "DATE;TIME;WEIGHT;BODY_FAT",
      "13/01/2025;07:00;80,0;21,5",
      "01/14/2025;07:00;80,0;21,5",
      "2025-01-15;07:00;1.234;21,5",
      "",
    ].join("\n");
    const check = await run(LEGACY_USER, csv, true);
    expect(check.errors).toEqual(
      expect.arrayContaining([
        { line: 2, reason: "date_order_unknown", field: "date" },
        { line: 3, reason: "date_order_unknown", field: "date" },
        { line: 4, reason: "ambiguous_number", field: "WEIGHT" },
      ]),
    );
    expect(check).toMatchObject({ rows: 3, inserted: 1, failed: 2 });
  });
});

describe("another file", () => {
  it("is refused whole", async () => {
    await expect(
      run(
        USER,
        "type,value,unit,measuredAt\nWEIGHT,80,kg,2025-01-01T08:00Z\n",
        true,
      ),
    ).rejects.toBeInstanceOf(RecordImportRefusal);
  });
});
