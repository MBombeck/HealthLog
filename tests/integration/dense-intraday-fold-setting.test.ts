/**
 * 1.51 — the dense intraday fold reads the operator setting, against a real
 * Postgres.
 *
 * One raw Apple Health pulse sample at 100, 200 and 400 days of age; the
 * fold job for the account then runs under each window, under "off", and
 * under `DENSE_INTRADAY_RETENTION_ENABLED=false`. A settings row written with
 * nothing but its id (what migration 0685 leaves an existing install with)
 * folds after 90 days, and the CHECK refuses a window outside the choices.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { runDenseIntradayRetentionForUser } from "@/lib/jobs/dense-intraday-retention";
import { loadDenseIntradayFold } from "@/lib/measurements/dense-intraday-fold-setting";

const USER_ID = "user-fold-setting";
const DAY_MS = 86_400_000;
const AGES = [100, 200, 400] as const;

async function seedSamples(): Promise<void> {
  const prisma = getPrismaClient();
  // Noon UTC of the day `age` days back: whole local days on both sides.
  const noon = new Date();
  noon.setUTCHours(12, 0, 0, 0);
  await prisma.measurement.createMany({
    data: AGES.map((age) => ({
      userId: USER_ID,
      type: "PULSE" as const,
      value: 60 + age / 100,
      unit: "bpm",
      source: "APPLE_HEALTH" as const,
      measuredAt: new Date(noon.getTime() - age * DAY_MS),
      externalId: `hk-pulse-${age}`,
    })),
  });
}

/** The ages whose raw sample is still there after the job. */
async function rawAgesLeft(): Promise<number[]> {
  const rows = await getPrismaClient().measurement.findMany({
    where: {
      userId: USER_ID,
      type: "PULSE",
      deletedAt: null,
      externalId: { startsWith: "hk-pulse-" },
    },
    select: { externalId: true },
  });
  return rows
    .map((r) => Number(r.externalId?.replace("hk-pulse-", "")))
    .sort((a, b) => a - b);
}

async function store(enabled: boolean, days: number): Promise<void> {
  await getPrismaClient().appSettings.upsert({
    where: { id: "singleton" },
    update: { denseIntradayFoldEnabled: enabled, denseIntradayFoldDays: days },
    create: {
      id: "singleton",
      denseIntradayFoldEnabled: enabled,
      denseIntradayFoldDays: days,
    },
  });
}

beforeEach(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  await prisma.user.create({
    data: {
      id: USER_ID,
      username: "fold-setting",
      email: "fold-setting@example.test",
      timezone: "Europe/Berlin",
    },
  });
  await seedSamples();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the fold job and the operator setting (real Postgres)", () => {
  it("folds after 90 days on an install that never chose", async () => {
    // Only the id, as an install that existed before the columns: the
    // database defaults fill the rest.
    await getPrismaClient()
      .$executeRaw`INSERT INTO "app_settings" ("id") VALUES ('singleton') ON CONFLICT ("id") DO NOTHING`;
    expect(await loadDenseIntradayFold()).toEqual({
      enabled: true,
      days: 90,
      lockedByEnv: false,
      active: true,
    });
    await runDenseIntradayRetentionForUser(USER_ID);
    expect(await rawAgesLeft()).toEqual([]);
  });

  it.each([
    [90, []],
    [180, [100]],
    [365, [100, 200]],
  ])("keeps raw samples for %i days", async (days, left) => {
    await store(true, days);
    await runDenseIntradayRetentionForUser(USER_ID);
    expect(await rawAgesLeft()).toEqual(left);
  });

  it("folds nothing while the operator keeps every sample", async () => {
    await store(false, 90);
    await runDenseIntradayRetentionForUser(USER_ID);
    expect(await rawAgesLeft()).toEqual([...AGES]);
  });

  it("folds nothing while the environment switches it off", async () => {
    vi.stubEnv("DENSE_INTRADAY_RETENTION_ENABLED", "false");
    await store(true, 90);
    await runDenseIntradayRetentionForUser(USER_ID);
    expect(await rawAgesLeft()).toEqual([...AGES]);
  });

  it("refuses a window outside the choices", async () => {
    await expect(store(true, 30)).rejects.toThrow();
  });
});
