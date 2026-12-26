/**
 * A half-known day total never replaces a full one
 * (`src/lib/measurements/day-total-replaces.ts`), through the real routes and
 * against a real Postgres.
 *
 * A new phone whose health store is only partly filled sends a smaller total
 * for a day the old phone counted whole. An entry that carries `replaces`, the
 * total this device last sent for the day or null, is lowered onto the stored
 * total only when it names it. An entry without the field behaves as before and
 * never gets the reason, since an app that does not know it would retry.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST as postHealthConnect } from "@/app/api/health-connect/batch/route";
import { GET as readState } from "@/app/api/health-connect/state/route";
import { POST as mintPairing } from "@/app/api/health-connect/pairing/route";
import { POST as pair } from "@/app/api/health-connect/pair/route";
import { DELETE as deleteMeasurement } from "@/app/api/measurements/[id]/route";
import { POST as postNutrients } from "@/app/api/nutrients/batch/route";
import { lockMeasurementUser } from "@/lib/export/restore-lock";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";

import { anonymous, callRoute, type RouteAuth } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn().mockResolvedValue(undefined),
}));

const TZ = "Europe/Berlin";
const prisma = getPrismaClient();
const DAY = shiftDateKey(userDayKey(new Date(), TZ), -2);
beforeEach(() => truncateAllTables(prisma));

const LOWER = "lower_than_stored";
type Replaces = number | readonly number[] | null | undefined;

const field = (replaces: Replaces) =>
  replaces === undefined ? {} : { replaces };

async function person() {
  const user = await makeUser({
    timezone: TZ,
    modulePreferencesJson: { nutrients: true },
  });
  return { user, session: await makeSession(user) };
}

type Person = Awaited<ReturnType<typeof person>>;

async function pairPhone(p: Person, model: string): Promise<RouteAuth> {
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
      installId: `install-day-replaces-${model}`,
      deviceModel: model,
    },
  });
  expect(paired.status).toBe(200);
  const device = await prisma.device.findUniqueOrThrow({
    where: { id: paired.data.deviceId },
    select: { apiToken: { select: { id: true, permissions: true } } },
  });
  return {
    kind: "bearer",
    userId: p.user.id,
    token: paired.data.token,
    tokenId: device.apiToken!.id,
    permissions: device.apiToken!.permissions,
  };
}

let seq = 0;

async function sendNutrients(auth: RouteAuth, entries: unknown[]) {
  const res = await callRoute<{
    entries: Array<{ status: string; reason?: string }>;
  }>(postNutrients, {
    method: "POST",
    route: "/api/nutrients/batch",
    auth,
    body: { entries },
  });
  expect(res.status).toBe(200);
  return res.data.entries.map((e) => e.reason ?? e.status);
}

async function sendPhone(auth: RouteAuth, aggregates: unknown[]) {
  const res = await callRoute<{
    results: Array<{ status: string; reason?: string }>;
  }>(postHealthConnect, {
    method: "POST",
    route: "/api/health-connect/batch",
    auth,
    headers: { "Idempotency-Key": `day-replaces-${++seq}-${Date.now()}` },
    body: { phase: "live", aggregates },
  });
  expect(res.status).toBe(200);
  return res.data.results.map((r) => r.reason ?? r.status);
}

const protein = (amount: number, replaces?: Replaces, computedAt?: string) => ({
  day: DAY,
  nutrient: "protein",
  unit: "g",
  amount,
  ...field(replaces),
  ...(computedAt && { computedAt }),
});

const hc = (
  metric: string,
  value: number,
  replaces?: Replaces,
  computedAt?: string,
) => ({
  metric,
  day: DAY,
  value,
  ...field(replaces),
  ...(computedAt && { computedAt }),
});
const steps = (value: number, replaces?: Replaces, computedAt?: string) =>
  hc("STEPS_COUNT_TOTAL", value, replaces, computedAt);

const storedProtein = async (userId: string) =>
  (
    await prisma.nutrientIntakeDay.findMany({
      where: { userId, nutrient: "protein" },
      select: { amount: true },
    })
  ).map((r) => r.amount);

const live = async (
  userId: string,
  type: "ACTIVITY_STEPS" | "ACTIVE_ENERGY_BURNED",
) =>
  (
    await prisma.measurement.findMany({
      where: { userId, type, deletedAt: null },
      select: { value: true },
    })
  ).map((r) => r.value);

const T1 = "2026-12-20T08:00:00.000Z";
const T2 = "2026-12-20T09:00:00.000Z";
const T3 = "2026-12-20T10:00:00.000Z";

describe("nutrient day totals", () => {
  it("a new device does not lower a day it never sent, and the rest of the batch lands", async () => {
    const { user, session } = await person();
    await sendNutrients(session, [protein(80, null)]);
    expect(
      await sendNutrients(session, [
        protein(20, null),
        { ...protein(30, null), nutrient: "carbohydrates" },
      ]),
    ).toEqual([LOWER, "inserted"]);
    expect(await sendNutrients(session, [protein(0, null)])).toEqual([LOWER]);
    expect(await storedProtein(user.id)).toEqual([80]);
    // A figure at least as high needs no proof.
    expect(await sendNutrients(session, [protein(80, null)])).toEqual([
      "updated",
    ]);
    expect(await sendNutrients(session, [protein(95, null)])).toEqual([
      "updated",
    ]);
  });

  it("the same device lowers its own figure, down to 0", async () => {
    const { user, session } = await person();
    await sendNutrients(session, [protein(80.3, null)]);
    expect(await sendNutrients(session, [protein(20.1, 80.3)])).toEqual([
      "updated",
    ]);
    expect(await sendNutrients(session, [protein(0, 20.1)])).toEqual([
      "updated",
    ]);
    expect(await storedProtein(user.id)).toEqual([0]);
  });

  it("an app that does not send the field overwrites as before", async () => {
    const { user, session } = await person();
    await sendNutrients(session, [protein(80)]);
    expect(await sendNutrients(session, [protein(20)])).toEqual(["updated"]);
    expect(await sendNutrients(session, [protein(0)])).toEqual(["updated"]);
    expect(await storedProtein(user.id)).toEqual([0]);
  });

  it("holds together with computedAt: both have to admit the figure", async () => {
    const { user, session } = await person();
    await sendNutrients(session, [protein(80, null, T2)]);
    expect(await sendNutrients(session, [protein(20, 80, T1)])).toEqual([
      "stale",
    ]);
    expect(await sendNutrients(session, [protein(20, 70, T3)])).toEqual([
      LOWER,
    ]);
    expect(await sendNutrients(session, [protein(20, 80, T3)])).toEqual([
      "updated",
    ]);
    expect(await storedProtein(user.id)).toEqual([20]);
  });

  it("takes a short list: the last confirmed total and one whose answer never came", async () => {
    const { user, session } = await person();
    await sendNutrients(session, [protein(80, null)]);
    // Sent after 80, and the answer was lost: the device cannot know which
    // of the two is stored.
    expect(await sendNutrients(session, [protein(20, [95, 80])])).toEqual([
      "updated",
    ]);
    await sendNutrients(session, [protein(95, null)]);
    expect(await sendNutrients(session, [protein(20, [95, 80])])).toEqual([
      "updated",
    ]);
    await sendNutrients(session, [protein(60, null)]);
    expect(await sendNutrients(session, [protein(10, [95, 80])])).toEqual([
      LOWER,
    ]);
    expect(await storedProtein(user.id)).toEqual([60]);
  });

  it.each([[[]], [[1, 2, 3, 4, 5]], [[1, null]]])(
    "refuses a list that names nothing, or too much: %j",
    async (replaces) => {
      const { session } = await person();
      const res = await callRoute(postNutrients, {
        method: "POST",
        route: "/api/nutrients/batch",
        auth: session,
        body: { entries: [{ ...protein(10), replaces }] },
      });
      expect(res.status).toBe(422);
    },
  );

  it("compares and writes in one step, on a stored day and on a new one", async () => {
    const { user, session } = await person();
    await sendNutrients(session, [protein(10, null)]);
    // The other device's write is under way when this one arrives.
    const waiting = await prisma.$transaction(async (tx) => {
      await tx.nutrientIntakeDay.updateMany({
        where: { userId: user.id, nutrient: "protein" },
        data: { amount: 80 },
      });
      await tx.nutrientIntakeDay.create({
        data: {
          userId: user.id,
          day: DAY,
          nutrient: "carbohydrates",
          unit: "g",
          amount: 200,
          source: "APPLE_HEALTH",
        },
      });
      const sent = sendNutrients(session, [
        protein(40, null),
        { ...protein(50, null), nutrient: "carbohydrates" },
      ]);
      await new Promise((r) => setTimeout(r, 1500));
      return { sent };
    });
    expect(await waiting.sent).toEqual([LOWER, LOWER]);
    expect(await storedProtein(user.id)).toEqual([80]);
  });

  it("a day sent twice whose first total the database refuses takes the second", async () => {
    const p = await person();
    await prisma.$executeRawUnsafe(
      "ALTER TABLE nutrient_intake_days ADD CONSTRAINT test_refuse_777 CHECK (amount <> 777)",
    );
    try {
      expect(
        await sendNutrients(p.session, [protein(777), protein(60)]),
      ).toEqual(["unwritable", "inserted"]);
      expect(await storedProtein(p.user.id)).toEqual([60]);
    } finally {
      await prisma.$executeRawUnsafe(
        "ALTER TABLE nutrient_intake_days DROP CONSTRAINT test_refuse_777",
      );
    }
  });
});

describe("Health Connect day totals", () => {
  it("is announced in state", async () => {
    const p = await person();
    const state = await callRoute<{ capabilities: string[] }>(readState, {
      method: "GET",
      route: "/api/health-connect/state",
      auth: await pairPhone(p, "Pixel-8"),
    });
    expect(state.data.capabilities).toContain("day-total-replaces");
  });

  it("a new phone does not lower a day the old one counted", async () => {
    const p = await person();
    await sendPhone(await pairPhone(p, "Pixel-8"), [steps(9123, null)]);
    const fresh = await pairPhone(p, "Galaxy-S24");
    expect(
      await sendPhone(fresh, [
        steps(300, null),
        hc("DISTANCE_TOTAL", 1200, null),
      ]),
    ).toEqual(["unchanged", "inserted"]);
    expect(await sendPhone(fresh, [steps(0, null)])).toEqual([LOWER]);
    expect(await sendPhone(fresh, [steps(0, 300)])).toEqual(["unchanged"]);
    expect(await live(p.user.id, "ACTIVITY_STEPS")).toEqual([9123]);
  });

  it("the same phone lowers its figure after a deletion, in the stored unit", async () => {
    const p = await person();
    const phone = await pairPhone(p, "Pixel-8");
    const ENERGY = "ACTIVE_CALORIES_TOTAL";
    // Small calories on the wire, rounded kilocalories in the row.
    await sendPhone(phone, [steps(9123, null), hc(ENERGY, 412_345.678, null)]);
    expect(
      await sendPhone(phone, [
        steps(700, 9123),
        hc(ENERGY, 100_000.4, 412_345.678),
      ]),
    ).toEqual(["updated", "updated"]);
    expect(await live(p.user.id, "ACTIVITY_STEPS")).toEqual([700]);
    expect(await sendPhone(phone, [hc(ENERGY, 90_000, 412_345.678)])).toEqual([
      LOWER,
    ]);
  });

  it("takes a short list too, each figure in the stored unit", async () => {
    const p = await person();
    const phone = await pairPhone(p, "Pixel-8");
    const ENERGY = "ACTIVE_CALORIES_TOTAL";
    await sendPhone(phone, [
      steps(9123, null),
      hc(ENERGY, 412_345.678, null),
      hc("HYDRATION_VOLUME_TOTAL", 1.7503, null),
    ]);
    expect(
      await sendPhone(phone, [
        steps(0, [9000, 9123]),
        hc(ENERGY, 90_000, [100, 412_345.678]),
        hc("HYDRATION_VOLUME_TOTAL", 0.5, [2, 1.7503]),
      ]),
    ).toEqual(["updated", "updated", "updated"]);
    expect(await live(p.user.id, "ACTIVITY_STEPS")).toEqual([]);
    expect(await live(p.user.id, "ACTIVE_ENERGY_BURNED")).toEqual([90]);
    expect(await sendPhone(phone, [hc(ENERGY, 10, [100, 200])])).toEqual([
      LOWER,
    ]);
    expect(
      await sendPhone(phone, [steps(5, [1, 2, 3, 4, 5]), steps(5, [])]),
    ).toEqual(["malformed", "malformed"]);
  });

  it("a day the phone emptied has no figure afterwards, not a figure of 0", async () => {
    const p = await person();
    const phone = await pairPhone(p, "Pixel-8");
    await sendPhone(phone, [steps(9123, null, T1)]);
    expect(await sendPhone(phone, [steps(0, 9000, T3)])).toEqual([LOWER]);
    expect(await sendPhone(phone, [steps(0, 9123, T3)])).toEqual(["updated"]);
    expect(await live(p.user.id, "ACTIVITY_STEPS")).toEqual([]);
    const row = await prisma.measurement.findFirstOrThrow({
      where: { userId: p.user.id, type: "ACTIVITY_STEPS" },
    });
    expect(row.deletedAt).not.toBeNull();
    expect(row.syncVersion).toBeGreaterThan(1);
    expect(
      await prisma.measurementRollup.count({
        where: { userId: p.user.id, type: "ACTIVITY_STEPS" },
      }),
    ).toBe(0);
    // Sent again after a lost answer; a late earlier total; a new one.
    expect(await sendPhone(phone, [steps(0, 9123, T3)])).toEqual(["unchanged"]);
    expect(await sendPhone(phone, [steps(9000, null, T2)])).toEqual(["stale"]);
    const T4 = "2026-12-20T11:00:00.000Z";
    expect(await sendPhone(phone, [steps(500, 0, T4)])).toEqual(["updated"]);
    expect(await live(p.user.id, "ACTIVITY_STEPS")).toEqual([500]);
  });

  it("an app that does not send the field overwrites as before, 0 included", async () => {
    const p = await person();
    const phone = await pairPhone(p, "Pixel-8");
    await sendPhone(phone, [steps(9123)]);
    expect(await sendPhone(phone, [steps(300)])).toEqual(["updated"]);
    expect(await sendPhone(phone, [steps(0)])).toEqual(["updated"]);
    expect(await live(p.user.id, "ACTIVITY_STEPS")).toEqual([0]);
  });

  it("water follows the same rule", async () => {
    const p = await person();
    const phone = await pairPhone(p, "Pixel-8");
    const water = (litres: number, replaces?: Replaces) =>
      hc("HYDRATION_VOLUME_TOTAL", litres, replaces);
    const stored = async () =>
      (
        await prisma.nutrientIntakeDay.findMany({
          where: { userId: p.user.id, nutrient: "water" },
          select: { amount: true },
        })
      ).map((r) => r.amount);
    await sendPhone(phone, [water(1.7503, null)]);
    expect(await sendPhone(phone, [water(0.5, null)])).toEqual([LOWER]);
    expect(await sendPhone(phone, [water(0, null)])).toEqual([LOWER]);
    expect(await stored()).toEqual([1750.3]);
    expect(await sendPhone(phone, [water(0.5, 1.7503)])).toEqual(["updated"]);
    expect(await sendPhone(phone, [water(0, 0.5)])).toEqual(["updated"]);
    expect(await stored()).toEqual([]);
    // As every app before the field: 0 takes the figure back.
    await sendPhone(phone, [water(2)]);
    expect(await sendPhone(phone, [water(0)])).toEqual(["updated"]);
    expect(await stored()).toEqual([]);
  });

  it("compares and writes in one step, lowering and emptying", async () => {
    const p = await person();
    const phone = await pairPhone(p, "Pixel-8");
    const NEXT = shiftDateKey(DAY, 1);
    await sendPhone(phone, [steps(1000), { ...steps(1000), day: NEXT }]);
    const waiting = await prisma.$transaction(
      async (tx) => {
        await lockMeasurementUser(tx, p.user.id);
        await tx.measurement.updateMany({
          where: { userId: p.user.id, type: "ACTIVITY_STEPS" },
          data: { value: 9000 },
        });
        const sent = sendPhone(phone, [
          steps(500, 1000),
          { ...steps(0, 1000), day: NEXT },
        ]);
        await new Promise((r) => setTimeout(r, 1500));
        return { sent };
      },
      { timeout: 20_000 },
    );
    expect(await waiting.sent).toEqual([LOWER, LOWER]);
    expect(await live(p.user.id, "ACTIVITY_STEPS")).toEqual([9000, 9000]);
  });

  it("a day the person deleted in HealthLog stays deleted", async () => {
    const p = await person();
    const phone = await pairPhone(p, "Pixel-8");
    await sendPhone(phone, [steps(9123, null)]);
    const row = await prisma.measurement.findFirstOrThrow({
      where: { userId: p.user.id, type: "ACTIVITY_STEPS" },
    });
    await callRoute(deleteMeasurement, {
      method: "DELETE",
      route: "/api/measurements/{id}",
      params: { id: row.id },
      auth: p.session,
    });
    for (const total of [steps(0, 9123), steps(9500, 9123), steps(800, null)]) {
      await sendPhone(phone, [total]);
    }
    expect(await live(p.user.id, "ACTIVITY_STEPS")).toEqual([]);
  });
});

describe("Health Connect day totals of two phones", () => {
  const shownSteps = (userId: string) => live(userId, "ACTIVITY_STEPS");
  const shownWater = async (userId: string) =>
    (
      await prisma.nutrientIntakeDay.findMany({
        where: { userId, nutrient: "water" },
        select: { amount: true },
      })
    ).map((r) => r.amount / 1000);
  const kinds = [
    ["steps", "STEPS_COUNT_TOTAL", 1000, shownSteps],
    ["water", "HYDRATION_VOLUME_TOTAL", 1, shownWater],
  ] as const;

  async function two() {
    const p = await person();
    return {
      userId: p.user.id,
      a: await pairPhone(p, "Pixel-8"),
      b: await pairPhone(p, "Galaxy-S24"),
    };
  }

  it.each(kinds)(
    "%s: each lowers its own figure, the day shows the largest",
    async (_, metric, unit, shown) => {
      const { userId, a, b } = await two();
      const send = (phone: RouteAuth, n: number, replaces: Replaces) =>
        sendPhone(phone, [
          hc(
            metric,
            n * unit,
            typeof replaces === "number" ? replaces * unit : replaces,
          ),
        ]);
      const day = async () => (await shown(userId)).map((v) => v / unit);
      await send(a, 4, null);
      expect(await send(b, 5, null)).toEqual(["updated"]);
      expect(await day()).toEqual([5]);
      // Named is the figure shown, which is the other phone's.
      expect(await send(a, 1, 5)).toEqual([LOWER]);
      expect(await day()).toEqual([5]);
      // Its own: taken, and the day keeps the larger.
      expect(await send(a, 3, 4)).toEqual(["unchanged"]);
      expect(await send(b, 2, 5)).toEqual(["updated"]);
      expect(await day()).toEqual([3]);
    },
  );

  it.each(kinds)(
    "%s: a 0 takes back one phone's figure, the day is empty without any",
    async (_, metric, unit, shown) => {
      const { userId, a, b } = await two();
      const send = (phone: RouteAuth, n: number, replaces: Replaces) =>
        sendPhone(phone, [
          hc(
            metric,
            n * unit,
            typeof replaces === "number" ? replaces * unit : replaces,
          ),
        ]);
      const day = async () => (await shown(userId)).map((v) => v / unit);
      await send(a, 4, null);
      await send(b, 5, null);
      expect(await send(b, 0, 5)).toEqual(["updated"]);
      expect(await day()).toEqual([4]);
      expect(await send(a, 0, 4)).toEqual(["updated"]);
      expect(await day()).toEqual([]);
    },
  );

  it.each(kinds)(
    "%s: a phone without a figure of its own keeps its smaller one beside another's",
    async (_, metric, unit, shown) => {
      const { userId, a, b } = await two();
      const day = async () => (await shown(userId)).map((v) => v / unit);
      await sendPhone(a, [hc(metric, 9 * unit, null)]);
      expect(await sendPhone(b, [hc(metric, 3 * unit, null)])).toEqual([
        "unchanged",
      ]);
      expect(await day()).toEqual([9]);
      // The larger one goes, and the day still knows the smaller.
      expect(await sendPhone(a, [hc(metric, 0, 9 * unit)])).toEqual([
        "updated",
      ]);
      expect(await day()).toEqual([3]);
    },
  );

  it.each(kinds)(
    "%s: a refused figure is not kept as the phone's own",
    async (_, metric, unit, shown) => {
      const { userId, a, b } = await two();
      await sendPhone(a, [hc(metric, 9 * unit, null)]);
      await sendPhone(b, [hc(metric, 5 * unit, null)]);
      expect(await sendPhone(b, [hc(metric, unit, 9 * unit)])).toEqual([LOWER]);
      await sendPhone(a, [hc(metric, 0, 9 * unit)]);
      expect((await shown(userId)).map((v) => v / unit)).toEqual([5]);
    },
  );

  it.each([
    ["with the field", null],
    ["an old app", undefined],
  ])(
    "a day one phone emptied takes what the other counted before (%s)",
    async (_, replaces) => {
      const { userId, a, b } = await two();
      await sendPhone(a, [steps(9000, null, T1)]);
      expect(await sendPhone(a, [steps(0, 9000, T3)])).toEqual(["updated"]);
      expect(await sendPhone(b, [steps(300, replaces, T2)])).toEqual([
        "updated",
      ]);
      expect(await shownSteps(userId)).toEqual([300]);
      // Its own time still counts against the phone that emptied it.
      expect(await sendPhone(a, [steps(8000, null, T2)])).toEqual(["stale"]);
    },
  );

  it("a total no phone is known for is lowered only by naming it", async () => {
    const { userId, a } = await two();
    await sendPhone(a, [steps(9000, null)]);
    // As a restored backup leaves it: the row, and no phone behind it.
    await prisma.healthConnectPhoneFigure.deleteMany({ where: { userId } });
    expect(await sendPhone(a, [steps(300, null)])).toEqual([LOWER]);
    expect(await sendPhone(a, [steps(300, 9000)])).toEqual(["updated"]);
    expect(await shownSteps(userId)).toEqual([300]);
  });

  it.each([
    ["steps", steps(500, null)],
    ["water", hc("HYDRATION_VOLUME_TOTAL", 1, null)],
    [
      "screen time",
      {
        metric: "SCREEN_TIME_DAY",
        day: DAY,
        totalMinutes: 90,
        eveningMinutes: 10,
        unlocks: 5,
        categories: {},
        partial: false,
        computedAt: T1,
        appLevel: false,
      },
    ],
  ])(
    "%s: what a phone counted is written under the account's lock",
    async (_, entry) => {
      const { userId, a } = await two();
      const figures = () => prisma.healthConnectPhoneFigure.count();
      const { sent, during } = await prisma.$transaction(
        async (tx) => {
          await lockMeasurementUser(tx, userId);
          const sent = sendPhone(a, [entry]);
          await new Promise((r) => setTimeout(r, 1500));
          // "Delete all data" holds this lock while it empties the table.
          return { sent, during: await figures() };
        },
        { timeout: 20_000 },
      );
      expect(during).toBe(0);
      expect(await sent).toEqual(["inserted"]);
      expect(await figures()).toBe(1);
    },
  );

  it.each([
    ["for the moment", "40001", 500],
    ["for good", "23514", 200],
  ])("a day row the database refuses %s", async (_, sqlstate, status) => {
    const { userId, a } = await two();
    const entry = steps(777, null);
    const post = (key: string) =>
      callRoute<{ results: Array<{ status: string; reason?: string }> }>(
        postHealthConnect,
        {
          method: "POST",
          route: "/api/health-connect/batch",
          auth: a,
          headers: { "Idempotency-Key": key },
          body: { phase: "live", aggregates: [entry] },
          // Which statuses the route declares is not the point here.
          contract: { skip: "a failed batch" },
        },
      );
    await prisma.$executeRawUnsafe(`
        CREATE FUNCTION test_refuse_day() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.value = 777 THEN
            RAISE EXCEPTION 'refused' USING ERRCODE = '${sqlstate}';
          END IF;
          RETURN NEW;
        END $$`);
    await prisma.$executeRawUnsafe(`
        CREATE TRIGGER test_refuse_day BEFORE INSERT OR UPDATE ON measurements
        FOR EACH ROW EXECUTE FUNCTION test_refuse_day()`);
    try {
      const res = await post(`refused-${sqlstate}`);
      expect(res.status).toBe(status);
      if (status === 200) {
        expect(res.data.results[0]).toMatchObject({
          status: "skipped",
          reason: "unwritable",
        });
      }
    } finally {
      await prisma.$executeRawUnsafe(
        "DROP TRIGGER test_refuse_day ON measurements",
      );
      await prisma.$executeRawUnsafe("DROP FUNCTION test_refuse_day()");
    }
    if (status === 500) {
      const again = await post(`refused-${sqlstate}`);
      expect(again.data.results[0]!.status).toBe("inserted");
      expect(await shownSteps(userId)).toEqual([777]);
    }
  });

  it("a batch whose day total failed still brings the days of its readings up to date", async () => {
    const { userId, a } = await two();
    const post = (weight: number, key: string) =>
      callRoute(postHealthConnect, {
        method: "POST",
        route: "/api/health-connect/batch",
        auth: a,
        headers: { "Idempotency-Key": key },
        body: {
          phase: "live",
          records: [
            {
              id: "6b1f0000-0000-4000-8000-0000000000bb",
              type: "WeightRecord",
              time: `${DAY}T06:00:00.000Z`,
              fields: { weight },
            },
          ],
          aggregates: [steps(weight / 100, null)],
        },
        contract: { skip: "a failed batch, which the route does not declare" },
      });
    const shown = async () =>
      (
        await prisma.measurementRollup.findMany({
          where: { userId, type: "WEIGHT", granularity: "DAY" },
          select: { mean: true },
        })
      ).map((r) => r.mean);
    expect((await post(80_000, "weight-first")).status).toBe(200);
    expect(await shown()).toEqual([80]);

    await prisma.$executeRaw`
      CREATE FUNCTION test_busy_figure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'busy' USING ERRCODE = '55P03'; END $$`;
    await prisma.$executeRaw`
      CREATE TRIGGER test_busy_figure BEFORE INSERT OR UPDATE
      ON health_connect_phone_figures
      FOR EACH ROW EXECUTE FUNCTION test_busy_figure()`;
    try {
      expect((await post(90_000, "weight-second")).status).toBe(500);
    } finally {
      await prisma.$executeRaw`DROP TRIGGER test_busy_figure ON health_connect_phone_figures`;
      await prisma.$executeRaw`DROP FUNCTION test_busy_figure()`;
    }
    // Sent again, the weight reads `unchanged` and touches no day.
    expect(await shown()).toEqual([90]);
  });
});
