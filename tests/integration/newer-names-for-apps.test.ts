/**
 * An app released before 1.51 has no words for the readiness parts, nutrient
 * codes and screen-time types 1.51 added, and prints them raw. Over Bearer
 * their rows come only when the request names the feature key in
 * `X-HealthLog-Hero-Item-Kinds`; the web gets everything.
 *
 * Every answer is read by the same record, so the three readers differ only
 * in what they said they know.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { GET as readCorrelations } from "@/app/api/insights/correlations/route";
import { GET as readBatch } from "@/app/api/insights/derived/batch/route";
import { GET as readDerived } from "@/app/api/insights/derived/route";
import { POST as deleteMatching } from "@/app/api/measurements/delete-matching/route";
import { GET as readMeasurements } from "@/app/api/measurements/route";
import { GET as readNutrients } from "@/app/api/nutrients/route";
import { GET as readTimeline } from "@/app/api/timeline/route";
import { NEWER_NAME_FEATURES } from "@/lib/http/newer-names";
import { settleBackgroundTasks } from "@/lib/logging/background-tasks";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeGrant, makeSession, makeToken, makeUser } from "../kit/factories";
import { FIXED_ANCHOR_DAY } from "../kit/parity";
import { parityId, seedParityRecord } from "./routes/parity/record-fixture";
import { getPrismaClient, truncateAllTables } from "./setup";

const NOW = new Date(FIXED_ANCHOR_DAY.getTime() + 12 * 60 * 60 * 1000);
const TODAY = FIXED_ANCHOR_DAY.toISOString().slice(0, 10);
const SCREEN_TYPES = ["SCREEN_TIME", "SCREEN_TIME_EVENING", "PHONE_UNLOCKS"];

const prisma = getPrismaClient();
const USER_ID = parityId("newernames", 1);

/** Who asks: the web, an app that says nothing, an app that names the keys. */
type Reader = "web" | "olderApp" | "currentApp";
let auth: Record<Reader, RouteAuth>;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await truncateAllTables(prisma);
  const user = await makeUser({
    id: USER_ID,
    timezone: "UTC",
    locale: "en",
    heightCm: 178,
    dateOfBirth: new Date("1975-04-02T00:00:00.000Z"),
    gender: "male",
    modulePreferencesJson: { nutrients: true },
  });
  await seedParityRecord({
    userId: USER_ID,
    now: NOW,
    tz: "UTC",
    tag: "newernames",
  });
  await prisma.nutrientIntakeDay.createMany({
    data: [
      ["magnesium", "mg", 320],
      ["chloride", "mg", 2300],
      ["folic_acid", "ug", 200],
      ["trans_fat", "g", 0.4],
      ["unsaturated_fat", "g", 41],
      ["energy_from_fat", "kcal", 610],
      ["choline", "mg", 250],
      ["silicon", "mg", 10],
    ].map(([nutrient, unit, amount]) => ({
      userId: USER_ID,
      nutrient: nutrient as string,
      unit: unit as string,
      amount: amount as number,
      day: TODAY,
      source: "HEALTH_CONNECT" as const,
    })),
  });
  await prisma.measurement.createMany({
    data: SCREEN_TYPES.map((type, i) => ({
      userId: USER_ID,
      type: type as "SCREEN_TIME",
      value: 40 + i,
      unit: type === "PHONE_UNLOCKS" ? "count" : "minutes",
      source: "HEALTH_CONNECT" as const,
      measuredAt: NOW,
      externalId: `stats:${type}:${TODAY}`,
    })),
  });
  // The nightly job's recovery row: the answer blends its parts anew.
  await prisma.measurement.create({
    data: {
      userId: USER_ID,
      type: "RECOVERY_SCORE",
      source: "COMPUTED",
      value: 71,
      unit: "score",
      measuredAt: new Date(NOW.getTime() - 24 * 60 * 60 * 1000),
    },
  });
  const token = await makeToken(user);
  auth = {
    web: await makeSession(user),
    olderApp: token,
    currentApp: token,
  };
});

afterAll(() => {
  vi.useRealTimers();
});

