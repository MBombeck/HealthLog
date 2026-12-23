/**
 * Two Android phones paired with one account, against a real Postgres
 * (`src/lib/health-connect/phone-figures.ts`): a day holds the largest total
 * either phone counted, whoever sent last; a phone's correction and its 0
 * change its own count only; an hourly mean stays with the first phone; a
 * day's screen time is one phone's as a whole; the app switch reaches that
 * phone's names and not the other's; and a phone paired later does not
 * rewrite what was there before it.
 *
 * And what the server asks a phone to read again (`rereads`): after a removed
 * sync exclusion and after a restore, only of a phone that was paired before.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { callRoute, anonymous } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { POST as mintPairing } from "@/app/api/health-connect/pairing/route";
import { POST as pair } from "@/app/api/health-connect/pair/route";
import { GET as readState } from "@/app/api/health-connect/state/route";
import { POST as postBatch } from "@/app/api/health-connect/batch/route";
import { DELETE as deleteDevice } from "@/app/api/auth/me/devices/[id]/route";
import { askAfterRestore } from "@/lib/health-connect/rereads";
import {
  addSyncExclusion,
  removeSyncExclusion,
} from "@/lib/sync-exclusions/service";
import { readScreenTimeDays } from "@/lib/screen-time/read";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";

vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn().mockResolvedValue(undefined),
}));

const TZ = "Europe/Berlin";
const prisma = getPrismaClient();

beforeEach(() => truncateAllTables(prisma));

const YESTERDAY = () => shiftDateKey(userDayKey(new Date(), TZ), -1);

async function account() {
  const user = await makeUser({ timezone: TZ });
  return { user, session: await makeSession(user) };
}

type Account = Awaited<ReturnType<typeof account>>;

async function pairPhone(a: Account, model: string, install = model) {
  const minted = await callRoute<{ code: string }>(mintPairing, {
    method: "POST",
    route: "/api/health-connect/pairing",
    auth: a.session,
  });
  const paired = await callRoute<{ token: string; deviceId: string }>(pair, {
    method: "POST",
    route: "/api/health-connect/pair",
    auth: anonymous,
    body: {
      code: minted.data.code,
      installId: `install-two-phones-${install}`,
      deviceModel: model,
    },
  });
  expect(paired.status).toBe(200);
  const device = await prisma.device.findUniqueOrThrow({
    where: { id: paired.data.deviceId },
    select: { apiToken: { select: { id: true, permissions: true } } },
  });
  return {
    deviceId: paired.data.deviceId,
    auth: {
      kind: "bearer" as const,
      userId: a.user.id,
      token: paired.data.token,
      tokenId: device.apiToken!.id,
      permissions: device.apiToken!.permissions,
    },
  };
}

type Phone = Awaited<ReturnType<typeof pairPhone>>;

let seq = 0;
async function send(phone: Phone, ...aggregates: unknown[]) {
  const res = await callRoute<{
    results: Array<{ index: number; status: string; reason?: string }>;
  }>(postBatch, {
    method: "POST",
    route: "/api/health-connect/batch",
    auth: phone.auth,
    headers: { "Idempotency-Key": `two-phones-${++seq}-${Date.now()}` },
    body: { phase: "live", aggregates },
  });
  expect(res.status).toBe(200);
  return res.data.results.map((r) => r.reason ?? r.status);
}

let clock = 0;
/** Later than every computation before it. */
const next = () => new Date(Date.now() - 3_600_000 + ++clock * 1000);

const steps = (value: number, computedAt = next(), day = YESTERDAY()) => ({
  metric: "STEPS_COUNT_TOTAL",
  day,
  value,
  computedAt: computedAt.toISOString(),
});

async function shown(a: Account, type: "ACTIVITY_STEPS" | "PULSE") {
  const rows = await prisma.measurement.findMany({
    where: { userId: a.user.id, type, deletedAt: null },
    orderBy: { measuredAt: "asc" },
    select: { value: true },
  });
  return rows.map((r) => r.value);
}

