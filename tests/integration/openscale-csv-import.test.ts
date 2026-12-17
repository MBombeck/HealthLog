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

async function run(userId: string, csv: string, dryRun: boolean) {
  return importOpenscaleCsv({
    userId,
    tz: TZ,
    stream: textToStream(csv, 64),
    maxBytes: 1_000_000,
    query: openscaleCsvQuerySchema.parse({ dryRun: dryRun ? "1" : "0" }),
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

describe("an openScale 3 export", () => {
  it("is checked without writing", async () => {
    const check = await run(USER, fixture("current.csv"), true);
    expect(check).toMatchObject({
      kind: "openscale",
      dryRun: true,
      rows: 4,
      valid: 4,
      // Rows, each counted once: every row has a value to write, and the
      // values refused beside them are listed, not counted.
      inserted: 4,
      duplicates: 0,
      failed: 0,
    });
    expect(check.openscale?.format).toBe("current");
    const columns = Object.fromEntries(
      check.openscale!.columns.map((c) => [c.column, c.skip ?? c.type]),
    );
    expect(columns).toMatchObject({
      BONE: "bone_percent",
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
    expect(rows).toHaveLength(19);
    expect(rows.some((r) => r.type === "BONE_MASS")).toBe(false);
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
    ).toBe(12);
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
