/**
 * A deletion the person made outlives the tombstone it was written on.
 *
 * The nightly purge takes a tombstone after `TOMBSTONE_RETENTION_DAYS`. A meal
 * the person deleted then has no row left to refuse it by, so the purge moves
 * its key into `MealImportKey` first; a day total stays refused because a
 * reading the person deleted is never purged at all. What the source deleted
 * leaves nothing behind: it may be created again.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DELETE as deleteMeasurement } from "@/app/api/measurements/[id]/route";
import { POST as postMeasurements } from "@/app/api/measurements/batch/route";
import { DELETE as deleteMeal } from "@/app/api/nutrition/meals/[id]/route";
import { POST as postMeals } from "@/app/api/nutrition/meals/batch/route";
import { TOMBSTONE_RETENTION_DAYS } from "@/lib/auth/native-client";
import { cleanupExpiredMeasurementTombstones } from "@/lib/jobs/measurement-tombstone-cleanup";
import { purgeSoftDeletedTable } from "@/lib/jobs/soft-delete-retention";
import { writeMeals } from "@/lib/nutrition/meals/write";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn().mockResolvedValue(undefined),
}));

const prisma = getPrismaClient();
beforeEach(() => truncateAllTables(prisma));

/** The purge as it runs once every tombstone of today has aged out. */
const LATER = new Date(
  Date.now() + (TOMBSTONE_RETENTION_DAYS + 5) * 86_400_000,
);

async function person() {
  const user = await makeUser({
    timezone: "UTC",
    modulePreferencesJson: { nutrients: true },
  });
  return { user, session: await makeSession(user) };
}

const MEAL = {
  externalId: `hkg:${"b".repeat(64)}`,
  occurredAt: "2026-12-19T12:30:00.000Z",
  name: "Lentil soup",
  mealType: "lunch",
  nutrients: { energy: { amount: 520, unit: "kcal" } },
};

async function sendMeals(auth: RouteAuth, body: Record<string, unknown>) {
  const res = await callRoute<{
    meals: Array<{ index: number; status: string; id?: string }>;
  }>(postMeals, {
    method: "POST",
    route: "/api/nutrition/meals/batch",
    auth,
    body,
  });
  expect(res.status).toBe(200);
  return res.data.meals;
}

const mealRows = (userId: string) =>
  prisma.mealEntry.count({ where: { userId } });

async function deletedByPerson() {
  const p = await person();
  const [first] = await sendMeals(p.session, { meals: [MEAL] });
  const gone = await callRoute(deleteMeal, {
    method: "DELETE",
    route: "/api/nutrition/meals/{id}",
    params: { id: first!.id! },
    auth: p.session,
  });
  expect(gone.status).toBe(200);
  await purgeSoftDeletedTable(prisma, "MealEntry", LATER);
  expect(await mealRows(p.user.id)).toBe(0);
  return p;
}

describe("a meal past the purge", () => {
  it("stays refused when the person deleted it, answered as before the purge", async () => {
    const { user, session } = await deletedByPerson();
    expect(await sendMeals(session, { meals: [MEAL] })).toEqual([
      { index: 0, status: "skipped", reason: "deleted" },
    ]);
    expect(await mealRows(user.id)).toBe(0);
  });

  it("is created again when the source had deleted it", async () => {
    const { user, session } = await person();
    await sendMeals(session, { meals: [MEAL] });
    await sendMeals(session, { deletes: [MEAL.externalId] });
    await purgeSoftDeletedTable(prisma, "MealEntry", LATER);
    expect(await mealRows(user.id)).toBe(0);
    expect((await sendMeals(session, { meals: [MEAL] }))[0]!.status).toBe(
      "inserted",
    );
  });

  it("belongs to its account and its source alone", async () => {
    await deletedByPerson();
    const other = await person();
    expect((await sendMeals(other.session, { meals: [MEAL] }))[0]!.status).toBe(
      "inserted",
    );
  });

  it("comes back with a file the person imports, and syncs again from then on", async () => {
    const { user, session } = await deletedByPerson();
    const [imported] = await writeMeals(
      prisma,
      user.id,
      "APPLE_HEALTH",
      [
        {
          externalId: MEAL.externalId,
          occurredAt: new Date(MEAL.occurredAt),
          endedAt: null,
          name: MEAL.name,
          mealType: "lunch",
          nutrients: MEAL.nutrients,
        },
      ],
      { origin: "file-import" },
    );
    expect(imported!.status).toBe("inserted");
    expect((await sendMeals(session, { meals: [MEAL] }))[0]!.status).toBe(
      "unchanged",
    );
  });

  it("goes with the account", async () => {
    const { user } = await deletedByPerson();
    expect(await prisma.mealImportKey.count()).toBe(1);
    await prisma.user.delete({ where: { id: user.id } });
    expect(await prisma.mealImportKey.count()).toBe(0);
  });
});

describe("a day total past the purge", () => {
  const STEPS = "HKQuantityTypeIdentifierStepCount";
  const total = (value: number) => ({
    entries: [
      {
        hkIdentifier: STEPS,
        value,
        unit: "count",
        startDate: "2026-12-19T00:00:00.000Z",
        endDate: "2026-12-19T20:00:00.000Z",
        externalId: `stats:${STEPS}:2026-12-19`,
      },
    ],
  });

  it("stays refused when the person deleted it", async () => {
    const { user, session } = await person();
    const send = async (value: number) => {
      const res = await callRoute<{
        entries: Array<{ status: string; reason?: string }>;
      }>(postMeasurements, {
        method: "POST",
        route: "/api/measurements/batch",
        auth: session,
        body: total(value),
      });
      expect(res.status).toBe(200);
      return res.data.entries.map((e) => e.reason ?? e.status);
    };
    await send(9000);
    const row = await prisma.measurement.findFirstOrThrow({
      where: { userId: user.id },
    });
    await callRoute(deleteMeasurement, {
      method: "DELETE",
      route: "/api/measurements/{id}",
      params: { id: row.id },
      auth: session,
    });
    await cleanupExpiredMeasurementTombstones(prisma, LATER);
    expect(await send(9100)).toEqual(["deleted_in_healthlog"]);
    expect(
      await prisma.measurement.count({
        where: { userId: user.id, deletedAt: null },
      }),
    ).toBe(0);
  });
});
