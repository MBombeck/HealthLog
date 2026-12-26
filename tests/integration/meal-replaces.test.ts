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
import { refreshHealthConnectDayTotals } from "@/lib/nutrition/meals/day-totals";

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

/**
 * Run `work` while the database refuses to write a meal of 13 g protein, on
 * its own word (a constraint) or for the moment (a serialization failure). It
 * stands behind every check of the app, so what is isolated here is isolated
 * whatever the reason.
 */
async function withRefusedMeals<T>(
  sqlstate: "23514" | "40001",
  work: () => Promise<T>,
): Promise<T> {
  await prisma.$executeRawUnsafe(`
    CREATE FUNCTION test_refuse_meals() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF (NEW.nutrients->>'protein')::float8 = 13 THEN
        RAISE EXCEPTION 'refused' USING ERRCODE = '${sqlstate}';
      END IF;
      -- Every other write still holds the account's lock, also after one of
      -- them was refused and undone.
      IF NOT EXISTS (
        SELECT 1 FROM pg_locks
        WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted
      ) THEN
        RAISE EXCEPTION 'lock lost' USING ERRCODE = '40001';
      END IF;
      RETURN NEW;
    END $$`);
  await prisma.$executeRawUnsafe(`
    CREATE TRIGGER test_refuse_meals BEFORE INSERT OR UPDATE ON meal_entries
    FOR EACH ROW EXECUTE FUNCTION test_refuse_meals()`);
  try {
    return await work();
  } finally {
    await prisma.$executeRawUnsafe(
      "DROP TRIGGER test_refuse_meals ON meal_entries",
    );
    await prisma.$executeRawUnsafe("DROP FUNCTION test_refuse_meals()");
  }
}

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

  it("the same content sent again answers the state, unless another device added to it", async () => {
    const { user, session } = await person();
    const s1 = await one(session, meal(FULL, null));
    // Device A takes a nutrient out; its answer is lost, so it sends the same
    // again and gets the state it missed.
    const missed = await one(session, meal(PART, s1.state));
    const again = await one(session, meal(PART, s1.state));
    expect(again).toMatchObject({ status: "unchanged", state: missed.state });
    expect(
      (await one(session, meal({ energy: 520 }, again.state))).status,
    ).toBe("updated");

    // Device B adds to the meal while A waits: A's content is a part now, and
    // the state from before B does not let it through.
    await prisma.mealEntry.deleteMany({ where: { userId: user.id } });
    const known = await one(session, meal(FULL, null));
    const lost = await one(session, meal(PART, known.state));
    await one(session, meal({ ...PART, fat: 9 }, null));
    for (const named of [known.state, lost.state, null]) {
      expect(await one(session, meal(PART, named))).toEqual({
        index: 0,
        status: "skipped",
        reason: REFUSED,
      });
    }
    expect(await stored(user.id)).toEqual({ ...PART, fat: 9 });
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

describe("a meal that cannot be written", () => {
  const batch = () => [
    meal({ energy: 100 }, null, { externalId: "before" }),
    meal({ protein: 13 }, null, { externalId: "impossible" }),
    meal({ energy: 300 }, null, { externalId: "after" }),
    meal({ energy: 410 }, null, { externalId: "stored" }),
    meal({ energy: 50, protein: 13 }, null, { externalId: "worsened" }),
  ];

  it("is left out alone, and its neighbours land with their state", async () => {
    const { user, session } = await person();
    await send(
      session,
      meal({ energy: 400 }, null, { externalId: "stored" }),
      meal({ energy: 50 }, null, { externalId: "worsened" }),
    );
    const answers = await withRefusedMeals("23514", () =>
      send(session, ...batch()),
    );
    const state = expect.any(String);
    const id = expect.any(String);
    expect(answers).toEqual([
      { index: 0, status: "inserted", id, state },
      { index: 1, status: "skipped", reason: "unwritable" },
      { index: 2, status: "inserted", id, state },
      { index: 3, status: "updated", id, state },
      { index: 4, status: "skipped", reason: "unwritable" },
    ]);
    const rows = await prisma.mealEntry.findMany({
      where: { userId: user.id },
      orderBy: { externalId: "asc" },
      select: { externalId: true, nutrients: true },
    });
    expect(rows).toEqual([
      { externalId: "after", nutrients: { energy: 300 } },
      { externalId: "before", nutrients: { energy: 100 } },
      { externalId: "stored", nutrients: { energy: 410 } },
      // What it held before the refused write.
      { externalId: "worsened", nutrients: { energy: 50 } },
    ]);
    // The states answered are the stored ones.
    const lower = await one(
      session,
      meal({ energy: 1 }, answers[3]!.state, { externalId: "stored" }),
    );
    expect(lower.status).toBe("updated");
  });

  it("sent twice in one batch, leaves what the version before it was", async () => {
    const { user, session } = await person();
    const twice = { externalId: "twice" };
    const kept = { externalId: "kept" };
    await send(session, meal({ energy: 50 }, null, kept));
    const answers = await withRefusedMeals("23514", () =>
      send(
        session,
        meal({ energy: 100 }, undefined, twice),
        meal({ energy: 110 }, undefined, twice),
        meal({ protein: 13 }, undefined, twice),
        meal({ energy: 50 }, undefined, kept),
        meal({ protein: 13 }, undefined, kept),
      ),
    );
    expect(answers.map((r) => r.reason ?? r.status)).toEqual([
      "inserted",
      "updated",
      "unwritable",
      "unchanged",
      "unwritable",
    ]);
    const rows = await prisma.mealEntry.findMany({
      where: { userId: user.id },
      orderBy: { externalId: "asc" },
      select: { externalId: true, nutrients: true },
    });
    expect(rows).toEqual([
      { externalId: "kept", nutrients: { energy: 50 } },
      { externalId: "twice", nutrients: { energy: 110 } },
    ]);
    // The state answered names the version that stands.
    const lower = meal({ energy: 1 }, answers[0]!.state, twice);
    expect((await one(session, lower)).status).toBe("updated");
  });

  it("waits for the account's lock before it writes one by one", async () => {
    const { user, session } = await person();
    const other = prisma.$transaction(
      async (tx) => {
        await lockMeasurementUser(tx, user.id);
        const sent = withRefusedMeals("23514", () => send(session, ...batch()));
        // The batch waits here, savepoint or not.
        await new Promise((r) => setTimeout(r, 1500));
        const before = await tx.mealEntry.count({ where: { userId: user.id } });
        return { sent, before };
      },
      { timeout: 20_000 },
    );
    const { sent, before } = await other;
    expect(before).toBe(0);
    expect((await sent).map((r) => r.reason ?? r.status)).toEqual([
      "inserted",
      "unwritable",
      "inserted",
      "inserted",
      "unwritable",
    ]);
  });

  it("fails the whole batch when the next try may store it, and lands then", async () => {
    const { user, session } = await person();
    const failed = await withRefusedMeals("40001", () =>
      send(session, ...batch()),
    );
    expect(new Set(failed.map((r) => r.reason))).toEqual(
      new Set(["upsert_failed"]),
    );
    expect(await prisma.mealEntry.count({ where: { userId: user.id } })).toBe(
      0,
    );
    const again = await send(session, ...batch());
    expect(new Set(again.map((r) => r.status))).toEqual(new Set(["inserted"]));
  });

  it("is refused before the write when no try could store it", async () => {
    const { user, session } = await person();
    for (const body of [
      { meals: [meal(FULL, undefined, { externalId: "a\u0000b" })] },
      { deletes: ["a\u0000b"] },
      { meals: [meal(FULL, undefined, { externalId: "a\ud800b" })] },
    ]) {
      const res = await callRoute(postMeals, {
        method: "POST",
        route: "/api/nutrition/meals/batch",
        auth: session,
        body,
      });
      expect(res.status).toBe(422);
    }
    expect(await prisma.mealEntry.count({ where: { userId: user.id } })).toBe(
      0,
    );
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

  const sendRecords = (auth: RouteAuth, key: string, records: unknown[]) =>
    callRoute<{ results: MealResult[] }>(postHealthConnect, {
      method: "POST",
      route: "/api/health-connect/batch",
      auth,
      headers: { "Idempotency-Key": key },
      body: { phase: "live", records },
    });

  async function sendRecord(auth: RouteAuth, raw: unknown) {
    const key = `meal-replaces-${++seq}-${Date.now()}`;
    const res = await sendRecords(auth, key, [raw]);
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

  const other = "6b1f0000-0000-4000-8000-0000000000aa";
  const twoRecords = () => [
    record({ energy: 350_000 }),
    record({ protein: 13 }, undefined, other),
  ];

  it("a failed write fails the batch, so the phone sends it again", async () => {
    const { user, auth } = await phone();
    // The app takes any answer in a 200 as final and would lose the meal.
    const failed = await withRefusedMeals("40001", () =>
      sendRecords(auth, "the-same-key", twoRecords()),
    );
    expect(failed.status).toBe(500);
    const retried = await sendRecords(auth, "the-same-key", twoRecords());
    expect(retried.status).toBe(200);
    expect(retried.data.results.map((r) => r.status)).toEqual([
      "inserted",
      "inserted",
    ]);
    expect(await total(user.id)).toEqual([
      ["energy", 350],
      ["protein", 13],
    ]);
  });

  it("a record the database refuses is left out alone, and never blocks the rest", async () => {
    const { user, auth } = await phone();
    const res = await withRefusedMeals("23514", () =>
      sendRecords(auth, `refused-${Date.now()}`, twoRecords()),
    );
    expect(res.status).toBe(200);
    expect(res.data.results).toEqual([
      { kind: "record", index: 0, status: "inserted" },
      { kind: "record", index: 1, status: "skipped", reason: "unwritable" },
    ]);
    expect(await total(user.id)).toEqual([["energy", 350]]);
  });

  it.each(["deleted", "moved to another day"])(
    "the day total follows a meal that was %s, also when adding it up failed once",
    async (change) => {
      const { user, auth } = await phone();
      const meals = [
        record({ energy: 350_000 }),
        record({ energy: 100_000 }, undefined, other),
      ];
      const first = await sendRecords(auth, "both-meals-first", meals);
      expect(first.data.results.map((r) => r.status)).toEqual([
        "inserted",
        "inserted",
      ]);
      const post = () =>
        callRoute<{ results: MealResult[] }>(postHealthConnect, {
          method: "POST",
          route: "/api/health-connect/batch",
          auth,
          headers: { "Idempotency-Key": "the-change" },
          body: {
            phase: "live",
            ...(change === "deleted"
              ? { deletes: [other] }
              : {
                  records: [
                    {
                      ...meals[1],
                      start: "2026-12-18T12:30:00.000Z",
                      end: "2026-12-18T12:40:00.000Z",
                    },
                  ],
                }),
          },
        });
      await prisma.$executeRaw`
        CREATE FUNCTION test_busy_days() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'busy' USING ERRCODE = '55P03'; END $$`;
      await prisma.$executeRaw`
        CREATE TRIGGER test_busy_days BEFORE INSERT OR UPDATE
        ON nutrient_intake_days FOR EACH ROW EXECUTE FUNCTION test_busy_days()`;
      try {
        expect((await post()).status).toBe(500);
      } finally {
        await prisma.$executeRaw`DROP TRIGGER test_busy_days ON nutrient_intake_days`;
        await prisma.$executeRaw`DROP FUNCTION test_busy_days()`;
      }
      const again = await post();
      expect(again.status).toBe(200);
      expect(again.data.results[0]!.status).toBe(
        change === "deleted" ? "deleted" : "updated",
      );
      const day = await prisma.nutrientIntakeDay.findFirstOrThrow({
        where: { userId: user.id, day: "2026-12-19", nutrient: "energy" },
      });
      expect(day.amount).toBe(350);
    },
  );

  it("a record no try could store is malformed by itself, and its neighbour lands", async () => {
    const { auth } = await phone();
    const broken = record({ energy: 100 });
    const res = await sendRecords(auth, `broken-${Date.now()}`, [
      { ...broken, package: "com.\u0000example" },
      { ...broken, device: { model: "Pixel\u00008" } },
      { ...broken, device: { manufacturer: "\u0000" } },
      { ...broken, package: "com.\ud800example" },
      record(
        { energy: 350_000 },
        undefined,
        "6b1f0000-0000-4000-8000-0000000000aa",
      ),
    ]);
    expect(res.status).toBe(200);
    expect(res.data.results.map((r) => r.reason ?? r.status)).toEqual([
      "malformed",
      "malformed",
      "malformed",
      "malformed",
      "inserted",
    ]);
  });

  it("a meal from the year 5 empties no other day", async () => {
    const { user, auth } = await phone();
    const old = {
      ...record({ energy: 90_000 }, undefined, other),
      start: "0005-01-01T12:00:00.000Z",
      end: "0005-01-01T12:10:00.000Z",
    };
    const res = await sendRecords(auth, "year-five-meal", [
      record({ energy: 350_000 }),
      old,
    ]);
    expect(res.status).toBe(200);
    expect(res.data.results.map((r) => r.reason ?? r.status)[0]).toBe(
      "inserted",
    );
    expect(res.data.results[1]!.status).not.toBe("inserted");
    expect(await total(user.id)).toEqual([["energy", 350]]);

    // One an earlier version stored.
    await prisma.mealEntry.create({
      data: {
        userId: user.id,
        source: "HEALTH_CONNECT",
        externalId: `hc:${other}`,
        occurredAt: new Date(old.start),
        nutrients: { energy: 90 },
      },
    });
    const gone = await callRoute<{ results: MealResult[] }>(postHealthConnect, {
      method: "POST",
      route: "/api/health-connect/batch",
      auth,
      headers: { "Idempotency-Key": "year-five-delete" },
      body: {
        phase: "live",
        records: [record({ energy: 340_000 })],
        deletes: [other],
      },
    });
    expect(gone.status).toBe(200);
    await refreshHealthConnectDayTotals(
      prisma,
      user.id,
      "Europe/Berlin",
      new Set(["2026-12-19", "5-01-01"]),
    );
    expect(await total(user.id)).toEqual([["energy", 340]]);
  });

  it("the day total counts a meal that lands while it is added up", async () => {
    const { user } = await phone();
    const entry = (externalId: string, protein: number) => ({
      userId: user.id,
      source: "HEALTH_CONNECT",
      sourceApp: "com.example.tracker",
      externalId,
      occurredAt: new Date("2026-12-19T12:30:00.000Z"),
      nutrients: { protein },
    });
    await prisma.mealEntry.create({ data: entry("first", 10) });
    const { refreshed } = await prisma.$transaction(
      async (tx) => {
        await lockMeasurementUser(tx, user.id);
        await tx.mealEntry.create({ data: entry("second", 20) });
        const refreshed = refreshHealthConnectDayTotals(
          prisma,
          user.id,
          "UTC",
          new Set(["2026-12-19"]),
        );
        await new Promise((r) => setTimeout(r, 1500));
        return { refreshed };
      },
      { timeout: 20_000 },
    );
    await refreshed;
    expect(await total(user.id)).toEqual([["protein", 30]]);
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
