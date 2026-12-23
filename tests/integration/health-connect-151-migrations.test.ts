/**
 * Migrations 0710 and 0711 over existing rows, against a real Postgres.
 *
 * 0710 reads the app behind each stored day of Health Connect nutrients back
 * from the meals the day was summed from. 0711 hands the account's app switch
 * to its paired phones and asks them once for their meals again.
 *
 * The rows are seeded as the releases before wrote them, then the shipped
 * blocks run again from the migration files themselves.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { makeUser } from "../kit/factories";

const prisma = getPrismaClient();

function shipped(name: string): string {
  return readFileSync(
    join(process.cwd(), `prisma/migrations/${name}/migration.sql`),
    "utf8",
  );
}

beforeEach(() => truncateAllTables(prisma));

let meals = 0;
async function meal(
  userId: string,
  sourceApp: string | null,
  at: string,
  nutrients: Record<string, number>,
) {
  meals += 1;
  await prisma.mealEntry.create({
    data: {
      userId,
      source: "HEALTH_CONNECT",
      sourceApp,
      externalId: `hc:${meals}`,
      occurredAt: new Date(at),
      mealType: "unknown",
      nutrients,
    },
  });
}

async function total(
  userId: string,
  day: string,
  nutrient: string,
  amount: number,
  source = "HEALTH_CONNECT",
) {
  await prisma.nutrientIntakeDay.create({
    data: { userId, day, nutrient, amount, unit: "x", source },
  });
}

describe("migration 0710", () => {
  it("names the app whose meals add up to the day, and changes no amount", async () => {
    const user = await makeUser({ timezone: "Europe/Berlin" });
    // Two apps on one day; the total is the second app's, although the first
    // logged more meals (an export's app priority decided it).
    await meal(user.id, "com.many", "2026-11-30T08:00:00.000Z", {
      energy: 100,
    });
    await meal(user.id, "com.many", "2026-11-30T12:00:00.000Z", {
      energy: 100,
    });
    await meal(user.id, "com.big", "2026-11-30T12:00:00.000Z", {
      energy: 700.12345,
      protein: 30,
    });
    await total(user.id, "2026-11-30", "energy", 700.123);
    await total(user.id, "2026-11-30", "protein", 30);
    await total(user.id, "2026-11-30", "water", 1500);
    await total(user.id, "2026-11-30", "energy", 650, "APPLE_HEALTH");
    // 23:30 UTC is the next local day.
    await meal(user.id, "com.late", "2026-12-01T23:30:00.000Z", { energy: 50 });
    await total(user.id, "2026-12-02", "energy", 50);
    // No app's meals add up to this one.
    await meal(user.id, "com.many", "2026-12-05T12:00:00.000Z", { energy: 10 });
    await total(user.id, "2026-12-05", "energy", 999);

    await prisma.$executeRawUnsafe(shipped("0710_nutrient_day_counted_app"));

    const rows = await prisma.nutrientIntakeDay.findMany({
      where: { userId: user.id },
      orderBy: [{ day: "asc" }, { nutrient: "asc" }, { source: "asc" }],
      select: {
        day: true,
        nutrient: true,
        source: true,
        amount: true,
        externalSourceVersion: true,
      },
    });
    expect(
      rows.map((r) => [
        r.day,
        r.nutrient,
        r.source,
        r.amount,
        r.externalSourceVersion,
      ]),
    ).toEqual([
      ["2026-11-30", "energy", "APPLE_HEALTH", 650, null],
      ["2026-11-30", "energy", "HEALTH_CONNECT", 700.123, "com.big|"],
      ["2026-11-30", "protein", "HEALTH_CONNECT", 30, "com.big|"],
      ["2026-11-30", "water", "HEALTH_CONNECT", 1500, null],
      ["2026-12-02", "energy", "HEALTH_CONNECT", 50, "com.late|"],
      ["2026-12-05", "energy", "HEALTH_CONNECT", 999, null],
    ]);
  });
});

describe("migration 0711", () => {
  it("hands the switch to the phones and asks for meals only where there are some", async () => {
    const withMeals = await makeUser();
    const without = await makeUser();
    const noPhone = await makeUser();
    for (const { id } of [withMeals, without]) {
      await prisma.user.update({
        where: { id },
        data: { screenTimeAppLevel: true },
      });
      await prisma.device.create({
        data: {
          userId: id,
          platform: "android",
          bundleId: "dev.healthlog.sync",
          token: `android-${id}`,
        },
      });
    }
    await meal(withMeals.id, "com.big", "2026-11-30T12:00:00.000Z", {
      energy: 1,
    });
    await meal(noPhone.id, "com.big", "2026-11-30T12:00:00.000Z", {
      energy: 1,
    });

    const run = () =>
      prisma.$executeRawUnsafe(shipped("0711_health_connect_phones"));
    await run();
    const asked = await prisma.healthConnectReread.findMany();
    expect(asked).toMatchObject([
      { userId: withMeals.id, kind: "NutritionRecord", fromAt: null },
    ]);
    expect(Math.abs(asked[0]!.askedAt.getTime() - Date.now())).toBeLessThan(
      60_000,
    );
    expect(
      await prisma.device.count({ where: { screenTimeAppLevel: true } }),
    ).toBe(2);
    // A second run asks nothing anew.
    await run();
    expect(await prisma.healthConnectReread.findMany()).toEqual(asked);
  });
});