/** What a reader says it knows. */
function headersOf(reader: Reader): Record<string, string> {
  if (reader === "web") return {};
  return {
    "X-HealthLog-Hero-Item-Kinds":
      reader === "currentApp"
        ? `feature_offer,${NEWER_NAME_FEATURES.join(",")}`
        : // What 1.7.3 sends where it sends the header at all.
          "feature_offer,sleep_rating",
  };
}

async function read<T>(
  handler: Parameters<typeof callRoute>[0],
  route: string,
  query: Record<string, string>,
  reader: Reader,
): Promise<T> {
  const res = await callRoute<T>(handler, {
    method: "GET",
    route,
    query,
    auth: auth[reader],
    headers: headersOf(reader),
  });
  await settleBackgroundTasks();
  expect(res.status).toBe(200);
  return res.data;
}

interface Part {
  key: string;
  label?: string | null;
  value: number | null;
  weight: number | null;
}
interface Answer {
  value: { score: number; components: Part[] };
  coverage: { requiredInputs: number; presentInputs: number };
  detail: {
    coverage: { present: number; required: number };
    components: Part[];
    method: { inputs: Part[]; minimum: { count: number; of: number } };
  };
}

const NEWER = ["load", "sleepDebt", "temperature", "spo2"];
const keys = (parts: Part[]) => parts.map((p) => p.key);

const single = (metric: string, reader: Reader) =>
  read<Answer>(readDerived, "/api/insights/derived", { metric }, reader);

describe("readiness", () => {
  it("shows an older app the parts it can name, with score, counts and weights unchanged", async () => {
    // The older app reads first and last: what is cached is never its copy.
    const older = await single("READINESS", "olderApp");
    const web = await single("READINESS", "web");
    const current = await single("READINESS", "currentApp");
    const again = await single("READINESS", "olderApp");
    expect(again).toEqual(older);
    expect(current.value).toEqual(web.value);
    expect(current.detail).toEqual(web.detail);

    expect(keys(web.value.components)).toEqual(expect.arrayContaining(NEWER));
    expect(keys(web.detail.components)).toContain("sleepDebt");
    for (const list of [
      older.value.components,
      older.detail.components,
      older.detail.method.inputs,
    ]) {
      expect(list.length).toBeGreaterThan(0);
      expect(keys(list).filter((k) => NEWER.includes(k))).toEqual([]);
    }

    expect(older.value.score).toBe(web.value.score);
    expect(older.coverage.presentInputs).toBe(web.coverage.presentInputs);
    expect(older.coverage.requiredInputs).toBe(7);
    expect(older.detail.coverage).toEqual(web.detail.coverage);
    expect(older.detail.method.minimum).toEqual({ count: 2, of: 7 });
    for (const part of older.detail.components) {
      expect(part).toEqual(
        web.detail.components.find((p) => p.key === part.key),
      );
    }
  });

  it("follows the same rule in the batch, for the recovery score's parts too", async () => {
    const metrics = "READINESS,RECOVERY_SCORE";
    const batch = async (reader: Reader) =>
      (
        await read<{ metrics: Record<string, Answer> }>(
          readBatch,
          "/api/insights/derived/batch",
          { metrics },
          reader,
        )
      ).metrics;
    const older = await batch("olderApp");
    const current = await batch("currentApp");
    for (const metric of metrics.split(",")) {
      expect(keys(current[metric]!.value.components)).toEqual(
        expect.arrayContaining(NEWER),
      );
      expect(
        keys(older[metric]!.value.components).filter((k) => NEWER.includes(k)),
      ).toEqual([]);
    }
  });

  it("names every part in the reader's language", async () => {
    const { detail } = await single("READINESS", "currentApp");
    const labels = Object.fromEntries(
      detail.method.inputs.map((i) => [i.key, i.label]),
    );
    expect(labels.sleepDebt).toBe("Sleep debt");
    expect(Object.values(labels).every(Boolean)).toBe(true);
  });
});

it("keeps the strain input `effort` from an older app", async () => {
  const inputs = async (reader: Reader) =>
    keys((await single("STRAIN_SCORE", reader)).detail.method.inputs);
  expect(await inputs("olderApp")).toEqual(["workouts", "resting_hr"]);
  expect(await inputs("currentApp")).toContain("effort");
  expect(await inputs("web")).toContain("effort");
});

