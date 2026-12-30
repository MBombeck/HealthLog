/**
 * #2174: what the server keeps after a phone sent its history again.
 *
 * A self-hoster's server ran out of heap twice while the app sent pages of
 * readings the server already had. Each page length was a query shape of its
 * own (a condition per reading), and the Prisma client keeps the compiled
 * plan of every shape: about 0.8 MB per length. Every figure is taken after a
 * forced collection, so it is what the process HOLDS.
 *
 * Measured over 80 lengths: 65 to 70 MB before the lookup had one shape,
 * under 1 MB since.
 */
import v8 from "node:v8";
import vm from "node:vm";

import { expect, it } from "vitest";

import { deleteRecords } from "@/lib/health-connect/batch-deletes";
import { ingestMeasurementBatch } from "@/lib/measurements/batch-ingest/ingest";
import { findSameReadings } from "@/lib/measurements/same-reading";
import { ingestMoodBulk } from "@/lib/mood/bulk-ingest";
import { writeNutrientDayTotals } from "@/lib/nutrients/day-total-write";
import { planWorkoutWrites } from "@/lib/workouts/batch-ingest/plan";

import { getPrismaClient, truncateAllTables } from "./setup";

const PAGES = 80;
const GROWTH_BUDGET_MB = 20;

const forceGc = ((): (() => void) => {
  v8.setFlagsFromString("--expose-gc");
  const gc = vm.runInNewContext("gc") as () => void;
  v8.setFlagsFromString("--no-expose-gc");
  return gc;
})();

function liveHeapMb(): number {
  forceGc();
  forceGc();
  return process.memoryUsage().heapUsed / 1024 / 1024;
}

const page = (size: number) =>
  Array.from({ length: size }, (_, i) => {
    const at = new Date(
      Date.parse("2026-01-01T00:00:00Z") + i * 60_000,
    ).toISOString();
    return {
      hkIdentifier: "HKQuantityTypeIdentifierBodyMass",
      value: 70 + (i % 9),
      unit: "kg",
      startDate: at,
      endDate: at,
      externalId: `AAAAAAAA-0000-4000-8000-${String(i).padStart(12, "0")}`,
    };
  });

it("holds no more after pages of many lengths than after one", async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  const user = await prisma.user.create({
    data: { username: "batch-memory", timezone: "UTC" },
  });
  const send = (size: number) =>
    ingestMeasurementBatch({
      user: { id: user.id, timezone: "UTC" },
      scoped: false,
      ingestTokenId: null,
      entries: page(size),
      syncTrigger: undefined,
      ipAddress: null,
    });

  expect((await send(500)).inserted).toBe(500);
  // The first re-send loads the modules and plans every page shares.
  expect((await send(500)).duplicates).toBe(500);
  const before = liveHeapMb();
  for (let n = 1; n <= PAGES; n++) {
    expect((await send(500 - n)).duplicates).toBe(500 - n);
  }
  expect(liveHeapMb() - before).toBeLessThan(GROWTH_BUDGET_MB);
}, 120_000);

it("the Health Connect pages hold no plan per length either", async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  const { id } = await prisma.user.create({
    data: { username: "hc-memory", timezone: "UTC" },
  });
  const start = Date.parse("2026-01-01T00:00:00Z");
  const ask = async (size: number) => {
    const rows = Array.from({ length: size }, (_, i) => ({
      type: "WEIGHT" as const,
      value: 80,
      measuredAt: new Date(start + i * 60_000),
    }));
    await findSameReadings(prisma, id, { not: "HEALTH_CONNECT" }, rows);
    await findSameReadings(prisma, id, "WITHINGS", rows, {
      deletedByPerson: true,
    });
    const uuids = rows.map(
      (_, i) => `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    await deleteRecords(prisma, id, uuids, [], "UTC");
  };
  // Every size the deletion fills up to, once.
  for (const size of [500, 256]) await ask(size);
  const before = liveHeapMb();
  for (let n = 1; n <= PAGES; n++) await ask(500 - n * 3);
  expect(liveHeapMb() - before).toBeLessThan(GROWTH_BUDGET_MB);
}, 240_000);

it("the mood, nutrient and workout pages hold no plan per length either", async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  const { id } = await prisma.user.create({
    data: { username: "page-memory", timezone: "UTC" },
  });
  const start = Date.parse("2025-01-01T12:00:00Z");
  const ask = async (size: number) => {
    const days = Array.from({ length: size }, (_, i) => start + i * 86_400_000);
    await ingestMoodBulk({
      userId: id,
      tz: "UTC",
      entries: days.map((at, i) => ({
        mood: "GUT",
        moodLoggedAt: new Date(at),
        source: "APPLE_HEALTH",
        externalId: `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, "0")}`,
      })),
      ipAddress: null,
      parseDimensions: () => ({ success: true, data: {} }),
    });
    await writeNutrientDayTotals(
      id,
      "APPLE_HEALTH",
      days.map((at, index) => ({
        index,
        day: new Date(at).toISOString().slice(0, 10),
        nutrient: "protein",
        amount: 80,
        unit: "g",
        externalSourceVersion: null,
      })),
    );
    await planWorkoutWrites(
      id,
      days.map((_, i) => ({
        dedupKey: { source: "APPLE_HEALTH", externalId: `workout-${i}` },
      })) as unknown as Parameters<typeof planWorkoutWrites>[1],
      [],
    );
  };
  for (const size of [120, 119]) await ask(size);
  const before = liveHeapMb();
  for (let n = 1; n <= PAGES; n++) await ask(119 - n);
  expect(liveHeapMb() - before).toBeLessThan(GROWTH_BUDGET_MB);
}, 240_000);
