/**
 * SparkyFitness from its HTTP answers to stored meals and day totals, against
 * a real Postgres. Only the wire is stubbed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { encrypt } from "@/lib/crypto";
import { syncUserSparkyFitness } from "@/lib/sparkyfitness/sync";
import { invalidateUserTimezone } from "@/lib/tz/resolver";

import { makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const wire = vi.hoisted(() => ({
  food: [] as Record<string, unknown>[],
  foodStatus: 200,
  water: {} as Record<string, number>,
  /** Days whose water read always fails, and how many were asked for. */
  waterBroken: new Set<string>(),
  waterReads: 0,
  /** Runs once, while the first food read is open. */
  meanwhile: null as (() => Promise<unknown>) | null,
}));

vi.mock("@/lib/safe-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/safe-fetch")>()),
  safeFetch: async (url: string) => {
    const path = new URL(url).pathname;
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status });
    if (path === "/api/custom-nutrients") {
      return json([{ id: "n1", name: "Magnesium", unit: "mg" }]);
    }
    const range = /^\/api\/food-entries\/range\/([^/]+)\/([^/]+)$/.exec(path);
    if (range) {
      const act = wire.meanwhile;
      wire.meanwhile = null;
      await act?.();
      return json(
        wire.food.filter(
          (row) =>
            !/^\d{4}-/.test(String(row.entry_date)) ||
            (String(row.entry_date) >= range[1]! &&
              String(row.entry_date) <= range[2]!),
        ),
        wire.foodStatus,
      );
    }
    const day = path.split("/").at(-1)!;
    wire.waterReads += 1;
    if (wire.waterBroken.has(day)) return json({}, 500);
    const ml = wire.water[day] ?? 0;
    return json({ water_ml: ml, manual_ml: ml, ledger_ml: ml, food_ml: 0 });
  },
}));

const prisma = getPrismaClient();
const NOW = new Date("2026-04-15T10:00:00.000Z");
const later = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);

function row(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    entry_date: "2026-04-14",
    entry_time: "12:30:00",
    meal_type: "lunch",
    food_name: "Lentil soup",
    quantity: 200,
    serving_size: 100,
    calories: 150,
    protein: 10,
    custom_nutrients: { Magnesium: 40 },
    ...over,
  };
}

async function connected() {
  return makeUser({
    timezone: "Europe/Berlin",
    modulePreferencesJson: { nutrients: true },
    sparkyfitnessUrlEncrypted: encrypt("https://sparky.example.com"),
    sparkyfitnessApiKeyEncrypted: encrypt("read-only"),
  });
}

async function connectTo(userId: string, host: string, key: string) {
  await prisma.user.update({
    where: { id: userId },
    data: {
      sparkyfitnessUrlEncrypted: encrypt(`https://${host}`),
      sparkyfitnessApiKeyEncrypted: encrypt(key),
      sparkyfitnessLastFullSyncAt: null,
    },
  });
}

async function totals(userId: string) {
  const rows = await prisma.nutrientIntakeDay.findMany({
    where: { userId, source: "SPARKYFITNESS", day: "2026-04-14" },
  });
  return Object.fromEntries(rows.map((r) => [r.nutrient, r.amount]));
}

const live = (userId: string) =>
  prisma.mealEntry.findMany({
    where: { userId, source: "SPARKYFITNESS", deletedAt: null },
    orderBy: { externalId: "asc" },
  });

beforeEach(async () => {
  await truncateAllTables(prisma);
  wire.food = [];
  wire.foodStatus = 200;
  wire.water = {};
  wire.waterBroken = new Set();
  wire.waterReads = 0;
  wire.meanwhile = null;
});