it("sends the newer nutrient rows to the web and to an app that names them", async () => {
  const rows = async (reader: Reader) =>
    (
      await read<{ nutrients: { nutrient: string; label: string }[] }>(
        readNutrients,
        "/api/nutrients",
        {},
        reader,
      )
    ).nutrients;
  const all = await rows("web");
  expect(all.map((r) => r.nutrient)).toEqual(
    expect.arrayContaining(["magnesium", "trans_fat", "choline", "silicon"]),
  );
  expect(all.find((r) => r.nutrient === "trans_fat")?.label).toBe("Trans fat");
  expect(await rows("currentApp")).toEqual(all);
  const older = await rows("olderApp");
  expect(older).toEqual(
    all.filter((r) =>
      [
        "chloride",
        "folic_acid",
        "trans_fat",
        "unsaturated_fat",
        "energy_from_fat",
        "choline",
        "silicon",
      ].every((code) => code !== r.nutrient),
    ),
  );
  expect(older.map((r) => r.nutrient)).toContain("magnesium");
});

it("leaves screen time out of an older app's list and total, unless asked for by type", async () => {
  type Page = { measurements: { type: string }[]; meta: { total: number } };
  const list = (reader: Reader, query: Record<string, string> = {}) =>
    read<Page>(
      readMeasurements,
      "/api/measurements",
      { limit: "20", ...query },
      reader,
    );
  const isScreen = (r: { type: string }) => SCREEN_TYPES.includes(r.type);
  const web = await list("web");
  const older = await list("olderApp");
  expect(web.measurements.filter(isScreen)).toHaveLength(3);
  expect((await list("currentApp")).meta.total).toBe(web.meta.total);
  expect(older.measurements.filter(isScreen)).toHaveLength(0);
  expect(older.measurements).toHaveLength(20);
  expect(older.meta.total).toBe(web.meta.total - 3);
  const asked = await list("olderApp", { type: "SCREEN_TIME" });
  expect(asked.measurements).toHaveLength(1);
});

it("folds no screen time into an older app's aggregate over every type", async () => {
  const types = async (reader: Reader, query: Record<string, string> = {}) => {
    const { measurements } = await read<{ measurements: { type: string }[] }>(
      readMeasurements,
      "/api/measurements",
      {
        aggregate: "daily",
        from: new Date(NOW.getTime() - 60 * 60 * 1000).toISOString(),
        to: NOW.toISOString(),
        ...query,
      },
      reader,
    );
    return measurements.map((r) => r.type);
  };
  const web = await types("web");
  expect(web).toEqual(expect.arrayContaining(SCREEN_TYPES));
  expect((await types("currentApp")).sort()).toEqual([...web].sort());
  expect((await types("olderApp")).sort()).toEqual(
    web.filter((t) => !SCREEN_TYPES.includes(t)).sort(),
  );
  expect(await types("olderApp", { type: "PHONE_UNLOCKS" })).toEqual([
    "PHONE_UNLOCKS",
  ]);
});

