/**
 * Two Android phones paired with one account, against a real Postgres
 * (`src/lib/health-connect/phone-figures.ts`): a day holds the largest total
 * either phone counted, whoever sent last; a phone's correction and its 0
 * change its own count only; an hourly mean stays with the first phone; a
 * day's screen time is one phone's as a whole; the app switch reaches that
 * phone's names and not the other's. The app installed again on the same phone
 * is no second phone: it corrects its earlier days like before.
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
import { HealthConnectSink } from "@/lib/import/health-connect/sink";
import { withJobLock } from "@/lib/jobs/job-lock";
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

async function shown(
  a: Account,
  type: "ACTIVITY_STEPS" | "PULSE" | "SCREEN_TIME",
) {
  const rows = await prisma.measurement.findMany({
    where: { userId: a.user.id, type, deletedAt: null },
    orderBy: { measuredAt: "asc" },
    select: { value: true },
  });
  return rows.map((r) => r.value);
}

async function removePhone(a: Account, phone: Phone) {
  const gone = await callRoute(deleteDevice, {
    method: "DELETE",
    route: "/api/auth/me/devices/{id}",
    params: { id: phone.deviceId },
    auth: a.session,
  });
  expect(gone.status).toBe(200);
}

const water = (value: number) => ({
  metric: "HYDRATION_VOLUME_TOTAL",
  day: YESTERDAY(),
  value,
  computedAt: next().toISOString(),
});

async function withNutrients(a: Account) {
  await prisma.user.update({
    where: { id: a.user.id },
    data: { modulePreferencesJson: { nutrients: true } },
  });
}

const waterShown = async (a: Account) =>
  (
    await prisma.nutrientIntakeDay.findMany({
      where: { userId: a.user.id, nutrient: "water" },
      select: { amount: true },
    })
  ).map((r) => r.amount);

describe("one phone, however often it is paired", () => {
  it("corrects its earlier days after the app was installed again", async () => {
    const a = await account();
    await withNutrients(a);
    const first = await pairPhone(a, "Main");
    await send(first, steps(8000), water(2));
    const again = await pairPhone(a, "Main", "reinstalled");
    expect(await send(again, steps(8000), water(2))).toEqual([
      "unchanged",
      "unchanged",
    ]);
    await send(again, steps(3000), water(0));
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([3000]);
    expect(await waterShown(a)).toEqual([]);
    await send(again, steps(0));
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([0]);
  });

  it("corrects them after it was removed and paired again", async () => {
    const a = await account();
    const first = await pairPhone(a, "Main");
    await send(first, steps(8000));
    await removePhone(a, first);
    const again = await pairPhone(a, "Main", "paired-again");
    await send(again, steps(3000));
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([3000]);
  });

  it("replaces what an export import brought before it was paired", async () => {
    const a = await account();
    await new HealthConnectSink(
      prisma,
      a.user.id,
      "file-import",
    ).writeDayTotals(
      "ACTIVITY_STEPS",
      [{ dayKey: YESTERDAY(), value: 12_000 }],
      TZ,
    );
    const phone = await pairPhone(a, "Main");
    expect(await send(phone, steps(7000))).toEqual(["updated"]);
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([7000]);
  });
});

describe("a day's total with two phones", () => {
  it("weighs the other phone against the newer install only", async () => {
    const a = await account();
    const first = await pairPhone(a, "Main");
    const spare = await pairPhone(a, "Spare");
    await send(first, steps(8000));
    const again = await pairPhone(a, "Main", "reinstalled");
    await send(again, steps(3000));
    expect(await send(spare, steps(300))).toEqual(["unchanged"]);
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([3000]);
  });

  it("tells two phones of one model apart once both send", async () => {
    const a = await account();
    const one = await pairPhone(a, "Main");
    const two = await pairPhone(a, "Main", "second-of-the-model");
    await send(one, steps(8000));
    expect(await send(two, steps(300))).toEqual(["unchanged"]);
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([8000]);
  });

  it("takes back one phone's steps with its 0, not the other's", async () => {
    const a = await account();
    const main = await pairPhone(a, "Main");
    const spare = await pairPhone(a, "Spare");
    await send(main, steps(8000));
    await send(spare, steps(300));
    await send(main, steps(0));
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([300]);
  });

  it("waits while the other phone writes its figures, and only then", async () => {
    const a = await account();
    const main = await pairPhone(a, "Main");
    await send(main, steps(8000));
    const holding = (during: () => Promise<void>) =>
      withJobLock(`health-connect-phones:${a.user.id}`, during);
    // One phone has nobody to wait for.
    await holding(async () => {
      expect(await send(main, steps(8100))).toEqual(["updated"]);
    });
    const spare = await pairPhone(a, "Spare");
    let answered = false;
    let sent: Promise<string[]> | undefined;
    await holding(async () => {
      sent = send(spare, steps(9000)).finally(() => {
        answered = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(answered).toBe(false);
      expect(await shown(a, "ACTIVITY_STEPS")).toEqual([8100]);
    });
    expect(await sent).toEqual(["updated"]);
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([9000]);
  });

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
    await removePhone(a, main);
    await send(spare, steps(300));
    expect(await shown(a, "ACTIVITY_STEPS")).toEqual([8000]);
  });

  it("takes back one phone's water with its 0, not the other's", async () => {
    const a = await account();
    await withNutrients(a);
    const main = await pairPhone(a, "Main");
    const spare = await pairPhone(a, "Spare");
    await send(main, water(1.5));
    await send(spare, water(2));
    expect(await waterShown(a)).toEqual([2000]);
    await send(spare, water(0));
    expect(await waterShown(a)).toEqual([1500]);
    await send(main, water(0));
    expect(await waterShown(a)).toEqual([]);
  });
});

describe("a total the database does not take for the day's row", () => {
  it.each([
    ["steps", "measurements", "value = 9000", () => steps(9000)],
    ["water", "nutrient_intake_days", "amount = 3000", () => water(3)],
  ] as const)(
    "is not remembered as the phone's either: %s",
    async (_name, table, refused, tooMuch) => {
      const a = await account();
      await withNutrients(a);
      const main = await pairPhone(a, "Main");
      await prisma.$executeRawUnsafe(
        `ALTER TABLE "${table}" ADD CONSTRAINT test_refused CHECK (NOT (${refused}))`,
      );
      try {
        expect(await send(main, tooMuch())).toEqual(["unwritable"]);
      } finally {
        await prisma.$executeRawUnsafe(
          `ALTER TABLE "${table}" DROP CONSTRAINT test_refused`,
        );
      }
      expect(
        await prisma.healthConnectPhoneFigure.count({
          where: { userId: a.user.id },
        }),
      ).toBe(0);
      // Another phone's smaller day is the day, not the figure never shown.
      const spare = await pairPhone(a, "Spare");
      expect(await send(spare, steps(400), water(0.4))).toEqual([
        "inserted",
        "inserted",
      ]);
      expect(await shown(a, "ACTIVITY_STEPS")).toEqual([400]);
      expect(await waterShown(a)).toEqual([400]);
    },
  );
});

describe("an hourly mean with two phones", () => {
  const hour = (avg: number) => ({
    metric: "HEART_RATE_BPM",
    hour: "2026-03-01T07",
    zoneOffsetSeconds: 3600,
    avg,
    min: avg - 5,
    max: avg + 5,
  });

  it("stays with the first phone", async () => {
    const a = await account();
    const main = await pairPhone(a, "Main");
    const spare = await pairPhone(a, "Spare");
    expect(await send(main, hour(64))).toEqual(["inserted"]);
    expect(await send(spare, hour(90))).toEqual(["same_instant_exists"]);
    expect(await shown(a, "PULSE")).toEqual([64]);
  });

  it("follows the one phone of the account, installed again or not", async () => {
    const a = await account();
    const main = await pairPhone(a, "Main");
    await send(main, hour(64));
    expect(await send(main, hour(65))).toEqual(["updated"]);
    const again = await pairPhone(a, "Main", "reinstalled");
    expect(await send(again, hour(66))).toEqual(["updated"]);
    expect(await shown(a, "PULSE")).toEqual([66]);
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

  it("leaves nothing of a day whose row the database refuses, and takes the next one", async () => {
    const a = await account();
    const main = await pairPhone(a, "Main");
    const before = shiftDateKey(YESTERDAY(), -1);
    await prisma.$executeRaw`
      ALTER TABLE "screen_time_days" ADD CONSTRAINT test_refused
      CHECK (("categories"->>'social')::int <> 100)`;
    try {
      expect(
        await send(main, day(100, null), day(30, null, { day: before })),
      ).toEqual(["unwritable", "inserted"]);
    } finally {
      await prisma.$executeRaw`
        ALTER TABLE "screen_time_days" DROP CONSTRAINT test_refused`;
    }
    const totals = async () => (await read(a)).map((d) => d.total);
    expect(await totals()).toEqual([30]);
    expect(await shown(a, "SCREEN_TIME")).toEqual([30]);
    // Another phone's smaller day is the day, not the one never stored.
    const spare = await pairPhone(a, "Spare");
    expect(await send(spare, day(40, null))).toEqual(["inserted"]);
    expect((await totals()).sort()).toEqual([30, 40]);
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

  it("takes the names and the switch of an install that replaced an earlier one", async () => {
    const a = await account();
    const first = await pairPhone(a, "Main");
    await send(first, day(100, null));
    const again = await pairPhone(a, "Main", "reinstalled");
    // Installed again with the app switch on: the same minutes, now named.
    await send(again, day(100, "app.main"));
    expect((await read(a))[0]).toMatchObject({ total: 100, app: "app.main" });
    // The abandoned install's switch no longer speaks for the account.
    expect(
      await prisma.user.findUniqueOrThrow({
        where: { id: a.user.id },
        select: { screenTimeAppLevel: true },
      }),
    ).toEqual({ screenTimeAppLevel: true });
  });

  it("removes only the removed phone's app names", async () => {
    const a = await account();
    const main = await pairPhone(a, "Main");
    const spare = await pairPhone(a, "Spare");
    await send(main, day(100, "app.main"));
    await send(spare, day(40, "app.spare"));
    await removePhone(a, spare);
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

  async function pairedDaysAgo(phone: Phone, days: number) {
    await prisma.device.update({
      where: { id: phone.deviceId },
      data: { createdAt: new Date(Date.now() - days * 86_400_000) },
    });
  }

  it("follows a removed exclusion, for its own kinds", async () => {
    const a = await account();
    const phone = await pairPhone(a, "Main");
    await pairedDaysAgo(phone, 30);
    // Read before the rule: only what came under it is missing.
    await new HealthConnectSink(prisma, a.user.id, "sync").writeRows(
      [
        {
          type: "WEIGHT",
          value: 80,
          measuredAt: new Date("2026-09-01T08:00:00.000Z"),
          externalId: "hc:weight-before",
          sleepStage: null,
          deviceType: null,
        },
      ],
      { sameReadingCheck: false, hourlyPulse: false },
    );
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

  it.each([
    ["was paired under the rule", "after", 0],
    ["was still reading its history when the rule was made", "before", 1],
    ["had never sent the type before the rule", "before", 30],
  ] as const)(
    "asks for the whole history when the phone %s",
    async (_, paired, days) => {
      const a = await account();
      const early = paired === "before" ? await pairPhone(a, "Main") : null;
      if (early) await pairedDaysAgo(early, days);
      const rule = await addSyncExclusion(a.user.id, {
        source: "HEALTH_CONNECT",
        type: "WEIGHT",
      });
      if (rule.kind === "limit") throw new Error();
      const phone = early ?? (await pairPhone(a, "Main"));
      await removeSyncExclusion(a.user.id, rule.id);
      expect((await rereads(phone)).WeightRecord?.from).toBeNull();
    },
  );

  it("asks for old meals only as far back as a deleted meal is remembered", async () => {
    const a = await account();
    await withNutrients(a);
    const phone = await pairPhone(a, "Main");
    await prisma.healthConnectReread.create({
      data: {
        userId: a.user.id,
        kind: "NutritionRecord",
        askedAt: new Date(Date.now() + 1000),
        fromAt: null,
      },
    });
    const from = (await rereads(phone)).NutritionRecord!.from!;
    expect(Math.round((Date.now() - Date.parse(from)) / 86_400_000)).toBe(75);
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
