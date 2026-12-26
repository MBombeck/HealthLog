/**
 * What an iPhone app hears about a reading that cannot be stored
 * (`POST /api/measurements/batch`, real Postgres).
 *
 * `MeasurementBatchAcceptance` in the released apps holds a page of up to 500
 * readings for one `skipped` whose reason it does not know. The reasons 1.51
 * added therefore reach it as `duplicate`, unless it names them in
 * `X-HealthLog-Final-Reasons` (`src/lib/http/final-reasons.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/measurements/batch/route";
import { annotate } from "@/lib/logging/context";

import { callRoute } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { contractExample } from "./contract-example";
import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/logging/context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/logging/context")>();
  return { ...actual, annotate: vi.fn(actual.annotate) };
});

const prisma = getPrismaClient();
const IPHONE = { "user-agent": "HealthLog-iOS/1.7.4 (dev.healthlog.app)" };
const REASONS = "x-healthlog-final-reasons";
/** `HKSample.uuid`, as the app sends it. The database refuses the first. */
const REFUSED = "0F1E2D3C-0000-4000-8000-000000000001";
const FINE = "0F1E2D3C-0000-4000-8000-000000000002";
const HEAVY = "0F1E2D3C-0000-4000-8000-000000000003";

const allow = () =>
  prisma.$executeRawUnsafe(
    `DROP FUNCTION IF EXISTS test_refuse_reading CASCADE`,
  );

beforeEach(async () => {
  await allow();
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  vi.mocked(annotate).mockClear();
  await prisma.$executeRawUnsafe(`
    CREATE FUNCTION test_refuse_reading() RETURNS trigger
    LANGUAGE plpgsql AS $fn$
    BEGIN
      IF NEW.external_id LIKE '%${REFUSED}%' THEN
        RAISE EXCEPTION 'refused' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $fn$`);
  await prisma.$executeRawUnsafe(
    `CREATE TRIGGER test_refuse_reading BEFORE INSERT OR UPDATE ON "measurements"
       FOR EACH ROW EXECUTE FUNCTION test_refuse_reading()`,
  );
});
afterEach(async () => {
  await allow();
});

const weight = (externalId: string, hour: number, value = 80) => ({
  hkIdentifier: "HKQuantityTypeIdentifierBodyMass",
  value,
  unit: "kg",
  startDate: `2026-05-11T0${hour}:00:00.000Z`,
  endDate: `2026-05-11T0${hour}:00:00.000Z`,
  externalId,
});
const steps = (day: string) => ({
  hkIdentifier: "HKQuantityTypeIdentifierStepCount",
  value: 5000,
  unit: "count",
  startDate: "2026-05-11T10:00:00.000Z",
  endDate: "2026-05-11T10:00:00.000Z",
  externalId: `stats:HKQuantityTypeIdentifierStepCount:${day}`,
});
/** Refused by the database, fine, no such day, out of range since ever. */
const page = [
  weight(REFUSED, 6),
  weight(FINE, 7),
  steps("2026-02-30"),
  weight(HEAVY, 8, 9000),
];

interface Answer {
  processed: number;
  inserted: number;
  duplicates: number;
  skipped: Array<{ index: number; reason: string }>;
  entries: Array<{ index: number; status: string; reason?: string }>;
}

async function post(headers: Record<string, string>, example?: string) {
  const user = await makeUser({ timezone: "UTC" });
  const res = await callRoute<Answer>(POST, {
    method: "POST",
    route: "/api/measurements/batch",
    auth: await makeSession(user),
    headers,
    body: { entries: page },
  });
  expect(res.status).toBe(200);
  if (example) {
    contractExample(example, "request", { headers, body: { entries: page } });
    contractExample(example, "response", { data: res.data, error: null });
  }
  expect(res.data.entries.map((entry) => entry.index)).toEqual([0, 1, 2, 3]);
  expect(await prisma.measurement.count()).toBe(1);
  return res.data;
}

const logged = () =>
  Object.assign(
    {},
    ...vi.mocked(annotate).mock.calls.map(([fields]) => fields.meta ?? {}),
  ) as Record<string, unknown>;

const audited = async () =>
  JSON.parse(
    (
      await prisma.auditLog.findFirstOrThrow({
        where: { action: "measurement.batch.ingest" },
      })
    ).details!,
  ) as Record<string, unknown>;

const ALL_SKIPS = {
  unwritable: 1,
  malformed_day_total_id: 1,
  value_out_of_range: 1,
};