it("leaves out for a guest on an older app what the grant hides and what the app cannot name", async () => {
  await prisma.measurement.create({
    data: {
      userId: USER_ID,
      type: "PHQ9_SCORE",
      value: 7,
      unit: "score",
      source: "MANUAL",
      measuredAt: NOW,
    },
  });
  const guest = await makeUser({ timezone: "UTC", locale: "en" });
  await makeGrant(
    { id: USER_ID },
    { id: guest.id },
    { access: "READ", scopeJson: ["measurements"] },
  );
  const guestAuth = await makeToken(guest);
  const window = {
    from: new Date(NOW.getTime() - 26 * 60 * 60 * 1000).toISOString(),
    to: NOW.toISOString(),
    limit: "1000",
  };
  const list = async (
    query: Record<string, string>,
    who: { auth: RouteAuth; app: Reader; guest?: boolean },
  ) => {
    const res = await callRoute<{
      measurements: { type: string }[];
      meta: { total: number };
    }>(readMeasurements, {
      method: "GET",
      route: "/api/measurements",
      query: { ...window, ...query },
      auth: who.auth,
      headers: {
        ...headersOf(who.app),
        ...(who.guest && { "X-HealthLog-Account": USER_ID }),
      },
    });
    expect(res.status).toBe(200);
    return {
      types: new Set(res.data.measurements.map((r) => r.type)),
      total: res.data.meta.total,
    };
  };
  const owner = { auth: auth.web, app: "web" } as const;
  const olderGuest = { auth: guestAuth, app: "olderApp", guest: true } as const;
  const currentGuest = { ...olderGuest, app: "currentApp" } as const;

  for (const mode of [{}, { aggregate: "daily" }] as Record<string, string>[]) {
    const all = await list(mode, owner);
    // The nightly readiness is a RECOVERY_SCORE of the server's own.
    const fenced = ["PHQ9_SCORE", "RECOVERY_SCORE"];
    expect([...all.types]).toEqual(
      expect.arrayContaining([...fenced, ...SCREEN_TYPES]),
    );
    const without = (gone: string[]) =>
      [...all.types].filter((t) => !gone.includes(t)).sort();
    const older = await list(mode, olderGuest);
    const current = await list(mode, currentGuest);
    expect([...older.types].sort()).toEqual(
      without([...fenced, ...SCREEN_TYPES]),
    );
    expect([...current.types].sort()).toEqual(without(fenced));
    expect(older.total).toBe(all.total - 5);
    expect(current.total).toBe(all.total - 2);
  }

  // By type: the grant's fence holds, the app's own question is answered.
  expect((await list({ type: "PHQ9_SCORE" }, olderGuest)).total).toBe(0);
  expect((await list({ type: "SCREEN_TIME" }, olderGuest)).total).toBe(1);
});

describe("screen time beside the list", () => {
  type Pair = { behaviour: string; behaviourLabel?: string };
  let owner: Record<"session" | "token", RouteAuth>;
  let ownerId: string;

  beforeAll(async () => {
    const user = await makeUser({
      timezone: "UTC",
      locale: "de",
      modulePreferencesJson: { timeline: true },
    });
    ownerId = user.id;
    owner = { session: await makeSession(user), token: await makeToken(user) };
    // Ninety days on which more evening screen time goes with a lighter
    // weight the next day: a pair no threshold drops.
    const noise = (i: number) => {
      const x = Math.sin(i * 12.9898) * 43758.5453;
      return x - Math.floor(x);
    };
    const at = (i: number) =>
      new Date(NOW.getTime() - (90 - i) * 24 * 60 * 60 * 1000);
    await prisma.measurement.createMany({
      data: Array.from({ length: 90 }, (_, i) => [
        {
          userId: ownerId,
          type: "SCREEN_TIME_EVENING" as const,
          value: 30 + 60 * noise(i),
          unit: "minutes",
          source: "HEALTH_CONNECT" as const,
          measuredAt: at(i),
        },
        {
          userId: ownerId,
          type: "WEIGHT" as const,
          value: 80 - 5 * noise(i),
          unit: "kg",
          source: "MANUAL" as const,
          measuredAt: at(i + 1),
        },
      ]).flat(),
    });
  });

  const ask = <T>(
    handler: Parameters<typeof callRoute>[0],
    route: string,
    reader: Reader,
    opts: { query?: Record<string, string>; guest?: RouteAuth } = {},
  ) =>
    callRoute<T>(handler, {
      method: "GET",
      route,
      query: opts.query ?? {},
      auth: opts.guest ?? (reader === "web" ? owner.session : owner.token),
      headers: {
        ...headersOf(reader),
        ...(opts.guest && { "X-HealthLog-Account": ownerId }),
      },
    });

  it("leaves its pairs out of an older app's correlations", async () => {
    const pairs = async (reader: Reader) => {
      const res = await ask<{
        discovered: Pair[];
        emerging: { emerging: Pair[] };
        pairsTested: number;
      }>(readCorrelations, "/api/insights/correlations", reader);
      await settleBackgroundTasks();
      expect(res.status).toBe(200);
      return res.data;
    };
    // The older app first and last: the cached body is never its copy.
    const older = await pairs("olderApp");
    const web = await pairs("web");
    const found = web.discovered.find(
      (p) => p.behaviour === "SCREEN_TIME_EVENING",
    );
    expect(found).toBeDefined();
    const current = await pairs("currentApp");
    expect(current.discovered.map((p) => p.behaviour)).toContain(
      "SCREEN_TIME_EVENING",
    );
    for (const answer of [older, await pairs("olderApp")]) {
      expect(
        [...answer.discovered, ...answer.emerging.emerging].filter((p) =>
          SCREEN_TYPES.includes(p.behaviour),
        ),
      ).toEqual([]);
      expect(answer.pairsTested).toBe(web.pairsTested);
    }
  });

  it("is not offered on an older app's timeline, a guest's included, and drawn when named", async () => {
    type Timeline = {
      availableSeries: string[];
      series: { key: string }[];
    };
    const guest = await makeUser({ timezone: "UTC", locale: "en" });
    await makeGrant({ id: ownerId }, { id: guest.id }, { access: "READ" });
    const guestAuth = await makeToken(guest);
    for (const who of [{}, { guest: guestAuth }]) {
      const offered = async (reader: Reader) => {
        const res = await ask<Timeline>(
          readTimeline,
          "/api/timeline",
          reader,
          who,
        );
        expect(res.status).toBe(200);
        return res.data.availableSeries;
      };
      expect(await offered("olderApp")).toEqual(["WEIGHT"]);
      expect((await offered("currentApp")).sort()).toEqual([
        "SCREEN_TIME_EVENING",
        "WEIGHT",
      ]);
    }
    expect(
      (await ask<Timeline>(readTimeline, "/api/timeline", "web")).data
        .availableSeries,
    ).toContain("SCREEN_TIME_EVENING");
    const named = await ask<Timeline>(
      readTimeline,
      "/api/timeline",
      "olderApp",
      { query: { values: "SCREEN_TIME_EVENING" } },
    );
    expect(named.data.series).toHaveLength(1);

    // What a grant hides never gets here: the page takes the whole record.
    const scoped = await makeUser({ timezone: "UTC", locale: "en" });
    await makeGrant(
      { id: ownerId },
      { id: scoped.id },
      { access: "READ", scopeJson: ["measurements"] },
    );
    const refused = await ask(readTimeline, "/api/timeline", "olderApp", {
      guest: await makeToken(scoped),
    });
    expect(refused.status).toBe(403);
  });
});

