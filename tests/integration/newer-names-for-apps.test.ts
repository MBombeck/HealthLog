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

import { GET as readBatch } from "@/app/api/insights/derived/batch/route";
import { GET as readDerived } from "@/app/api/insights/derived/route";
import { GET as readMeasurements } from "@/app/api/measurements/route";
import { GET as readNutrients } from "@/app/api/nutrients/route";
import { NEWER_NAME_FEATURES } from "@/lib/http/newer-names";
import { settleBackgroundTasks } from "@/lib/logging/background-tasks";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeSession, makeToken, makeUser } from "../kit/factories";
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
    headers:
      reader === "currentApp"
        ? {
            "X-HealthLog-Hero-Item-Kinds": `feature_offer,${NEWER_NAME_FEATURES.join(",")}`,
          }
        : reader === "olderApp"
          ? // What 1.7.3 sends where it sends the header at all.
            { "X-HealthLog-Hero-Item-Kinds": "feature_offer,sleep_rating" }
          : {},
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
    expect.arrayContaining(["magnesium", "trans_fat", "energy_from_fat"]),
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
