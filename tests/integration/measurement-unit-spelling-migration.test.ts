/**
 * Migration 0712 over rows as earlier versions wrote them: a Polar distance in
 * "meters" and a hand-entered reading in "unknown" get the type's own unit,
 * and the phone's delta feed is told; every other row keeps its stamps.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { getUnitForType } from "@/lib/measurements/unit-map";

import { makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const SQL = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/0712_measurement_unit_spelling/migration.sql",
  ),
  "utf8",
);
/** The DO block; the `SET LOCAL` before it needs the runner's transaction. */
const BLOCK = SQL.slice(SQL.indexOf("DO $migration$"));

beforeEach(() => truncateAllTables(prisma));

describe("migration 0712", () => {
  it("gives the two misspelled units their own, once", async () => {
    const user = await makeUser();
    const at = (hour: number) => new Date(Date.UTC(2026, 10, 3, hour));
    const rows = [
      ["WALKING_RUNNING_DISTANCE", "meters", "POLAR"],
      ["WALKING_STEADINESS", "unknown", "MANUAL"],
      ["AUDIO_EXPOSURE_EVENT", "unknown", "MANUAL"],
      ["WALKING_RUNNING_DISTANCE", "m", "GARMIN"],
      ["WEIGHT", "kg", "MANUAL"],
    ] as const;
    await prisma.measurement.createMany({
      data: rows.map(([type, unit, source], i) => ({
        userId: user.id,
        type,
        unit,
        source,
        value: 10 + i,
        measuredAt: at(i),
      })),
    });
    const read = () =>
      prisma.measurement.findMany({
        where: { userId: user.id },
        orderBy: { measuredAt: "asc" },
        select: { type: true, unit: true, value: true, syncVersion: true },
      });
    const before = await read();

    await prisma.$executeRawUnsafe(BLOCK);
    const after = await read();
    expect(after).toEqual(
      before.map((row, i) => ({
        ...row,
        unit: getUnitForType(row.type),
        syncVersion: row.syncVersion + (i < 3 ? 1 : 0),
      })),
    );

    await prisma.$executeRawUnsafe(BLOCK);
    expect(await read()).toEqual(after);
  });
});