describe("a day's total with two phones", () => {
  it("is the largest, whoever sent last, and follows each phone's own corrections", async () => {
    const a = await account();
    const main = await pairPhone(a, "Main");
    const spare = await pairPhone(a, "Spare");

    expect(await send(main, steps(8000))).toEqual(["inserted"]);
    expect(await send(spare, steps(300))).toEqual(["unchanged"]);
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([8000]);
    expect(await send(main, steps(8100))).toEqual(["updated"]);
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([8100]);

    // The spare takes the lead, then takes it back: the other's total stands.
    expect(await send(spare, steps(9000))).toEqual(["updated"]);
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([9000]);
    expect(await send(spare, steps(200))).toEqual(["updated"]);
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([8100]);
  });

  it("weighs a late computation of one phone against the other, not against its clock", async () => {
    const a = await account();
    const main = await pairPhone(a, "Main");
    const spare = await pairPhone(a, "Spare");
    const early = next();
    await send(spare, steps(300));
    // Computed before the spare's, sent after it.
    expect(await send(main, steps(8000, early))).toEqual(["updated"]);
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([8000]);
    // The phone's own older computation is still turned away.
    expect(
      await send(main, steps(7000, new Date(early.getTime() - 60_000))),
    ).toEqual(["stale"]);
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([8000]);
  });

  it("keeps a removed phone's day against the one that stays", async () => {
    const a = await account();
    const main = await pairPhone(a, "Main");
    const spare = await pairPhone(a, "Spare");
    await send(main, steps(8000));
    const gone = await callRoute(deleteDevice, {
      method: "DELETE",
      route: "/api/auth/me/devices/{id}",
      params: { id: main.deviceId },
      auth: a.session,
    });
    expect(gone.status).toBe(200);
    await send(spare, steps(300));
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([8000]);
  });

  it("leaves what was stored before a phone was paired, unless it counted more", async () => {
    const a = await account();
    const main = await pairPhone(a, "Main");
    const older = shiftDateKey(YESTERDAY(), -1);
    await send(main, steps(8000), steps(5000, next(), older));
    // As a release before the phones were told apart left it.
    await prisma.healthConnectPhoneFigure.deleteMany();
    const spare = await pairPhone(a, "Spare");
    expect(await send(spare, steps(300), steps(6000, next(), older))).toEqual([
      "unchanged",
      "updated",
    ]);
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([6000, 8000]);
    // The first phone still corrects its own day, up or down.
    await send(main, steps(7000));
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([6000, 7000]);
  });

  it("takes back one phone's water with its 0, not the other's", async () => {
    const a = await account();
    await prisma.user.update({
      where: { id: a.user.id },
      data: { modulePreferencesJson: { nutrients: true } },
    });
    const main = await pairPhone(a, "Main");
    const spare = await pairPhone(a, "Spare");
    const water = (value: number) => ({
      metric: "HYDRATION_VOLUME_TOTAL",
      day: YESTERDAY(),
      value,
      computedAt: next().toISOString(),
    });
    const stored = async () =>
      (
        await prisma.nutrientIntakeDay.findMany({
          where: { userId: a.user.id, nutrient: "water" },
          select: { amount: true },
        })
      ).map((r) => r.amount);
    await send(main, water(1.5));
    await send(spare, water(2));
    expect(await stored()).toEqual([2000]);
    await send(spare, water(0));
    expect(await stored()).toEqual([1500]);
    await send(main, water(0));
    expect(await stored()).toEqual([]);
  });
});

describe("an hourly mean with two phones", () => {
  it("stays with the first phone, which may still correct it", async () => {
    const a = await account();
    const main = await pairPhone(a, "Main");
    const spare = await pairPhone(a, "Spare");
    const hour = (avg: number) => ({
      metric: "HEART_RATE_BPM",
      hour: "2026-03-01T07",
      zoneOffsetSeconds: 3600,
      avg,
      min: avg - 5,
      max: avg + 5,
    });
    expect(await send(main, hour(64))).toEqual(["inserted"]);
    expect(await send(spare, hour(90))).toEqual(["same_instant_exists"]);
    expect(await shown(a, "PULSE")).toEqual([64]);
    expect(await send(main, hour(65))).toEqual(["updated"]);
    expect(await shown(a, "PULSE")).toEqual([65]);
  });
});

describe("screen time with two phones", () => {
  const day = (
    totalMinutes: number,
    app: string | null,
    over: Record<string, unknown> = {},
  ) => ({
    metric: "SCREEN_TIME_DAY",
    day: YESTERDAY(),
    partial: false,
    computedAt: next().toISOString(),
    totalMinutes,
    eveningMinutes: Math.round(totalMinutes / 4),
    unlocks: totalMinutes,
    categories: { social: totalMinutes },
    appLevel: app !== null,
    ...(app !== null && {
      apps: [
        { package: app, label: app, category: "social", minutes: totalMinutes },
      ],
    }),
    ...over,
  });
  const read = async (a: Account) =>
    (
      await readScreenTimeDays(prisma, {
        userId: a.user.id,
        timezone: TZ,
        days: 7,
        includeApps: true,
      })
    ).days.map((d) => ({
      total: d.totalMinutes,
      evening: d.eveningMinutes,
      social: d.categories.social,
      app: d.apps?.[0]?.package ?? null,
    }));

  it("is the day of the phone with the most of it, all figures together", async () => {
    const a = await account();
    const main = await pairPhone(a, "Main");
    const spare = await pairPhone(a, "Spare");
    await send(main, day(100, "app.main"));
    expect(await send(spare, day(40, "app.spare"))).toEqual(["unchanged"]);
    const mains = { total: 100, evening: 25, social: 100, app: "app.main" };
    expect(await read(a)).toEqual([mains]);
    expect(await send(spare, day(120, "app.spare"))).toEqual(["updated"]);
    expect(await read(a)).toEqual([
      { total: 120, evening: 30, social: 120, app: "app.spare" },
    ]);
  });

  it("clears one phone's app names with its switch, not the other's", async () => {
    const a = await account();
    const main = await pairPhone(a, "Main");
    const spare = await pairPhone(a, "Spare");
    await send(main, day(100, "app.main"));
    await send(spare, day(40, null));
    expect((await read(a))[0]!.app).toBe("app.main");
    // A backup made before must not bring any phone's names back meanwhile.
    const level = () =>
      prisma.user.findUniqueOrThrow({
        where: { id: a.user.id },
        select: { screenTimeAppLevel: true },
      });
    expect(await level()).toEqual({ screenTimeAppLevel: false });
    await send(main, day(101, null));
    expect((await read(a))[0]!.app).toBeNull();
  });

  it("clears the names an earlier install of the same phone sent", async () => {
    const a = await account();
    const first = await pairPhone(a, "Main");
    await send(first, day(100, "app.main"));
    // Installed again: a new device of the same model.
    const again = await pairPhone(a, "Main", "reinstalled");
    await send(again, day(100, null));
    const rows = await read(a);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.total).toBe(100);
    expect(rows[0]!.app).toBeNull();
  });

  it("removes only the removed phone's app names", async () => {
    const a = await account();
    const main = await pairPhone(a, "Main");
    const spare = await pairPhone(a, "Spare");
    await send(main, day(100, "app.main"));
    await send(spare, day(40, "app.spare"));
    await callRoute(deleteDevice, {
      method: "DELETE",
      route: "/api/auth/me/devices/{id}",
      params: { id: spare.deviceId },
      auth: a.session,
    });
    expect((await read(a))[0]!.app).toBe("app.main");
  });
});

