/**
 * Meal entries (#1116) against the real database and through the real API
 * kit: `POST /api/nutrition/meals/batch`, `GET /api/nutrition/meals`,
 * `DELETE /api/nutrition/meals/{id}` and the after-meal view.
 *
 * Pinned here, read back from the stored rows:
 *   - the credential picks the source (session or wildcard → APPLE_HEALTH,
 *     `measurements:write` → EXTERNAL), every other narrow token is 403;
 *   - inserted, updated (fewer nutrients included), unchanged, and the
 *     tombstone of a meal deleted here or through `deletes`;
 *   - the name is sealed at rest and opened on read;
 *   - an Idempotency-Key replays the first answer;
 *   - the nutrients module refuses while off;
 *   - another account's meal is a 404 on delete and on the after view;
 *   - meals never touch the day totals.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { User } from "@/generated/prisma/client";
import { POST } from "@/app/api/nutrition/meals/batch/route";
import { GET as LIST } from "@/app/api/nutrition/meals/route";
import { DELETE } from "@/app/api/nutrition/meals/[id]/route";
import { GET as AFTER } from "@/app/api/nutrition/meals/[id]/after/route";
import { encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import { MEASUREMENTS_WRITE_SCOPE } from "@/lib/measurements/scopes";
import { WORKOUTS_WRITE_SCOPE } from "@/lib/workouts/scopes";
import { writeNutrientDayTotals } from "@/lib/nutrients/day-total-write";

import { callRoute, type RouteAuth } from "../../kit/call-route";
import {
  makeGrant,
  makeMeasurement,
  makeSession,
  makeToken,
  makeUser,
} from "../../kit/factories";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "../setup";

// The real writer, wrapped so a test can make a day-total write fail.
vi.mock("@/lib/nutrients/day-total-write", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/nutrients/day-total-write")>();
  return {
    ...actual,
    writeNutrientDayTotals: vi.fn(actual.writeNutrientDayTotals),
  };
});

const failNextDayTotalWrite = () =>
  vi
    .mocked(writeNutrientDayTotals)
    .mockImplementationOnce(async (_userId, _source, entries) => ({
      inserted: 0,
      updated: 0,
      statuses: entries.map((e) => ({
        index: e.index,
        status: "failed" as const,
      })),
    }));

const prisma = getPrismaClient();
const BATCH = "/api/nutrition/meals/batch";

interface BatchResult {
  processed: number;
  inserted: number;
  updated: number;
  unchanged: number;
  skipped: number;
  meals: Array<{
    index: number;
    status: string;
    id?: string;
    reason?: string;
    state?: string;
  }>;
  deletes: Array<{ index: number; status: string }>;
}

beforeEach(() => truncateAllTables(prisma));

function mealUser(nutrients = true): Promise<User> {
  return makeUser({
    timezone: "Europe/Berlin",
    modulePreferencesJson: { nutrients, glucose: true, illness: true },
  });
}

const AT = "2026-11-30T12:30:00.000Z";

function lunch(overrides: Record<string, unknown> = {}) {
  return {
    externalId: "6F1C2D3E-0A1B-4C5D-8E9F-001122334455",
    occurredAt: AT,
    name: "Lentil soup",
    mealType: "lunch",
    nutrients: {
      energy: { amount: 520, unit: "kcal" },
      protein: { amount: 32.5, unit: "g" },
      sodium: { amount: 870, unit: "mg" },
    },
    ...overrides,
  };
}

function post(
  body: Record<string, unknown>,
  auth: RouteAuth,
  headers?: Record<string, string>,
) {
  return callRoute<BatchResult>(POST, {
    method: "POST",
    route: BATCH,
    body,
    auth,
    headers,
  });
}

describe("POST /api/nutrition/meals/batch", () => {
  it("stores a session's meal as APPLE_HEALTH with the name sealed", async () => {
    const user = await mealUser();
    const res = await post({ meals: [lunch()] }, await makeSession(user));
    expect(res.status).toBe(200);
    expect(res.data.meals).toEqual([
      {
        index: 0,
        status: "inserted",
        id: expect.any(String),
        state: expect.any(String),
      },
    ]);
    const row = await prisma.mealEntry.findFirstOrThrow({
      where: { userId: user.id },
    });
    expect(row.source).toBe("APPLE_HEALTH");
    expect(row.nutrients).toEqual({ energy: 520, protein: 32.5, sodium: 870 });
    expect(row.nameEncrypted).not.toBeNull();
    expect(Buffer.from(row.nameEncrypted!).toString("utf8")).not.toContain(
      "Lentil",
    );
    // Day totals are not touched.
    expect(
      await prisma.nutrientIntakeDay.count({ where: { userId: user.id } }),
    ).toBe(0);
  });

  it("stores a measurements:write token's meal as EXTERNAL", async () => {
    const user = await mealUser();
    const token = await makeToken(user, {
      permissions: [MEASUREMENTS_WRITE_SCOPE],
    });
    const res = await post({ meals: [lunch()] }, token);
    expect(res.status).toBe(200);
    const row = await prisma.mealEntry.findFirstOrThrow({
      where: { userId: user.id },
    });
    expect(row.source).toBe("EXTERNAL");
  });

  it("refuses another narrow token and a body that names a source", async () => {
    const user = await mealUser();
    const workouts = await makeToken(user, {
      permissions: [WORKOUTS_WRITE_SCOPE],
    });
    expect((await post({ meals: [lunch()] }, workouts)).status).toBe(403);
    const named = await post(
      { meals: [lunch({ source: "HEALTH_CONNECT" })] },
      await makeSession(user),
    );
    expect(named.status).toBe(422);
    expect(await prisma.mealEntry.count()).toBe(0);
  });

  it("answers inserted, unchanged, then updated with fewer nutrients", async () => {
    const user = await mealUser();
    const session = await makeSession(user);
    const id = "hkg:" + "a".repeat(64);
    const first = await post({ meals: [lunch({ externalId: id })] }, session);
    expect(first.data.meals[0]!.status).toBe("inserted");
    const again = await post({ meals: [lunch({ externalId: id })] }, session);
    expect(again.data.meals[0]).toEqual({
      index: 0,
      status: "unchanged",
      id: first.data.meals[0]!.id,
      state: first.data.meals[0]!.state,
    });
    const fewer = await post(
      {
        meals: [
          lunch({
            externalId: id,
            name: null,
            nutrients: { energy: { amount: 480, unit: "kcal" } },
          }),
        ],
      },
      session,
    );
    expect(fewer.data.meals[0]).toEqual({
      index: 0,
      status: "updated",
      id: first.data.meals[0]!.id,
      state: expect.any(String),
    });
    const rows = await prisma.mealEntry.findMany({
      where: { userId: user.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.nutrients).toEqual({ energy: 480 });
    expect(rows[0]!.nameEncrypted).toBeNull();
  });

  it("skips per entry without failing the batch", async () => {
    const user = await mealUser();
    const res = await post(
      {
        meals: [
          lunch({
            externalId: "a",
            nutrients: { energy: { amount: 2, unit: "kJ" } },
          }),
          lunch({
            externalId: "b",
            nutrients: { dha: { amount: 1, unit: "mg" } },
          }),
          lunch({
            externalId: "c",
            nutrients: { protein: { amount: 5000, unit: "g" } },
          }),
          lunch({ externalId: "d", occurredAt: "2099-01-01T00:00:00.000Z" }),
          lunch({ externalId: "e", name: "  ", nutrients: {} }),
          lunch({ externalId: "f" }),
        ],
      },
      await makeSession(user),
    );
    expect(res.status).toBe(200);
    expect(res.data.meals.map((m) => m.reason ?? m.status)).toEqual([
      "unit_mismatch",
      "unknown_nutrient",
      "value_out_of_range",
      "time_invalid",
      "empty",
      "inserted",
    ]);
    expect(res.data.skipped).toBe(5);
  });

  it("deletes by external id and answers an id it never saw", async () => {
    // Whether the meal may come back: `source-deletions.test.ts`.
    const user = await mealUser();
    const session = await makeSession(user);
    await post({ meals: [lunch()] }, session);
    const del = await post({ deletes: [lunch().externalId] }, session);
    expect(del.data.deletes).toEqual([{ index: 0, status: "deleted" }]);
    expect(
      await prisma.mealEntry.count({
        where: { userId: user.id, deletedAt: null },
      }),
    ).toBe(0);
    const missing = await post({ deletes: ["never-sent"] }, session);
    expect(missing.data.deletes).toEqual([{ index: 0, status: "not_found" }]);
  });

  it("replays the first answer under the same Idempotency-Key", async () => {
    const user = await mealUser();
    const session = await makeSession(user);
    const headers = { "Idempotency-Key": "meals-batch-0001" };
    const first = await post({ meals: [lunch()] }, session, headers);
    const second = await post({ meals: [lunch()] }, session, headers);
    expect(second.status).toBe(200);
    expect(second.data).toEqual(first.data);
    expect(second.data.meals[0]!.status).toBe("inserted");
    expect(await prisma.mealEntry.count()).toBe(1);
  });

  it("trims the name and refuses one over 200 characters", async () => {
    const user = await mealUser();
    const session = await makeSession(user);
    const ok = await post(
      { meals: [lunch({ name: `  ${"a".repeat(200)}  ` })] },
      session,
    );
    expect(ok.status).toBe(200);
    const long = await post(
      { meals: [lunch({ externalId: "long", name: "a".repeat(201) })] },
      session,
    );
    expect(long.status).toBe(422);
    expect(long.meta).toMatchObject({
      errorCode: "nutrition.meals.batch.invalid",
    });
    expect(await prisma.mealEntry.count()).toBe(1);
  });

  it("stores an unknown meal type and a nameless meal", async () => {
    const user = await mealUser();
    const res = await post(
      {
        meals: [
          lunch({
            externalId: "hkg:" + "b".repeat(64),
            name: undefined,
            mealType: undefined,
          }),
        ],
      },
      await makeSession(user),
    );
    expect(res.data.meals[0]!.status).toBe("inserted");
    const row = await prisma.mealEntry.findFirstOrThrow({
      where: { userId: user.id },
    });
    expect(row.mealType).toBe("unknown");
    expect(row.nameEncrypted).toBeNull();
  });

  it("refuses while the nutrients module is off", async () => {
    const user = await mealUser(false);
    const res = await post({ meals: [lunch()] }, await makeSession(user));
    expect(res.status).toBe(403);
    expect(await prisma.mealEntry.count()).toBe(0);
  });

  it("refuses more than 500 items with its own code", async () => {
    const user = await mealUser();
    const res = await post(
      { deletes: Array.from({ length: 501 }, (_, i) => `x${i}`) },
      await makeSession(user),
    );
    expect(res.status).toBe(422);
    expect(res.meta).toMatchObject({
      errorCode: "nutrition.meals.batch.too_large",
    });
  });
});

describe("GET /api/nutrition/meals and DELETE /api/nutrition/meals/{id}", () => {
  it("lists live meals with the name opened, and deletes one", async () => {
    const user = await mealUser();
    const session = await makeSession(user);
    const posted = await post({ meals: [lunch()] }, session);
    const id = posted.data.meals[0]!.id!;

    const list = await callRoute<{ meals: Array<Record<string, unknown>> }>(
      LIST,
      {
        method: "GET",
        route: "/api/nutrition/meals",
        query: {
          from: "2026-11-29T00:00:00.000Z",
          to: "2026-12-01T00:00:00.000Z",
        },
        auth: session,
      },
    );
    expect(list.status).toBe(200);
    expect(list.data.meals).toEqual([
      {
        id,
        occurredAt: AT,
        endedAt: null,
        name: "Lentil soup",
        mealType: "lunch",
        source: "APPLE_HEALTH",
        nutrients: {
          energy: { amount: 520, unit: "kcal" },
          protein: { amount: 32.5, unit: "g" },
          sodium: { amount: 870, unit: "mg" },
        },
      },
    ]);

    const other = await makeSession(await mealUser());
    const foreign = await callRoute(DELETE, {
      method: "DELETE",
      route: "/api/nutrition/meals/{id}",
      params: { id },
      auth: other,
    });
    expect(foreign.status).toBe(404);

    const del = await callRoute(DELETE, {
      method: "DELETE",
      route: "/api/nutrition/meals/{id}",
      params: { id },
      auth: session,
    });
    expect(del.status).toBe(200);
    const row = await prisma.mealEntry.findUniqueOrThrow({ where: { id } });
    expect(row.deletedAt).not.toBeNull();

    const after = await callRoute<{ meals: unknown[] }>(LIST, {
      method: "GET",
      route: "/api/nutrition/meals",
      query: {
        from: "2026-11-29T00:00:00.000Z",
        to: "2026-12-01T00:00:00.000Z",
      },
      auth: session,
    });
    expect(after.data.meals).toEqual([]);
  });

  it("refuses a window over 93 days", async () => {
    const user = await mealUser();
    const res = await callRoute(LIST, {
      method: "GET",
      route: "/api/nutrition/meals",
      query: {
        from: "2026-01-01T00:00:00.000Z",
        to: "2026-12-01T00:00:00.000Z",
      },
      auth: await makeSession(user),
    });
    expect(res.status).toBe(422);
  });
});

describe("GET /api/nutrition/meals/{id}/after", () => {
  it("compares the window after the meal with the 30 minutes before", async () => {
    const user = await mealUser();
    const session = await makeSession(user);
    const posted = await post({ meals: [lunch()] }, session);
    const id = posted.data.meals[0]!.id!;
    const meal = new Date(AT).getTime();
    const pulse = (minutes: number, value: number) =>
      makeMeasurement(user, {
        type: "PULSE",
        unit: "bpm",
        value,
        measuredAt: new Date(meal + minutes * 60_000),
      });
    await pulse(-20, 60);
    await pulse(-10, 64);
    await pulse(30, 80);
    await pulse(90, 90);
    await pulse(200, 120); // after the 3 h window
    const definition = await prisma.symptomDefinition.create({
      data: { userId: user.id, labelEncrypted: encryptToBytes("Bloating") },
    });
    await prisma.symptomEvent.create({
      data: {
        userId: user.id,
        definitionId: definition.id,
        occurredAt: new Date(meal + 45 * 60_000),
        intensity: 4,
      },
    });

    const res = await callRoute<{
      meal: { id: string; name: string };
      heartRate: {
        before: { mean: number; count: number };
        after: { mean: number; max: number; count: number };
      };
      glucose: null;
      symptoms: Array<{ name: string; severity: number }>;
    }>(AFTER, {
      method: "GET",
      route: "/api/nutrition/meals/{id}/after",
      params: { id },
      query: { hours: 3 },
      auth: session,
    });
    expect(res.status).toBe(200);
    expect(res.data.meal).toMatchObject({ id, name: "Lentil soup" });
    expect(res.data.heartRate.before).toMatchObject({ mean: 62, count: 2 });
    expect(res.data.heartRate.after).toMatchObject({
      mean: 85,
      max: 90,
      count: 2,
    });
    expect(res.data.glucose).toBeNull();
    expect(res.data.symptoms).toEqual([
      expect.objectContaining({ name: "Bloating", severity: 4 }),
    ]);

    const other = await makeSession(await mealUser());
    const foreign = await callRoute(AFTER, {
      method: "GET",
      route: "/api/nutrition/meals/{id}/after",
      params: { id },
      auth: other,
    });
    expect(foreign.status).toBe(404);

    const bad = await callRoute(AFTER, {
      method: "GET",
      route: "/api/nutrition/meals/{id}/after",
      params: { id },
      query: { hours: 4 },
      auth: session,
    });
    expect(bad.status).toBe(422);
  });

  it("leaves symptoms out for a delegate whose grant does not open illness", async () => {
    const owner = await mealUser();
    const posted = await post({ meals: [lunch()] }, await makeSession(owner));
    const id = posted.data.meals[0]!.id!;
    const meal = new Date(AT).getTime();
    await makeMeasurement(owner, {
      type: "PULSE",
      unit: "bpm",
      value: 80,
      measuredAt: new Date(meal + 30 * 60_000),
    });
    const definition = await prisma.symptomDefinition.create({
      data: { userId: owner.id, labelEncrypted: encryptToBytes("Bloating") },
    });
    await prisma.symptomEvent.create({
      data: {
        userId: owner.id,
        definitionId: definition.id,
        occurredAt: new Date(meal + 45 * 60_000),
        intensity: 4,
      },
    });
    const read = async (sections: string[]) => {
      const delegateUser = await makeUser({ timezone: "UTC" });
      await makeGrant(owner, delegateUser, {
        access: "READ",
        scopeJson: sections,
      });
      const delegate = await makeSession(delegateUser);
      await switchSessionTo(delegate.sessionId, owner.id);
      const res = await callRoute<{
        heartRate: { after: { count: number } } | null;
        symptoms: unknown[];
      }>(AFTER, {
        method: "GET",
        route: "/api/nutrition/meals/{id}/after",
        params: { id },
        auth: delegate,
      });
      await switchSessionTo(delegate.sessionId, null);
      return res;
    };
    const measurementsOnly = await read(["measurements"]);
    expect(measurementsOnly.status).toBe(200);
    expect(measurementsOnly.data.heartRate?.after.count).toBe(1);
    expect(measurementsOnly.data.symptoms).toEqual([]);
    const withIllness = await read(["measurements", "illness"]);
    expect(withIllness.data.symptoms).toHaveLength(1);
  });
});

describe("Health Connect meals and their derived day totals", () => {
  async function hcMeal(
    userId: string,
    externalId: string,
    occurredAt: string,
    energy: number,
  ) {
    return prisma.mealEntry.create({
      data: {
        userId,
        source: "HEALTH_CONNECT",
        externalId,
        occurredAt: new Date(occurredAt),
        mealType: "unknown",
        nutrients: { energy },
      },
    });
  }

  it("takes a deleted meal out of its day's total", async () => {
    const user = await mealUser();
    const session = await makeSession(user);
    const a = await hcMeal(user.id, "hc:a", "2026-11-30T09:00:00.000Z", 400);
    await hcMeal(user.id, "hc:b", "2026-11-30T12:00:00.000Z", 300);
    const { refreshHealthConnectDayTotals } =
      await import("@/lib/nutrition/meals/day-totals");
    await refreshHealthConnectDayTotals(
      prisma,
      user.id,
      "Europe/Berlin",
      new Set(["2026-11-30"]),
    );
    const energy = () =>
      prisma.nutrientIntakeDay.findFirst({
        where: { userId: user.id, nutrient: "energy" },
        select: { amount: true },
      });
    expect(await energy()).toEqual({ amount: 700 });
    const del = await callRoute(DELETE, {
      method: "DELETE",
      route: "/api/nutrition/meals/{id}",
      params: { id: a.id },
      auth: session,
    });
    expect(del.status).toBe(200);
    expect(await energy()).toEqual({ amount: 300 });
  });

  it("keeps the meal when its day total cannot be written, so the delete can be retried", async () => {
    const user = await mealUser();
    const session = await makeSession(user);
    const a = await hcMeal(user.id, "hc:a", "2026-11-30T09:00:00.000Z", 400);
    await hcMeal(user.id, "hc:b", "2026-11-30T12:00:00.000Z", 300);
    const { refreshHealthConnectDayTotals } =
      await import("@/lib/nutrition/meals/day-totals");
    await refreshHealthConnectDayTotals(
      prisma,
      user.id,
      "Europe/Berlin",
      new Set(["2026-11-30"]),
    );
    const energy = () =>
      prisma.nutrientIntakeDay.findFirst({
        where: { userId: user.id, nutrient: "energy" },
        select: { amount: true },
      });
    const remove = (contract?: { skip: string }) =>
      callRoute(DELETE, {
        method: "DELETE",
        route: "/api/nutrition/meals/{id}",
        params: { id: a.id },
        auth: session,
        contract,
      });
    failNextDayTotalWrite();
    const failed = await remove({
      skip: "an injected server failure, which no route declares",
    });
    expect(failed.status).toBe(500);
    // The delete rolled back with the refresh: the meal and its total stand.
    expect(
      await prisma.mealEntry.findUniqueOrThrow({
        where: { id: a.id },
        select: { deletedAt: true },
      }),
    ).toEqual({ deletedAt: null });
    expect(await energy()).toEqual({ amount: 700 });
    expect((await remove()).status).toBe(200);
    expect(await energy()).toEqual({ amount: 300 });
  });

  it("refuses to report a failed refresh as done, and a second run restores the total", async () => {
    const user = await mealUser();
    await hcMeal(user.id, "hc:a", "2026-11-30T09:00:00.000Z", 400);
    const { refreshHealthConnectDayTotals } =
      await import("@/lib/nutrition/meals/day-totals");
    const refresh = () =>
      refreshHealthConnectDayTotals(
        prisma,
        user.id,
        "Europe/Berlin",
        new Set(["2026-11-30"]),
      );
    failNextDayTotalWrite();
    await expect(refresh()).rejects.toThrow();
    expect(await prisma.nutrientIntakeDay.count()).toBe(0);
    await refresh();
    expect(
      await prisma.nutrientIntakeDay.findMany({
        where: { userId: user.id, nutrient: "energy" },
        select: { amount: true },
      }),
    ).toEqual([{ amount: 400 }]);
  });

  it("lists one app's meals where two apps mirror the same lunch, matching the day total", async () => {
    const user = await mealUser();
    const session = await makeSession(user);
    const twice = async (
      externalId: string,
      app: string,
      at: string,
      kcal: number,
    ) =>
      prisma.mealEntry.create({
        data: {
          userId: user.id,
          source: "HEALTH_CONNECT",
          sourceApp: app,
          externalId,
          occurredAt: new Date(at),
          mealType: "lunch",
          nutrients: { energy: kcal },
        },
      });
    await twice(
      "hc:mfp-lunch",
      "com.myfitnesspal",
      "2026-11-30T11:30:00.000Z",
      520,
    );
    await twice("hc:yz-lunch", "com.yazio", "2026-11-30T11:31:00.000Z", 520);
    await twice("hc:yz-dinner", "com.yazio", "2026-11-30T17:00:00.000Z", 300);
    const { refreshHealthConnectDayTotals } =
      await import("@/lib/nutrition/meals/day-totals");
    await refreshHealthConnectDayTotals(
      prisma,
      user.id,
      "Europe/Berlin",
      new Set(["2026-11-30"]),
    );

    const list = await callRoute<{
      meals: Array<{ id: string; nutrients: { energy: { amount: number } } }>;
    }>(LIST, {
      method: "GET",
      route: "/api/nutrition/meals",
      query: {
        from: "2026-11-29T23:00:00.000Z",
        to: "2026-11-30T23:00:00.000Z",
      },
      auth: session,
    });
    expect(list.status).toBe(200);
    expect(list.data.meals).toHaveLength(2);
    const total = await prisma.nutrientIntakeDay.findFirstOrThrow({
      where: { userId: user.id, nutrient: "energy", day: "2026-11-30" },
      select: { amount: true },
    });
    expect(
      list.data.meals.reduce((sum, m) => sum + m.nutrients.energy.amount, 0),
    ).toBe(total.amount);

    // The nutrient's page says which of the two apps the day counted.
    const { readNutrientDaily } = await import("@/lib/nutrients/read");
    const { days } = await readNutrientDaily(
      user.id,
      "Europe/Berlin",
      "energy",
      3650,
      null,
    );
    expect(days.find((d) => d.day === "2026-11-30")).toMatchObject({
      amount: total.amount,
      sourceApp: "com.yazio",
    });

    // The day view reads the same rows.
    const { readDayMeals } = await import("@/lib/day/meals");
    const { localDayWindow } = await import("@/lib/tz/local-day");
    const { dayStart, dayEnd } = localDayWindow("2026-11-30", "Europe/Berlin");
    const rows = await readDayMeals(user.id, "Europe/Berlin", dayStart, dayEnd);
    expect(rows.map((r) => r.id)).toEqual(list.data.meals.map((m) => m.id));
  });
});