describe("a reading that cannot be stored", () => {
  it("is a duplicate with its reason for an app that does not know it", async () => {
    const data = await post(IPHONE, "measurements-batch.unwritable-older-app");
    // Exactly these fields: no id, and no `superseded_in_batch`, which the
    // app only takes beside a later row of the same id.
    expect(data.entries.slice(0, 3)).toEqual([
      { index: 0, status: "duplicate", reason: "unwritable" },
      { index: 1, status: "inserted" },
      { index: 2, status: "duplicate", reason: "malformed_day_total_id" },
    ]);
    // Known to every released app: as before.
    expect(data.entries[3]).toMatchObject({
      status: "skipped",
      reason: "value_out_of_range",
    });
    expect(data).toMatchObject({
      processed: 4,
      inserted: 1,
      duplicates: 2,
      skipped: [{ index: 3, reason: "value_out_of_range" }],
    });
    expect(logged()).toMatchObject({
      skipped: 3,
      skipped_by_reason: ALL_SKIPS,
      unwritable: 1,
      client_build: "ios/1.7.4",
      told_duplicate: 2,
    });
    expect(await audited()).toMatchObject({
      skipped: 3,
      unwritable: 1,
      client_build: "ios/1.7.4",
      told_duplicate: 2,
    });
  });

  it("is skipped by each reason an app names, and only by those", async () => {
    const data = await post({ ...IPHONE, [REASONS]: "Unwritable" });
    expect(data.entries[0]).toEqual({
      index: 0,
      status: "skipped",
      reason: "unwritable",
    });
    expect(data.entries[2]).toEqual({
      index: 2,
      status: "duplicate",
      reason: "malformed_day_total_id",
    });
    expect(data.duplicates).toBe(1);
    expect(data.skipped.map((skip) => skip.index)).toEqual([0, 3]);
  });

  it.each([
    [
      "an app that names both reasons",
      { ...IPHONE, [REASONS]: "unwritable,malformed_day_total_id" },
      "measurements-batch.unwritable-named",
    ],
    ["another client", { "user-agent": "HealthBridge/2.0" }, undefined],
    ["the web", { "user-agent": "Mozilla/5.0 Safari/605.1.15" }, undefined],
  ])("is skipped for %s", async (_, headers, example) => {
    const data = await post(headers, example);
    expect(data.duplicates).toBe(0);
    expect(data.skipped).toEqual([
      { index: 0, reason: "unwritable" },
      { index: 2, reason: "malformed_day_total_id" },
      { index: 3, reason: "value_out_of_range" },
    ]);
    expect(data.entries.map((entry) => entry.status)).toEqual([
      "skipped",
      "inserted",
      "skipped",
      "skipped",
    ]);
    const figures = { unwritable: 1, told_duplicate: 0 };
    expect(logged()).toMatchObject({
      skipped_by_reason: ALL_SKIPS,
      ...figures,
    });
    expect(await audited()).toMatchObject({ skipped: 3, ...figures });
  });
});

/** One press of a cuff paired with the phone; the app names no source. */
const cuff = (part: "sys" | "dia" | "hr", stem = REFUSED) => ({
  hkIdentifier: {
    sys: "HKQuantityTypeIdentifierBloodPressureSystolic",
    dia: "HKQuantityTypeIdentifierBloodPressureDiastolic",
    hr: "HKQuantityTypeIdentifierHeartRate",
  }[part],
  value: { sys: 121, dia: 79, hr: 64 }[part],
  unit: part === "hr" ? "count/min" : "mmHg",
  startDate: "2026-05-11T09:00:00.000Z",
  endDate: "2026-05-11T09:00:00.000Z",
  externalId: `omron-bpm:${stem}:${part}`,
});

describe("a refused reading the phone may not hold any more", () => {
  const send = async (
    auth: Awaited<ReturnType<typeof makeSession>>,
    entries: object[],
    key: string,
  ) => {
    const res = await callRoute<Answer>(POST, {
      method: "POST",
      route: "/api/measurements/batch",
      auth,
      headers: { ...IPHONE, "idempotency-key": key },
      body: { entries },
    });
    expect(res.status).toBe(200);
    return res.data;
  };
  const session = async () => makeSession(await makeUser({ timezone: "UTC" }));

  it.each([
    ["from a paired cuff", cuff("sys")],
    ["entered by hand", { ...weight(REFUSED, 6), source: "MANUAL" }],
    ["with an id of no known origin", weight(`scale:${REFUSED}`, 6)],
  ])("stays skipped: %s", async (_, entry) => {
    const data = await send(await session(), [entry, weight(FINE, 7)], "one");
    expect(data.entries).toMatchObject([
      { index: 0, status: "skipped", reason: "unwritable" },
      { index: 1, status: "inserted" },
    ]);
    expect(data.skipped).toEqual([{ index: 0, reason: "unwritable" }]);
    expect(data.duplicates).toBe(0);
  });

  it("is a duplicate only beside it, from Apple Health", async () => {
    const page = [cuff("sys"), weight(REFUSED, 6)];
    const data = await send(await session(), page, "one");
    expect(data.entries).toEqual([
      { index: 0, status: "skipped", reason: "unwritable" },
      { index: 1, status: "duplicate", reason: "unwritable" },
    ]);
  });

  it.each([
    ["from a paired cuff", cuff("sys")],
    ["entered by hand", { ...weight(REFUSED, 6), source: "MANUAL" }],
  ])("can be sent again and again: %s", async (_, refused) => {
    const auth = await session();
    // The cuff's other two values are fine, under a stem of their own.
    const page = [
      refused,
      cuff("dia", FINE),
      cuff("hr", FINE),
      weight(HEAVY, 7),
    ];
    const stored = () =>
      prisma.measurement.findMany({ orderBy: { externalId: "asc" } });

    const first = await send(auth, page, "first");
    const rows = await stored();
    expect(first.entries.map((entry) => entry.status)).toEqual([
      "skipped",
      "inserted",
      "inserted",
      "inserted",
    ]);
    expect(rows).toHaveLength(3);

    for (const key of ["second", "third"]) {
      const again = await send(auth, page, key);
      expect(again.entries.map((entry) => entry.status)).toEqual([
        "skipped",
        "duplicate",
        "duplicate",
        "duplicate",
      ]);
      expect(again.skipped).toEqual([{ index: 0, reason: "unwritable" }]);
      expect(await stored()).toEqual(rows);
    }
  });
});