it("deletes for an older app only what its list showed", async () => {
  const day = {
    sourceEq: "HEALTH_CONNECT",
    from: new Date(NOW.getTime() - 24 * 60 * 60 * 1000).toISOString(),
    to: NOW.toISOString(),
  };
  // One reading of the same source and day that every app can name.
  await prisma.measurement.create({
    data: {
      userId: USER_ID,
      type: "WEIGHT",
      value: 80,
      unit: "kg",
      source: "HEALTH_CONNECT",
      externalId: "hc-weight",
      measuredAt: NOW,
    },
  });
  const send = async <T>(reader: Reader, body: Record<string, unknown>) => {
    const res = await callRoute<T>(deleteMatching, {
      method: "POST",
      route: "/api/measurements/delete-matching",
      body: { ...day, ...body },
      auth: auth[reader],
      headers: headersOf(reader),
    });
    expect(res.status).toBe(200);
    return res.data;
  };
  const counts: Partial<Record<Reader, number>> = {};
  for (const reader of ["web", "currentApp", "olderApp"] as const) {
    const list = await read<{ meta: { total: number } }>(
      readMeasurements,
      "/api/measurements",
      day,
      reader,
    );
    const preview = await send<{ count: number }>(reader, { preview: true });
    expect(preview.count, reader).toBe(list.meta.total);
    counts[reader] = preview.count;
  }
  expect(counts).toEqual({ web: 4, currentApp: 4, olderApp: 1 });

  await send("olderApp", { expectedCount: 1 });
  const left = await prisma.measurement.findMany({
    where: { userId: USER_ID, source: "HEALTH_CONNECT", deletedAt: null },
    select: { type: true },
  });
  expect(left.map((r) => r.type).sort()).toEqual([...SCREEN_TYPES].sort());
});
