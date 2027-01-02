/**
 * The measurement CSV an account downloads, imported back: into the same
 * account it writes nothing, into an empty one it writes every reading. A
 * reading that differs in anything from the stored one is a reading of its
 * own and is never left out.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { User } from "@/generated/prisma/client";
import { GET as exportCsv } from "@/app/api/export/measurements/route";
import { POST as importCsv } from "@/app/api/import/csv/route";

import { callRoute } from "../kit/call-route";
import { makeMeasurement, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: vi.fn(() => null),
}));

const prisma = getPrismaClient();
const AT = "2026-03-01T07:15:30.000Z";

beforeEach(async () => {
  await truncateAllTables(prisma);
});

async function download(user: User): Promise<string> {
  const res = await callRoute(exportCsv, {
    method: "GET",
    route: "/api/export/measurements",
    auth: await makeSession(user),
  });
  expect(res.status).toBe(200);
  return res.body as string;
}

async function upload(user: User, csv: string) {
  const res = await callRoute(importCsv, {
    method: "POST",
    route: "/api/import/csv",
    auth: await makeSession(user),
    headers: { "content-type": "text/csv" },
    text: csv,
  });
  expect(res.status).toBe(200);
  return res.data as { inserted: number; updated: number; skipped: number };
}

const stored = (user: User) =>
  prisma.measurement.findMany({
    where: { userId: user.id },
    orderBy: [{ measuredAt: "asc" }, { type: "asc" }, { source: "asc" }],
  });

/** Typed in, synced, and two readings within one second. */
async function seed(user: User): Promise<number> {
  const readings = [
    { type: "WEIGHT", value: 80.35, unit: "kg", source: "MANUAL", at: AT },
    {
      type: "WEIGHT",
      value: 80.1,
      unit: "kg",
      source: "WITHINGS",
      at: "2026-03-02T07:15:30.250Z",
    },
    {
      type: "PULSE",
      value: 61,
      unit: "bpm",
      source: "APPLE_HEALTH",
      at: "2026-03-02T08:00:00.100Z",
    },
    {
      type: "PULSE",
      value: 61,
      unit: "bpm",
      source: "APPLE_HEALTH",
      at: "2026-03-02T08:00:00.900Z",
    },
    {
      type: "BLOOD_GLUCOSE",
      value: 97,
      unit: "mg/dL",
      source: "MANUAL",
      at: AT,
    },
  ] as const;
  for (const { at, ...reading } of readings) {
    await makeMeasurement(user, { ...reading, measuredAt: new Date(at) });
  }
  return readings.length;
}

describe("an account's own measurement CSV", () => {
  it.each(["mg/dL", "mmol/L"])(
    "writes nothing back into the account it came from (%s)",
    async (glucoseUnit) => {
      const user = await makeUser({ glucoseUnit, timezone: "Europe/Berlin" });
      const count = await seed(user);
      const before = await stored(user);

      expect(await upload(user, await download(user))).toMatchObject({
        inserted: 0,
        updated: 0,
        skipped: count,
      });
      expect(await stored(user)).toEqual(before);
    },
  );

  it("writes every reading into an empty account, once", async () => {
    const from = await makeUser({ timezone: "Europe/Berlin" });
    const count = await seed(from);
    const to = await makeUser({ timezone: "Europe/Berlin" });
    const file = await download(from);
    expect(await upload(to, file)).toMatchObject({ inserted: count });
    expect(
      (await stored(to)).map((r) => [
        r.type,
        r.value,
        r.measuredAt.toISOString(),
      ]),
    ).toEqual(
      (await stored(from)).map((r) => [
        r.type,
        r.value,
        r.measuredAt.toISOString(),
      ]),
    );
    expect(await upload(to, file)).toMatchObject({
      inserted: 0,
      skipped: count,
    });
  });
});

describe("a reading that is not exactly the stored one", () => {
  const line = (over: Record<string, string> = {}) => {
    const row = {
      type: "WEIGHT",
      value: "80.35",
      unit: "kg",
      measuredAt: AT,
      source: "MANUAL",
      ...over,
    };
    return `${Object.keys(row).join(",")}\n${Object.values(row).join(",")}`;
  };

  it.each([
    ["another value", { value: "80.36" }],
    ["another second", { measuredAt: "2026-03-01T07:15:31.000Z" }],
    ["another source", { source: "WITHINGS" }],
    ["no source", { source: "" }],
  ])("is imported: %s", async (_name, over) => {
    const user = await makeUser({ timezone: "Europe/Berlin" });
    await seed(user);
    expect(await upload(user, line())).toMatchObject({ inserted: 0 });
    expect(await upload(user, line(over))).toMatchObject({ inserted: 1 });
  });

  it("is imported when the stored one was deleted", async () => {
    const user = await makeUser({ timezone: "Europe/Berlin" });
    await seed(user);
    await prisma.measurement.updateMany({
      where: { userId: user.id },
      data: { deletedAt: new Date() },
    });
    expect(await upload(user, line())).toMatchObject({ inserted: 1 });
  });
});
