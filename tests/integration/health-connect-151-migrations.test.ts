/**
 * Migrations 0710 and 0711 over existing rows, against a real Postgres.
 *
 * 0710 reads the app behind each stored day of Health Connect nutrients back
 * from the meals the day was summed from. 0711 hands the account's app switch
 * to its paired phones, says which phone each stored day total came from, and
 * asks them once for their meals again.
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

  it("gives each stored day total to the phone that can have written it", async () => {
    const user = await makeUser();
    const phone = (
      model: string,
      createdAt: string,
      lastSeen: string,
      platform = "android",
    ) =>
      prisma.device.create({
        data: {
          userId: user.id,
          platform,
          bundleId: "dev.healthlog.sync",
          token: `${platform}-${model}`,
          model,
          createdAt: new Date(createdAt),
          lastSeen: new Date(lastSeen),
        },
      });
    await phone(
      "iPhone",
      "2026-01-01T00:00:00Z",
      "2026-12-30T00:00:00Z",
      "ios",
    );
    const old = await phone(
      "Old",
      "2026-12-06T00:00:00Z",
      "2026-12-10T00:00:00Z",
    );
    const main = await phone(
      "Main",
      "2026-12-08T00:00:00Z",
      "2026-12-30T00:00:00Z",
    );
    const day = async (
      slot: string,
      writtenAt: string,
      type = "ACTIVITY_STEPS",
    ) => {
      await prisma.measurement.create({
        data: {
          userId: user.id,
          type: type as "ACTIVITY_STEPS",
          value: 5000,
          unit: "steps",
          source: "HEALTH_CONNECT",
          measuredAt: new Date(`${slot.slice(0, 10)}T11:00:00Z`),
          externalId: `stats:${type}:${slot}`,
          updatedAt: new Date(writtenAt),
        },
      });
    };
    // An export import from before any phone, then the first phone's, one both
    // may have written, and one after the first phone went quiet.
    await day("2026-12-01", "2026-12-05T00:00:00Z");
    await day("2026-12-02", "2026-12-07T00:00:00Z");
    await day("2026-12-03", "2026-12-09T00:00:00Z");
    await day("2026-12-04", "2026-12-20T00:00:00Z");
    await day("2026-12-04", "2026-12-20T00:00:00Z", "SCREEN_TIME");
    await day("2026-12-05T07", "2026-12-20T00:00:00Z", "PULSE");
    await prisma.screenTimeDay.create({
      data: {
        userId: user.id,
        day: new Date("2026-12-04T00:00:00Z"),
        partial: false,
        computedAt: new Date("2026-12-20T00:00:00Z"),
        categories: {},
      },
    });
    await total(user.id, "2026-12-04", "water", 1500);
    await prisma.$executeRaw`UPDATE "nutrient_intake_days" SET "updated_at" = ${new Date("2026-12-20T00:00:00Z")}`;

    const run = () =>
      prisma.$executeRawUnsafe(shipped("0711_health_connect_phones"));
    await run();
    const figures = () =>
      prisma.healthConnectPhoneFigure.findMany({
        orderBy: [{ figure: "asc" }, { slot: "asc" }],
      });
    const filled = await figures();
    expect(
      filled.map((f) => [f.figure, f.slot, f.deviceId, f.model, f.amount]),
    ).toEqual([
      ["ACTIVITY_STEPS", "2026-12-02", old.id, "Old", 5000],
      ["ACTIVITY_STEPS", "2026-12-03", old.id, "Old", 5000],
      ["ACTIVITY_STEPS", "2026-12-04", main.id, "Main", 5000],
      ["SCREEN_TIME", "2026-12-04", main.id, "Main", 5000],
      ["water", "2026-12-04", main.id, "Main", 1500],
    ]);
    expect(await prisma.screenTimeDay.findMany()).toMatchObject([
      { deviceId: main.id },
    ]);
    await run();
    expect(await figures()).toEqual(filled);
  });
});