describe("asking a phone to read again", () => {
  type Rereads = Record<string, { key: string; from: string | null }>;
  async function rereads(phone: Phone): Promise<Rereads> {
    const state = await callRoute<{ rereads: Rereads }>(readState, {
      method: "GET",
      route: "/api/health-connect/state",
      auth: phone.auth,
    });
    expect(state.status).toBe(200);
    return state.data.rereads;
  }

  it("follows a removed exclusion, for its own kinds", async () => {
    const a = await account();
    const phone = await pairPhone(a, "Main");
    expect(await rereads(phone)).toEqual({});
    const weight = await addSyncExclusion(a.user.id, {
      source: "HEALTH_CONNECT",
      type: "WEIGHT",
    });
    const walked = await addSyncExclusion(a.user.id, {
      source: "HEALTH_CONNECT",
      type: "ACTIVITY_STEPS",
      fromAt: new Date("2026-10-01T00:00:00.000Z"),
      toAt: new Date("2026-10-05T00:00:00.000Z"),
    });
    if (weight.kind === "limit" || walked.kind === "limit") throw new Error();
    expect(await rereads(phone)).toEqual({});

    await removeSyncExclusion(a.user.id, weight.id);
    const asked = await rereads(phone);
    expect(Object.keys(asked)).toEqual(["WeightRecord"]);
    // What the rule kept out arrived after it was made.
    expect(new Date(asked.WeightRecord!.from!).getTime()).toBeGreaterThan(
      Date.now() - 25 * 3_600_000,
    );
    await removeSyncExclusion(a.user.id, walked.id);
    expect((await rereads(phone)).STEPS_COUNT_TOTAL?.from).toBe(
      "2026-10-01T00:00:00.000Z",
    );
  });

  it("asks for the whole history when the phone was paired under the rule", async () => {
    const a = await account();
    const rule = await addSyncExclusion(a.user.id, {
      source: "HEALTH_CONNECT",
      type: "WEIGHT",
    });
    if (rule.kind === "limit") throw new Error();
    const phone = await pairPhone(a, "Main");
    await removeSyncExclusion(a.user.id, rule.id);
    expect((await rereads(phone)).WeightRecord?.from).toBeNull();
  });

  it("asks for everything since the backup after a restore, with a new key each time", async () => {
    const a = await account();
    // Nobody to ask without a phone.
    await askAfterRestore(prisma, a.user.id, new Date());
    expect(await prisma.healthConnectReread.count()).toBe(0);
    const phone = await pairPhone(a, "Main");
    const backup = new Date("2026-12-01T10:00:00.000Z");
    await askAfterRestore(prisma, a.user.id, backup);
    const first = await rereads(phone);
    expect(first.SleepSessionRecord?.from).toBe("2026-11-30T10:00:00.000Z");
    expect(first.STEPS_COUNT_TOTAL).toBeDefined();
    // Meals wait for their module, as `wantedTypes` does.
    expect(first.NutritionRecord).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await askAfterRestore(prisma, a.user.id, new Date());
    const second = await rereads(phone);
    expect(second.SleepSessionRecord?.key).not.toBe(
      first.SleepSessionRecord?.key,
    );
    // Widened, never narrowed: the phone may not have acted on the first.
    expect(second.SleepSessionRecord?.from).toBe("2026-11-30T10:00:00.000Z");
    // A phone paired afterwards reads everything anyway.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await rereads(await pairPhone(a, "Later"))).toEqual({});
  });
});
