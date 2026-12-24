/**
 * A half-known meal never replaces a full one (`@/lib/nutrition/meals/state`),
 * through the real routes and against a real Postgres.
 *
 * A meal is replaced whole, and a group of loose samples has the same id on
 * every device. So a new phone that knows some of the samples, or one that may
 * no longer read a nutrient, sent a part and the server kept the part. An
 * entry with `replaces` lowers a stored meal only when it names the state it
 * lowers; without the field everything is as before.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST as postHealthConnect } from "@/app/api/health-connect/batch/route";
import { POST as pair } from "@/app/api/health-connect/pair/route";
import { POST as mintPairing } from "@/app/api/health-connect/pairing/route";
import { GET as readState } from "@/app/api/health-connect/state/route";
import { DELETE as deleteMeal } from "@/app/api/nutrition/meals/[id]/route";
import { POST as postMeals } from "@/app/api/nutrition/meals/batch/route";

import { lockMeasurementUser } from "@/lib/export/restore-lock";

import { anonymous, callRoute, type RouteAuth } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn().mockResolvedValue(undefined),
}));

const prisma = getPrismaClient();
beforeEach(() => truncateAllTables(prisma));

const REFUSED = "would_lose_nutrients";
const UNITS: Record<string, string> = { energy: "kcal", sodium: "mg" };
type Amounts = Record<string, number>;
type Replaces = string | readonly string[] | null | undefined;

const FULL: Amounts = { energy: 520, protein: 32.5, sodium: 870 };
const PART: Amounts = { energy: 520, protein: 32.5 };

function meal(
  amounts: Amounts,
  replaces?: Replaces,
  over: Record<string, unknown> = {},
) {
  return {
    externalId: `hkg:${"c".repeat(64)}`,
    occurredAt: "2026-12-19T12:30:00.000Z",
    name: "Lentil soup",
    mealType: "lunch",
    nutrients: Object.fromEntries(
      Object.entries(amounts).map(([code, amount]) => [
        code,
        { amount, unit: UNITS[code] ?? "g" },
      ]),
    ),
    ...(replaces === undefined ? {} : { replaces }),
    ...over,
  };
}

async function person() {
  const user = await makeUser({
    timezone: "UTC",
    modulePreferencesJson: { nutrients: true },
  });
  return { user, session: await makeSession(user) };
}

interface MealResult {
  index: number;
  status: string;
  id?: string;
  reason?: string;
  state?: string;
}

async function send(auth: RouteAuth, ...meals: unknown[]) {
  const res = await callRoute<{ meals: MealResult[] }>(postMeals, {
    method: "POST",
    route: "/api/nutrition/meals/batch",
    auth,
    body: { meals },
  });
  expect(res.status).toBe(200);
  return res.data.meals;
}

const one = async (auth: RouteAuth, entry: unknown) =>
  (await send(auth, entry))[0]!;

const stored = async (userId: string) =>
  (await prisma.mealEntry.findFirstOrThrow({ where: { userId } })).nutrients;

describe("replaces on a meal", () => {
  it("an app that does not send the field replaces the meal whole, a part included", async () => {
    const { user, session } = await person();
    await send(session, meal(FULL));
    expect((await one(session, meal(PART))).status).toBe("updated");
    expect(await stored(user.id)).toEqual(PART);
  });

  it("a new device's part does not replace the full meal, and the rest of the batch lands", async () => {
    const { user, session } = await person();
    await send(session, meal(FULL, null));
    const other = { externalId: "another-meal" };
    const answers = await send(
      session,
      meal(PART, null),
      meal({ energy: 100 }, null, other),
    );
    // Nothing in the refusal that would let the next request through.
    expect(answers[0]).toEqual({
      index: 0,
      status: "skipped",
      reason: REFUSED,
    });
    expect(answers[1]!.status).toBe("inserted");
    // A smaller amount is a part too.
    expect(await one(session, meal({ ...FULL, sodium: 10 }, null))).toEqual({
      index: 0,
      status: "skipped",
      reason: REFUSED,
    });
    expect(
      await prisma.mealEntry.findFirstOrThrow({
        where: { userId: user.id, externalId: meal(FULL).externalId },
        select: { nutrients: true },
      }),
    ).toEqual({ nutrients: FULL });
  });

  it("the device that names the stored state takes a nutrient out", async () => {
    const { user, session } = await person();
    const first = await one(session, meal(FULL, null));
    expect(first.state).toEqual(expect.any(String));
    const less = await one(session, meal(PART, first.state));
    expect(less.status).toBe("updated");
    expect(less.state).not.toBe(first.state);
    expect(await stored(user.id)).toEqual(PART);
    // The state it named is gone now.
    expect((await one(session, meal({ energy: 1 }, first.state))).reason).toBe(
      REFUSED,
    );
  });

  it("what grows or stays needs no state, a new name or time included", async () => {
    const { session } = await person();
    const part = await one(session, meal(PART, null));
    const full = await one(session, meal(FULL, null));
    expect(full.status).toBe("updated");
    const same = await one(session, meal(FULL, null));
    expect(same).toMatchObject({ status: "unchanged", state: full.state });
    const renamed = await one(session, meal(FULL, null, { name: "Soup" }));
    expect(renamed).toMatchObject({ status: "updated", state: full.state });
    // A nutrient stored as 0 is nothing to lose.
    const zero = { externalId: "with-a-zero" };
    await one(session, meal({ energy: 90, sodium: 0 }, null, zero));
    expect((await one(session, meal({ energy: 90 }, null, zero))).status).toBe(
      "updated",
    );
    expect(part.state).not.toBe(full.state);
  });

  it("within one batch a part does not replace the meal before it", async () => {
    const { user, session } = await person();
    const [full, part] = await send(
      session,
      meal(FULL, null),
      meal(PART, null),
    );
    expect(full!.status).toBe("inserted");
    expect(part!.reason).toBe(REFUSED);
    expect(await stored(user.id)).toEqual(FULL);
    // The state answered is the one the next request can name.
    expect((await one(session, meal(PART, full!.state))).status).toBe(
      "updated",
    );
  });

  it("a meal its source deleted comes back with what the source sends", async () => {
    const { user, session } = await person();
    await send(session, meal(FULL, null));
    await callRoute(postMeals, {
      method: "POST",
      route: "/api/nutrition/meals/batch",
      auth: session,
      body: { deletes: [meal(FULL).externalId] },
    });
    expect((await one(session, meal(PART, null))).status).toBe("updated");
    expect(await stored(user.id)).toEqual(PART);
  });

  it("takes a short list, for a device whose last answer got lost", async () => {
    const { session } = await person();
    const first = await one(session, meal(PART, null));
    const second = await one(session, meal(FULL, null));
    expect(
      (await one(session, meal({ energy: 5 }, [first.state!]))).reason,
    ).toBe(REFUSED);
    expect(
      (await one(session, meal({ energy: 5 }, [first.state!, second.state!])))
        .status,
    ).toBe("updated");
    const tooMany = await callRoute(postMeals, {
      method: "POST",
      route: "/api/nutrition/meals/batch",
      auth: session,
      body: { meals: [meal(PART, ["a", "b", "c", "d", "e"])] },
    });
    expect(tooMany.status).toBe(422);
  });

  it("the state follows the stored amounts, not their order, and tells two meals apart", async () => {
    const { user, session } = await person();
    const first = await one(
      session,
      meal({ energy: 520.0004, protein: 3 }, null),
    );
    const again = await one(session, meal({ protein: 3, energy: 520 }, null));
    expect(again).toMatchObject({ status: "unchanged", state: first.state });
    const twin = await one(
      session,
      meal({ energy: 520, protein: 3 }, null, { externalId: "twin" }),
    );
    expect(twin.state).not.toBe(first.state);
    // Nowhere but in the answer.
    const logged = await prisma.auditLog.findMany({
      where: { userId: user.id },
      select: { details: true },
    });
    expect(JSON.stringify(logged)).not.toContain(first.state);
  });

  it("compares and writes in one step, on a stored meal and on a new one", async () => {
    const { user, session } = await person();
    const before = await one(session, meal(PART, null));
    const id = before.id!;
    const fresh = { externalId: "arrives-twice" };
    const waiting = await prisma.$transaction(
      async (tx) => {
        await lockMeasurementUser(tx, user.id);
        await tx.mealEntry.update({ where: { id }, data: { nutrients: FULL } });
        await tx.mealEntry.create({
          data: {
            userId: user.id,
            source: "APPLE_HEALTH",
            externalId: fresh.externalId,
            occurredAt: new Date("2026-12-19T12:30:00.000Z"),
            nutrients: FULL,
          },
        });
        const sent = send(
          session,
          meal({ energy: 1 }, before.state),
          meal(PART, null, fresh),
        );
        await new Promise((r) => setTimeout(r, 1500));
        return { sent };
      },
      { timeout: 20_000 },
    );
    expect((await waiting.sent).map((r) => r.reason)).toEqual([
      REFUSED,
      REFUSED,
    ]);
    const rows = await prisma.mealEntry.findMany({
      where: { userId: user.id },
      select: { nutrients: true },
    });
    expect(rows).toEqual([{ nutrients: FULL }, { nutrients: FULL }]);
  });

  it("a meal the person deleted stays refused as before, whatever it names", async () => {
    const { session } = await person();
    const first = await one(session, meal(FULL, null));
    await callRoute(deleteMeal, {
      method: "DELETE",
      route: "/api/nutrition/meals/{id}",
      params: { id: first.id! },
      auth: session,
    });
    expect(await one(session, meal(FULL, first.state))).toEqual({
      index: 0,
      status: "skipped",
      reason: "deleted",
    });
  });
});

describe("replaces on a Health Connect meal", () => {
  async function phone() {
    const p = await person();
    const minted = await callRoute<{ code: string }>(mintPairing, {
      method: "POST",
      route: "/api/health-connect/pairing",
      auth: p.session,
    });
    const paired = await callRoute<{ token: string; deviceId: string }>(pair, {
      method: "POST",
      route: "/api/health-connect/pair",
      auth: anonymous,
      body: {
        code: minted.data.code,
        installId: "install-meal-replaces",
        deviceModel: "Pixel-8",
      },
    });
    const device = await prisma.device.findUniqueOrThrow({
      where: { id: paired.data.deviceId },
      select: { apiToken: { select: { id: true, permissions: true } } },
    });
    const auth: RouteAuth = {
      kind: "bearer",
      userId: p.user.id,
      token: paired.data.token,
      tokenId: device.apiToken!.id,
      permissions: device.apiToken!.permissions,
    };
    return { user: p.user, auth };
  }

  let seq = 0;
  const record = (
    fields: Record<string, number>,
    replaces?: Replaces,
    id = "6b1f0000-0000-4000-8000-000000000001",
  ) => ({
    id,
    type: "NutritionRecord",
    package: "com.example.tracker",
    start: "2026-12-19T12:30:00.000Z",
    end: "2026-12-19T12:40:00.000Z",
    fields,
    ...(replaces === undefined ? {} : { replaces }),
  });

  async function sendRecord(auth: RouteAuth, raw: unknown) {
    const res = await callRoute<{ results: MealResult[] }>(postHealthConnect, {
      method: "POST",
      route: "/api/health-connect/batch",
      auth,
      headers: { "Idempotency-Key": `meal-replaces-${++seq}-${Date.now()}` },
      body: { phase: "live", records: [raw] },
    });
    expect(res.status).toBe(200);
    return res.data.results[0]!;
  }

  const total = async (userId: string) =>
    (
      await prisma.nutrientIntakeDay.findMany({
        where: { userId, amount: { gt: 0 } },
        orderBy: { nutrient: "asc" },
        select: { nutrient: true, amount: true },
      })
    ).map((r) => [r.nutrient, r.amount]);

  it("follows the same rule, and the day total does not shrink with a refused part", async () => {
    const { user, auth } = await phone();
    const state = await callRoute<{ capabilities: string[] }>(readState, {
      method: "GET",
      route: "/api/health-connect/state",
      auth,
    });
    expect(state.data.capabilities).toContain("meal-replaces");

    const full = { energy: 350_000, protein: 12.5 };
    const first = await sendRecord(auth, record(full, null));
    expect(first).toMatchObject({
      status: "inserted",
      state: expect.any(String),
    });
    const before = await total(user.id);
    expect(before).toEqual([
      ["energy", 350],
      ["protein", 12.5],
    ]);

    const refused = await sendRecord(auth, record({ energy: 350_000 }, null));
    expect(refused).toEqual({
      kind: "record",
      index: 0,
      status: "skipped",
      reason: REFUSED,
    });
    expect(await total(user.id)).toEqual(before);

    expect(
      (await sendRecord(auth, record({ energy: 350_000 }, first.state))).status,
    ).toBe("updated");
    expect(await total(user.id)).toEqual([["energy", 350]]);
  });

  it("an app without the field gets the answer it always got", async () => {
    const { auth } = await phone();
    expect(
      await sendRecord(auth, record({ energy: 350_000, protein: 12.5 })),
    ).toEqual({ kind: "record", index: 0, status: "inserted" });
    expect(await sendRecord(auth, record({ energy: 350_000 }))).toEqual({
      kind: "record",
      index: 0,
      status: "updated",
    });
  });
});