describe("SparkyFitness sync", () => {
  it("stores meals, custom nutrients and water, and repeats without a change", async () => {
    const user = await connected();
    wire.food = [row("a"), row("b", { calories: 50, custom_nutrients: null })];
    wire.water = { "2026-04-14": 1500 };

    const first = await syncUserSparkyFitness(user.id, { now: NOW });
    expect(first).toMatchObject({ failed: false, isFullPass: true });
    const meals = await live(user.id);
    expect(meals.map((m) => m.externalId)).toEqual(["sf:a", "sf:b"]);
    expect(meals[0]!.occurredAt.toISOString()).toBe("2026-04-14T10:30:00.000Z");
    expect(await totals(user.id)).toEqual({
      energy: 400,
      protein: 40,
      magnesium: 80,
      water: 1500,
    });

    const again = await syncUserSparkyFitness(user.id, { now: later(1) });
    expect(again).toMatchObject({
      failed: false,
      isFullPass: false,
      imported: 0,
      deletedMeals: 0,
    });
  });

  it("follows a correction and a deletion upstream", async () => {
    const user = await connected();
    wire.food = [row("a"), row("b")];
    wire.water = { "2026-04-14": 500 };
    await syncUserSparkyFitness(user.id, { now: NOW });

    wire.food = [row("a", { quantity: 100 })];
    wire.water = {};
    const result = await syncUserSparkyFitness(user.id, { now: later(1) });
    expect(result).toMatchObject({ updated: 1, deletedMeals: 1 });
    expect((await live(user.id)).map((m) => m.externalId)).toEqual(["sf:a"]);
    expect(await totals(user.id)).toEqual({
      energy: 150,
      protein: 10,
      magnesium: 40,
    });
  });

  it("keeps everything when the food read fails", async () => {
    const user = await connected();
    wire.food = [row("a")];
    await syncUserSparkyFitness(user.id, { now: NOW });

    wire.food = [];
    wire.foodStatus = 500;
    const result = await syncUserSparkyFitness(user.id, { now: later(1) });
    expect(result.failed).toBe(true);
    expect(await live(user.id)).toHaveLength(1);
    expect(await totals(user.id)).toMatchObject({ energy: 300 });
  });

  it("does not bring back a meal the person deleted", async () => {
    const user = await connected();
    wire.food = [row("a")];
    await syncUserSparkyFitness(user.id, { now: NOW });
    await prisma.mealEntry.updateMany({
      where: { userId: user.id },
      data: { deletedAt: later(0.5), deletedByPersonAt: later(0.5) },
    });

    await syncUserSparkyFitness(user.id, { now: later(1) });
    expect(await live(user.id)).toEqual([]);
    expect(await totals(user.id)).toEqual({});
  });

  it("keeps the evening before the window after a move eastwards", async () => {
    const user = await connected();
    await prisma.user.update({
      where: { id: user.id },
      data: { timezone: "America/New_York" },
    });
    // The evening before the first of the 14 days, already 2 April in Berlin.
    wire.food = [
      row("a", { entry_date: "2026-04-01", entry_time: "20:00:00" }),
    ];
    await syncUserSparkyFitness(user.id, { now: NOW });
    await prisma.user.update({
      where: { id: user.id },
      data: { timezone: "Europe/Berlin" },
    });
    invalidateUserTimezone(user.id);

    const result = await syncUserSparkyFitness(user.id, { now: later(1) });
    expect(result).toMatchObject({ isFullPass: false, deletedMeals: 0 });
    expect(await live(user.id)).toHaveLength(1);
  });

  it("leaves the full pass open for an instance connected during a sync", async () => {
    const user = await connected();
    wire.meanwhile = () =>
      prisma.user.update({
        where: { id: user.id },
        data: {
          sparkyfitnessUrlEncrypted: encrypt("https://other.example.com"),
          sparkyfitnessLastFullSyncAt: null,
        },
      });
    await syncUserSparkyFitness(user.id, { now: NOW });
    const next = await syncUserSparkyFitness(user.id, { now: later(1) });
    expect(next.isFullPass).toBe(true);
  });

  it.each([
    ["instance", "other.example.com", "read-only"],
    ["account on the same instance", "sparky.example.com", "another"],
  ])("keeps what came from another %s", async (_what, host, key) => {
    const user = await connected();
    wire.food = [row("a"), row("b")];
    wire.water = { "2026-04-14": 1500 };
    await syncUserSparkyFitness(user.id, { now: NOW });
    const before = await totals(user.id);

    await connectTo(user.id, host, key);
    wire.food = [];
    wire.water = {};
    const empty = await syncUserSparkyFitness(user.id, { now: later(1) });
    expect(empty).toMatchObject({ failed: false, deletedMeals: 0 });
    expect(await live(user.id)).toHaveLength(2);
    expect(await totals(user.id)).toEqual(before);

    // A meal of the new one on the same day is stored, and not added on top.
    wire.food = [row("c")];
    wire.water = { "2026-04-14": 300 };
    await syncUserSparkyFitness(user.id, { now: later(2) });
    expect(await live(user.id)).toHaveLength(3);
    expect(await totals(user.id)).toEqual(before);

    // What the new one wrote, it may take back.
    wire.food = [];
    const gone = await syncUserSparkyFitness(user.id, { now: later(3) });
    expect(gone.deletedMeals).toBe(1);
    expect(await live(user.id)).toHaveLength(2);
  });

  it("goes on with the same meals under a new address and key", async () => {
    const user = await connected();
    wire.food = [row("a"), row("b")];
    wire.water = { "2026-04-14": 1500 };
    await syncUserSparkyFitness(user.id, { now: NOW });
    const before = await totals(user.id);

    await connectTo(user.id, "moved.example.com", "renewed");
    await syncUserSparkyFitness(user.id, { now: later(1) });
    expect(await live(user.id)).toHaveLength(2);
    expect(await totals(user.id)).toEqual(before);

    wire.food = [row("a")];
    wire.water = {};
    const result = await syncUserSparkyFitness(user.id, { now: later(2) });
    expect(result.deletedMeals).toBe(1);
    expect(await totals(user.id)).toEqual({
      energy: 300,
      protein: 20,
      magnesium: 80,
    });
  });

  it.each(["stamped", "written before stamps"])(
    "follows deletions and less water made while the key changed (%s)",
    async (state) => {
      const user = await connected();
      wire.food = [
        row("a", { calories: 500 }),
        row("b", { calories: 450 }),
        row("c", { calories: 400 }),
      ];
      wire.water = { "2026-04-14": 2000 };
      await syncUserSparkyFitness(user.id, { now: NOW });
      expect(await totals(user.id)).toMatchObject({ energy: 2700 });
      if (state !== "stamped") {
        await prisma.mealEntry.updateMany({ data: { sourceApp: null } });
        await prisma.nutrientIntakeDay.updateMany({
          data: { externalSourceVersion: null },
        });
      }

      await connectTo(user.id, "sparky.example.com", "renewed");
      wire.food = [row("a", { calories: 500 })];
      wire.water = { "2026-04-14": 500 };
      const result = await syncUserSparkyFitness(user.id, { now: later(1) });
      expect(result).toMatchObject({ failed: false, deletedMeals: 2 });
      expect(await totals(user.id)).toMatchObject({ energy: 1000, water: 500 });
    },
  );

  it("does not take over another instance that counts its meals alike", async () => {
    const user = await connected();
    wire.food = [row("1"), row("2"), row("3")];
    await syncUserSparkyFitness(user.id, { now: NOW });

    await connectTo(user.id, "other.example.com", "other");
    wire.food = [row("1")];
    const result = await syncUserSparkyFitness(user.id, { now: later(1) });
    expect(result).toMatchObject({ failed: false, deletedMeals: 0 });
    expect(await live(user.id)).toHaveLength(3);
  });

  it.each([
    ["date", { entry_date: "someday" }],
    ["id", { id: null }],
  ])("keeps a stored meal whose %s is unreadable", async (_what, broken) => {
    const user = await connected();
    wire.food = [row("a"), row("b")];
    await syncUserSparkyFitness(user.id, { now: NOW });

    wire.food = [row("a"), row("b", broken)];
    const result = await syncUserSparkyFitness(user.id, { now: later(1) });
    expect(result).toMatchObject({ failed: false, deletedMeals: 0 });
    expect(result.skippedInvalidRow).toBeGreaterThan(0);
    expect(await live(user.id)).toHaveLength(2);
    expect(await totals(user.id)).toMatchObject({ energy: 600 });
  });

  it("finishes past a water day that never reads, and keeps saying so", async () => {
    const user = await connected();
    const status = () =>
      prisma.integrationStatus.findFirstOrThrow({ where: { userId: user.id } });
    wire.food = [row("a")];
    wire.water = { "2026-04-14": 700 };
    wire.waterBroken = new Set(["2026-02-20"]);

    const first = await syncUserSparkyFitness(user.id, { now: NOW });
    expect(first).toMatchObject({ failed: true, isFullPass: true });
    expect(await totals(user.id)).toMatchObject({ energy: 300, water: 700 });
    expect((await status()).state).toBe("error_transient");

    // The hours after read the recent days only, and the note stands.
    wire.waterReads = 0;
    const next = await syncUserSparkyFitness(user.id, { now: later(1) });
    expect(next).toMatchObject({ failed: false, isFullPass: false });
    expect(wire.waterReads).toBe(14);
    expect((await status()).state).toBe("error_transient");

    // Tried again within the day, each time as a new streak.
    const second = await syncUserSparkyFitness(user.id, { now: later(12) });
    expect(second.isFullPass).toBe(true);
    expect((await status()).consecutiveFailuresByKind).toMatchObject({
      transient: 1,
    });

    wire.waterBroken = new Set();
    await syncUserSparkyFitness(user.id, { now: later(24) });
    expect((await status()).state).toBe("connected");
  });

  it("keeps the full pass open when no water could be read at all", async () => {
    const user = await connected();
    for (let d = 0; d < 90; d++) {
      wire.waterBroken.add(
        new Date(NOW.getTime() - d * 86_400_000).toISOString().slice(0, 10),
      );
    }
    await syncUserSparkyFitness(user.id, { now: NOW });
    const next = await syncUserSparkyFitness(user.id, { now: later(1) });
    expect(next.isFullPass).toBe(true);
  });
});
