/**
 * The demo seed writes several records in the shape their source leaves them
 * in, and each of them is only worth seeding if the app's own reader finds it.
 * A night written as four stage totals on one instant was a valid set of rows
 * and no night on the timeline; a nap without the band's tag would have been
 * merged into the night beside it.
 *
 * This runs the real `scripts/seed-demo.ts` and reads the result back through
 * the readers the pages use: the session cut for nights and naps, the device
 * sleep debt, the meal names and day totals, the module gate and the
 * connection facts of the paired Android phone.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { loadConnectionFacts } from "@/lib/integrations/connection-health-load";
import { loadNativeSleepDebt } from "@/lib/insights/derived/native-sleep-debt";
import { INSTRUMENT_MEASUREMENT_TYPE } from "@/lib/mental-health/instruments";
import { isModuleEnabled } from "@/lib/modules/gate";
import { openMealName, storedNutrients } from "@/lib/nutrition/meals/write";
import { clusterSleepSessions } from "@/lib/sleep/session-cluster";

const DAY_MS = 86_400_000;
let userId: string;

beforeAll(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  const { seed } = await import("../../scripts/seed-demo");
  await seed();
  const user = await prisma.user.findUniqueOrThrow({
    where: { username: "demo" },
    select: { id: true },
  });
  userId = user.id;
}, 180_000);

describe("demo seed, records in their source's shape", () => {
  it("writes each recent night as timed stage segments and keeps the naps apart", async () => {
    const rows = await getPrismaClient().measurement.findMany({
      where: {
        userId,
        type: "SLEEP_DURATION",
        sleepStage: { not: null },
        deletedAt: null,
        measuredAt: { gte: new Date(Date.now() - 8 * DAY_MS) },
      },
      orderBy: { measuredAt: "asc" },
      select: {
        value: true,
        measuredAt: true,
        sleepStage: true,
        source: true,
        externalId: true,
      },
    });
    const sessions = clusterSleepSessions(
      rows.map((r) => ({ ...r, value: Number(r.value) })),
    );
    const naps = sessions.filter((s) => s.markedNap);
    const nights = sessions.filter((s) => !s.markedNap);

    expect(naps).toHaveLength(2);
    expect(nights).toHaveLength(7);
    for (const night of nights) {
      // A night is a course of segments, each ending at its own instant.
      const ends = new Set(night.rows.map((r) => r.measuredAt.getTime()));
      expect(ends.size).toBeGreaterThanOrEqual(15);
      expect(night.rows.every((r) => r.source === "APPLE_HEALTH")).toBe(true);
      const minutes = night.rows.reduce((sum, r) => sum + r.value, 0);
      expect(minutes).toBeGreaterThan(360);
      expect(minutes).toBeLessThan(540);
    }
    // The lines over the night need readings through it.
    const lastNight = nights.at(-1)!;
    const from = Math.min(
      ...lastNight.rows.map((r) => r.measuredAt.getTime() - r.value * 60_000),
    );
    const to = Math.max(...lastNight.rows.map((r) => r.measuredAt.getTime()));
    const pulse = await getPrismaClient().measurement.count({
      where: {
        userId,
        type: "PULSE",
        source: "APPLE_HEALTH",
        measuredAt: { gte: new Date(from), lte: new Date(to) },
      },
    });
    expect(pulse).toBeGreaterThan(60);
    for (const nap of naps) {
      expect(nap.rows.every((r) => r.source === "WHOOP")).toBe(true);
    }
  });

  it("gives the sleep-debt card the band's own figure", async () => {
    const debt = await loadNativeSleepDebt(userId, null);
    expect(debt?.source).toBe("WHOOP");
    expect(debt?.debtMinutes).toBeGreaterThanOrEqual(0);
    expect(debt?.needMinutes).toBeGreaterThan(400);
  });

  it("lists meals whose nutrients add up to the day totals", async () => {
    const prisma = getPrismaClient();
    expect(await isModuleEnabled(userId, "nutrients")).toBe(true);

    const meals = await prisma.mealEntry.findMany({
      where: { userId, deletedAt: null },
      select: { occurredAt: true, nameEncrypted: true, nutrients: true },
    });
    expect(meals.length).toBeGreaterThan(40);
    expect(meals.every((m) => openMealName(m.nameEncrypted))).toBe(true);

    const dayKey = (d: Date) =>
      new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(d);
    const energyByDay = new Map<string, number>();
    for (const m of meals) {
      const key = dayKey(m.occurredAt);
      energyByDay.set(
        key,
        (energyByDay.get(key) ?? 0) +
          (storedNutrients(m.nutrients).energy ?? 0),
      );
    }
    const totals = await prisma.nutrientIntakeDay.findMany({
      where: {
        userId,
        nutrient: "energy",
        day: { in: [...energyByDay.keys()] },
      },
      select: { day: true, amount: true },
    });
    expect(totals).toHaveLength(energyByDay.size);
    for (const total of totals) {
      expect(total.amount).toBe(energyByDay.get(total.day));
    }
    const water = await prisma.nutrientIntakeDay.count({
      where: { userId, nutrient: "water" },
    });
    expect(water).toBeGreaterThanOrEqual(29);
  });

  it("shows the paired Android phone as a connected source and calls no provider", async () => {
    const facts = await loadConnectionFacts(userId, [
      "health-connect-app",
      "withings",
      "whoop",
    ]);
    expect(facts.get("health-connect-app")?.connected).toBe(true);
    expect(facts.get("health-connect-app")?.lastDataAt).not.toBeNull();
    // A connection row would hand the hourly sync a credential that does not
    // exist; the readings carry their source without one.
    expect(facts.get("withings")?.connected).toBe(false);
    expect(facts.get("whoop")?.connected).toBe(false);
  });

  it("fills the emergency details and sets a rhythm for one questionnaire", async () => {
    const prisma = getPrismaClient();
    const profile = await prisma.userHealthProfile.findUniqueOrThrow({
      where: { userId },
      select: { emergencyBloodType: true, emergencyContactsEncrypted: true },
    });
    expect(profile.emergencyBloodType).toBe("A_POS");
    expect(profile.emergencyContactsEncrypted).not.toBeNull();

    const reminder = await prisma.measurementReminder.findFirstOrThrow({
      where: {
        userId,
        measurementType: INSTRUMENT_MEASUREMENT_TYPE.WHO5 as never,
        enabled: true,
      },
      select: { nextDueAt: true },
    });
    expect(reminder.nextDueAt!.getTime()).toBeGreaterThan(Date.now());
  });
});
