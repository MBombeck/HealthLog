/**
 * What a source takes back and brings again, through the real routes and
 * against a real Postgres:
 *
 *   - a meal deleted through `deletes` of `POST /api/nutrition/meals/batch`
 *     comes back when its source sends it again; one deleted in HealthLog
 *     does not, whoever deletes it afterwards;
 *   - `computedAt` on `DELETE /api/measurements/by-external-ids` stays on the
 *     `stats:` tombstone, so a total or a heart-rate window computed before the
 *     deletion does not bring the row back, and a newer total is not deleted;
 *   - `computedAt` on `POST /api/nutrients/batch`: an earlier day total never
 *     replaces a later one.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { DELETE as deleteByExternalIds } from "@/app/api/measurements/by-external-ids/route";
import { POST as postMeasurements } from "@/app/api/measurements/batch/route";
import { POST as postNutrients } from "@/app/api/nutrients/batch/route";
import { POST as postMeals } from "@/app/api/nutrition/meals/batch/route";
import { DELETE as deleteMeal } from "@/app/api/nutrition/meals/[id]/route";
import { MEASUREMENTS_WRITE_SCOPE } from "@/lib/measurements/scopes";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeSession, makeToken, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
beforeEach(() => truncateAllTables(prisma));

const T1 = "2026-12-20T08:00:00.000Z";
const T2 = "2026-12-20T09:00:00.000Z";
const T3 = "2026-12-20T10:00:00.000Z";

async function person() {
  const user = await makeUser({
    timezone: "UTC",
    modulePreferencesJson: { nutrients: true },
  });
  return { user, session: await makeSession(user) };
}

const verdicts = (list: Array<{ status: string; reason?: string }>) =>
  list.map((r) => r.reason ?? r.status);

describe("a meal its source deleted", () => {
  const MEAL = {
    externalId: `hkg:${"a".repeat(64)}`,
    occurredAt: "2026-12-19T12:30:00.000Z",
    name: "Lentil soup",
    mealType: "lunch",
    nutrients: { energy: { amount: 520, unit: "kcal" } },
  };

  async function sendMeals(auth: RouteAuth, body: Record<string, unknown>) {
    const res = await callRoute<{
      meals: Array<{
        status: string;
        id?: string;
        reason?: string;
        state?: string;
      }>;
      deletes: Array<{ status: string }>;
    }>(postMeals, {
      method: "POST",
      route: "/api/nutrition/meals/batch",
      auth,
      body,
    });
    expect(res.status).toBe(200);
    return res.data;
  }

  const live = (userId: string) =>
    prisma.mealEntry.count({ where: { userId, deletedAt: null } });

  const remove = (auth: RouteAuth, id: string) =>
    callRoute(deleteMeal, {
      method: "DELETE",
      route: "/api/nutrition/meals/{id}",
      params: { id },
      auth,
    });

  it("comes back under its own id when the source sends it again", async () => {
    const { user, session } = await person();
    const first = await sendMeals(session, { meals: [MEAL] });
    await sendMeals(session, { deletes: [MEAL.externalId] });
    expect(await live(user.id)).toBe(0);

    const again = await sendMeals(session, { meals: [MEAL] });
    expect(again.meals).toEqual([
      {
        index: 0,
        status: "updated",
        id: first.meals[0]!.id,
        // What it holds is what it held before the deletion.
        state: first.meals[0]!.state,
      },
    ]);
    expect(await live(user.id)).toBe(1);
    // An ordinary live meal from here on.
    expect(
      verdicts((await sendMeals(session, { meals: [MEAL] })).meals),
    ).toEqual(["unchanged"]);
  });

  it("stays deleted when the person deleted it, also after coming back once", async () => {
    const { user, session } = await person();
    const first = await sendMeals(session, { meals: [MEAL] });
    await sendMeals(session, { deletes: [MEAL.externalId] });
    await sendMeals(session, { meals: [MEAL] });
    expect((await remove(session, first.meals[0]!.id!)).status).toBe(200);

    const refused = await sendMeals(session, { meals: [MEAL] });
    expect(verdicts(refused.meals)).toEqual(["deleted"]);
    // The source reporting it deleted as well does not reopen it.
    const late = await sendMeals(session, { deletes: [MEAL.externalId] });
    expect(verdicts(late.deletes)).toEqual(["not_found"]);
    expect(
      verdicts((await sendMeals(session, { meals: [MEAL] })).meals),
    ).toEqual(["deleted"]);
    expect(await live(user.id)).toBe(0);
  });

  it("is not brought back by another source", async () => {
    const { user, session } = await person();
    const bridge = await makeToken(user, {
      permissions: [MEASUREMENTS_WRITE_SCOPE],
    });
    await sendMeals(session, { meals: [MEAL] });
    await sendMeals(session, { deletes: [MEAL.externalId] });
    await sendMeals(bridge, { meals: [MEAL] });
    expect(
      await prisma.mealEntry.findMany({
        where: { userId: user.id, deletedAt: null },
        select: { source: true },
      }),
    ).toEqual([{ source: "EXTERNAL" }]);
  });
});

describe("computedAt on DELETE /api/measurements/by-external-ids", () => {
  const STEPS = "HKQuantityTypeIdentifierStepCount";
  const HEART = "HKQuantityTypeIdentifierHeartRate";
  const steps = (value: number, computedAt?: string) => ({
    hkIdentifier: STEPS,
    value,
    unit: "count",
    startDate: "2026-12-19T00:00:00.000Z",
    endDate: "2026-12-19T20:00:00.000Z",
    externalId: `stats:${STEPS}:2026-12-19`,
    ...(computedAt && { computedAt }),
  });
  const pulse = (value: number, computedAt: string) => ({
    hkIdentifier: HEART,
    value,
    unit: "count/min",
    startDate: "2026-12-19T14:00:00.000Z",
    endDate: "2026-12-19T14:10:00.000Z",
    externalId: `stats:${HEART}:2026-12-19T14:00:00.000Z`,
    computedAt,
  });
  const sample = {
    hkIdentifier: "HKQuantityTypeIdentifierBodyMass",
    value: 80,
    unit: "kg",
    startDate: "2026-12-19T07:00:00.000Z",
    endDate: "2026-12-19T07:00:00.000Z",
    externalId: "7B1C2D3E-0A1B-4C5D-8E9F-001122334455",
  };

  async function send(auth: RouteAuth, entries: unknown[]) {
    const res = await callRoute<{
      entries: Array<{ status: string; reason?: string }>;
    }>(postMeasurements, {
      method: "POST",
      route: "/api/measurements/batch",
      auth,
      body: { entries },
    });
    expect(res.status).toBe(200);
    return verdicts(res.data.entries);
  }

  async function remove(
    auth: RouteAuth,
    externalIds: string[],
    computedAt?: string,
  ) {
    const res = await callRoute<{ deletedCount: number }>(deleteByExternalIds, {
      method: "DELETE",
      route: "/api/measurements/by-external-ids",
      auth,
      body: { externalIds, ...(computedAt && { computedAt }) },
    });
    expect(res.status).toBe(200);
    return res.data.deletedCount;
  }

  const live = async (userId: string) =>
    (
      await prisma.measurement.findMany({
        where: { userId, deletedAt: null },
        orderBy: { value: "asc" },
        select: { value: true },
      })
    ).map((r) => r.value);

  it("keeps an earlier total and an earlier heart-rate window out, and lets a later one in", async () => {
    const { user, session } = await person();
    await send(session, [steps(9000, T1), pulse(190, T1)]);
    expect(
      await remove(session, [steps(0).externalId, pulse(0, T1).externalId], T3),
    ).toBe(2);
    expect(await send(session, [steps(8000, T2), pulse(190, T2)])).toEqual([
      "stale",
      "stale",
    ]);
    expect(await live(user.id)).toEqual([]);

    const T4 = "2026-12-20T11:00:00.000Z";
    await send(session, [steps(500, T4), pulse(70, T4)]);
    expect(await live(user.id)).toEqual([70, 500]);
  });

  it("does not delete a total computed after the day was read", async () => {
    const { user, session } = await person();
    await send(session, [steps(9000, T3)]);
    expect(await remove(session, [steps(0).externalId], T2)).toBe(0);
    expect(await live(user.id)).toEqual([9000]);
  });

  it("leaves samples and a request without it as they were", async () => {
    const { user, session } = await person();
    await send(session, [sample, steps(9000)]);
    // A sample has no computation to compare; it goes and may come back.
    expect(
      await remove(session, [sample.externalId, steps(0).externalId], T2),
    ).toBe(2);
    await send(session, [sample]);
    expect(await live(user.id)).toEqual([80]);
    expect(await remove(session, [sample.externalId])).toBe(1);
    await send(session, [steps(700)]);
    expect(await live(user.id)).toEqual([700]);
  });
});

describe("computedAt on POST /api/nutrients/batch", () => {
  const day = (amount: number, computedAt?: string, nutrient = "protein") => ({
    day: "2026-12-19",
    nutrient,
    unit: "g",
    amount,
    ...(computedAt && { computedAt }),
  });

  async function send(auth: RouteAuth, entries: unknown[]) {
    const res = await callRoute<{
      inserted: number;
      updated: number;
      skipped: Array<{ index: number; reason: string }>;
      entries: Array<{ index: number; status: string; reason?: string }>;
    }>(postNutrients, {
      method: "POST",
      route: "/api/nutrients/batch",
      auth,
      body: { entries },
    });
    expect(res.status).toBe(200);
    return res.data;
  }

  const stored = async (userId: string) =>
    (
      await prisma.nutrientIntakeDay.findFirstOrThrow({
        where: { userId, nutrient: "protein" },
        select: { amount: true },
      })
    ).amount;

  it("keeps the later total, whichever arrives last", async () => {
    const { user, session } = await person();
    await send(session, [day(80, T2)]);
    const late = await send(session, [
      day(0, T1),
      day(40, T1, "carbohydrates"),
    ]);
    expect(late.entries).toEqual([
      { index: 0, status: "skipped", reason: "stale" },
      { index: 1, status: "inserted" },
    ]);
    expect(late.skipped).toEqual([{ index: 0, reason: "stale" }]);
    expect(await stored(user.id)).toBe(80);
    expect((await send(session, [day(95, T3)])).updated).toBe(1);
    expect(await stored(user.id)).toBe(95);
  });

  it("overwrites without it as before, and then has no time to compare", async () => {
    const { user, session } = await person();
    await send(session, [day(80, T3)]);
    expect((await send(session, [day(60)])).updated).toBe(1);
    expect((await send(session, [day(70, T1)])).updated).toBe(1);
    expect(await stored(user.id)).toBe(70);
  });

  it("settles one day sent twice in a batch by the later computation", async () => {
    const { user, session } = await person();
    const res = await send(session, [day(80, T2), day(20, T1)]);
    expect(verdicts(res.entries)).toEqual(["inserted", "stale"]);
    expect(await stored(user.id)).toBe(80);
  });
});
