/**
 * What an iPhone app hears about a dose the database refuses
 * (`POST /api/medications/intake/bulk`, real Postgres).
 *
 * Two paths of the app end here. The Apple Health import sends a dose again
 * for every `skipped` it does not know, so it hears `duplicate` unless it
 * names the reason in `X-HealthLog-Final-Reasons`. A dose the person
 * confirmed (the reminder, the outbox) must hear `skipped` always: the app
 * counts a `duplicate` as taken, and nothing is stored.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/medications/intake/bulk/route";
import { annotate } from "@/lib/logging/context";

import { callRoute } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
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

const allow = () =>
  prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS test_refuse_dose CASCADE`);

beforeEach(async () => {
  await allow();
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  vi.mocked(annotate).mockClear();
  await prisma.$executeRawUnsafe(`
    CREATE FUNCTION test_refuse_dose() RETURNS trigger
    LANGUAGE plpgsql AS $fn$
    BEGIN
      IF NEW.external_id = 'hk-dose-refused'
         OR NEW.idempotency_key = 'tap-refused' THEN
        RAISE EXCEPTION 'refused' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $fn$`);
  await prisma.$executeRawUnsafe(
    `CREATE TRIGGER test_refuse_dose BEFORE INSERT OR UPDATE
       ON "medication_intake_events"
       FOR EACH ROW EXECUTE FUNCTION test_refuse_dose()`,
  );
});
afterEach(async () => {
  await allow();
});

interface Answer {
  processed: number;
  inserted: number;
  duplicates: number;
  skipped: Array<{ index: number; reason: string }>;
  entries: Array<Record<string, unknown>>;
}

/** Apple Health refused, Apple Health fine, confirmed by hand and refused. */
async function post(headers: Record<string, string>, example?: string) {
  const user = await makeUser({ timezone: "UTC" });
  const medication = await makeMedication(
    user,
    { externalSource: "APPLE_HEALTH", externalId: "hk-medication" },
    [],
  );
  const dose = (hour: number, key: object) => ({
    medicationId: medication.id,
    takenAt: `2026-05-11T0${hour}:00:00.000Z`,
    ...key,
  });
  const body = {
    entries: [
      dose(6, { source: "APPLE_HEALTH", externalId: "hk-dose-refused" }),
      dose(7, { source: "APPLE_HEALTH", externalId: "hk-dose-fine" }),
      dose(8, { idempotencyKey: "tap-refused" }),
    ],
  };
  const res = await callRoute<Answer>(POST, {
    method: "POST",
    route: "/api/medications/intake/bulk",
    auth: await makeSession(user),
    headers,
    body,
  });
  expect(res.status).toBe(200);
  if (example) {
    contractExample(example, "request", { headers, body });
    contractExample(example, "response", { data: res.data, error: null });
  }
  expect(res.data.entries.map((entry) => entry.index)).toEqual([0, 1, 2]);
  expect(await prisma.medicationIntakeEvent.count()).toBe(1);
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
        where: { action: "medications.intake.bulk.ingest" },
      })
    ).details!,
  ) as Record<string, unknown>;

const skippedEntry = (index: number) => ({
  index,
  status: "skipped",
  reason: "unwritable",
  slotInstant: null,
});

describe("a dose the database refuses", () => {
  it("is a duplicate for an older app only when Apple Health sent it", async () => {
    const data = await post(IPHONE, "intake-bulk.unwritable-older-app");
    // No id and no `syncVersion`: nothing names a dose that is not stored.
    expect(data.entries[0]).toEqual({
      index: 0,
      status: "duplicate",
      reason: "unwritable",
      slotInstant: null,
    });
    expect(data.entries[1]).toMatchObject({ status: "inserted" });
    expect(data).toMatchObject({
      processed: 3,
      inserted: 1,
      duplicates: 1,
      skipped: [{ index: 2, reason: "unwritable" }],
    });
    expect(logged()).toMatchObject({
      skipped: 2,
      unwritable: 2,
      client_build: "ios/1.7.4",
      told_duplicate: 1,
    });
    expect(await audited()).toMatchObject({
      skipped: 2,
      unwritable: 2,
      client_build: "ios/1.7.4",
      told_duplicate: 1,
    });
  });

  it.each([
    ["an older app", IPHONE],
    ["an app that names other reasons", { ...IPHONE, [REASONS]: "other" }],
    ["an app that names it", { ...IPHONE, [REASONS]: "unwritable" }],
    ["another client", { "user-agent": "HealthBridge/2.0" }],
  ])("is skipped for %s when the person confirmed it", async (_, headers) => {
    const data = await post(headers);
    expect(data.entries[2]).toEqual(skippedEntry(2));
    expect(data.skipped).toContainEqual({ index: 2, reason: "unwritable" });
  });

  it.each([
    [
      "an app that names it",
      { ...IPHONE, [REASONS]: "unwritable" },
      "intake-bulk.unwritable-named",
    ],
    ["another client", { "user-agent": "HealthBridge/2.0" }, undefined],
  ])(
    "is skipped for %s, from Apple Health too",
    async (_, headers, example) => {
      const data = await post(headers, example);
      expect(data.entries[0]).toEqual(skippedEntry(0));
      expect(data.duplicates).toBe(0);
      expect(data.skipped).toEqual([
        { index: 0, reason: "unwritable" },
        { index: 2, reason: "unwritable" },
      ]);
      const figures = { skipped: 2, unwritable: 2, told_duplicate: 0 };
      expect(logged()).toMatchObject(figures);
      expect(await audited()).toMatchObject(figures);
    },
  );
});
