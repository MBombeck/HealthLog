/**
 * "Delete all cycle data" (`DELETE /api/cycle/all`) end to end:
 *
 *   - it works while cycle tracking is off, because switching tracking off
 *     leaves the data stored;
 *   - `GET /api/auth/me/cycle-prefs` says whether there is anything to delete,
 *     and `cycleDataDeletedAt` whether a deletion went through;
 *   - it takes the model-written text that was written from the cycle with it;
 *   - no sync brings a deleted day back (Apple Health, Health Connect, a
 *     watch), while the person can still write or import that day.
 *
 * Days are computed from the running clock in UTC, the fixture's zone.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

process.env.API_TOKEN_HMAC_KEY ??=
  "test-hmac-key-cycle-purge-integration-32-bytes-min-123456789012";
process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const USER_ID = "user-cycle-purge";

vi.mock("next/headers", async () => {
  const { cookieJar, headerJar } = await import("./mock-next-headers");
  return {
    headers: vi.fn(async () => ({
      get: (name: string) => headerJar.get(name.toLowerCase()) ?? null,
    })),
    cookies: vi.fn(async () => ({
      get: (name: string) => {
        const value = cookieJar.get(name);
        return value ? { name, value } : undefined;
      },
      set: (name: string, value: string) => cookieJar.set(name, value),
      delete: (name: string) => cookieJar.delete(name),
    })),
  };
});

// The last write of the deletion's transaction, made to fail on demand.
const failSyncReset = vi.hoisted(() => ({ next: false }));
vi.mock("@/lib/sync/reset", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sync/reset")>();
  return {
    ...actual,
    stampSyncReset: async (
      ...args: Parameters<typeof actual.stampSyncReset>
    ) => {
      if (failSyncReset.next) {
        failSyncReset.next = false;
        throw new Error("sync reset failed");
      }
      return actual.stampSyncReset(...args);
    },
  };
});

beforeEach(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  await prisma.user.create({
    data: {
      id: USER_ID,
      username: "cycle-purge",
      email: "cycle-purge@example.test",
      gender: "FEMALE",
      timezone: "UTC",
    },
  });
  const session = await prisma.session.create({
    data: {
      userId: USER_ID,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
  cookieJar.set("healthlog_session", session.id);
});

/** The UTC day `offset` days from now. */
function dayKey(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

function request(path: string, method: string, body?: unknown): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function logDay(entry: Record<string, unknown>): Promise<Response> {
  const { POST } = await import("@/app/api/cycle/day-logs/route");
  return POST(
    request("/api/cycle/day-logs", "POST", {
      loggedAt: `${String(entry.date)}T12:00:00.000Z`,
      ...entry,
    }),
  );
}

async function purge(): Promise<Response> {
  const { DELETE } = await import("@/app/api/cycle/all/route");
  return DELETE(request("/api/cycle/all", "DELETE"));
}

async function readPrefs(): Promise<{
  hasCycleData: boolean;
  cycleDataDeletedAt: string | null;
}> {
  const { GET } = await import("@/app/api/auth/me/cycle-prefs/route");
  const res = await GET();
  expect(res.status).toBe(200);
  return (await res.json()).data;
}

async function hasCycleData(): Promise<unknown> {
  return (await readPrefs()).hasCycleData;
}

/** The published mark, as a number a later one is greater than. */
async function mark(): Promise<number> {
  const { cycleDataDeletedAt } = await readPrefs();
  expect(cycleDataDeletedAt).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
  return Date.parse(cycleDataDeletedAt!);
}

async function storedDays(): Promise<string[]> {
  const rows = await getPrismaClient().cycleDayLog.findMany({
    where: { userId: USER_ID, deletedAt: null },
    orderBy: { date: "asc" },
    select: { date: true },
  });
  return rows.map((r) => r.date);
}

describe("DELETE /api/cycle/all while cycle tracking is off", () => {
  it("deletes what is stored and leaves tracking off", async () => {
    const prisma = getPrismaClient();
    expect((await logDay({ date: dayKey(-9), flow: "MEDIUM" })).status).toBe(
      201,
    );
    await prisma.cycleProfile.upsert({
      where: { userId: USER_ID },
      create: { userId: USER_ID, cycleTrackingEnabled: false },
      update: { cycleTrackingEnabled: false },
    });

    expect((await purge()).status).toBe(200);
    expect(await prisma.cycleDayLog.count()).toBe(0);
    expect(await prisma.menstrualCycle.count()).toBe(0);
    const profile = await prisma.cycleProfile.findUniqueOrThrow({
      where: { userId: USER_ID },
    });
    expect(profile.cycleTrackingEnabled).toBe(false);
  });
});

describe("GET /api/auth/me/cycle-prefs says whether cycle data is stored", () => {
  it("follows the rows: none, a day, none after the purge", async () => {
    expect(await hasCycleData()).toBe(false);
    await logDay({ date: dayKey(-3), flow: "LIGHT" });
    expect(await hasCycleData()).toBe(true);
    await purge();
    expect(await hasCycleData()).toBe(false);
  });

  it("counts a pregnancy state on its own", async () => {
    const { pregnancyWriteData } = await import("@/lib/cycle/pregnancy-store");
    await getPrismaClient().cycleProfile.create({
      data: {
        userId: USER_ID,
        ...pregnancyWriteData({
          reproductiveState: "PREGNANT",
          pregnancyStartDate: dayKey(-60),
          pregnancyDueDate: null,
          deliveryDate: null,
          postpartumWeeks: 12,
        }),
      },
    });
    expect(await hasCycleData()).toBe(true);
  });
});

describe("cycleDataDeletedAt tells a client whether its deletion went through", () => {
  const AHEAD = new Date(Date.now() + 86_400_000);

  it("is null before the first deletion, data or not", async () => {
    expect((await readPrefs()).cycleDataDeletedAt).toBeNull();
    await logDay({ date: dayKey(-3), flow: "LIGHT" });
    expect((await readPrefs()).cycleDataDeletedAt).toBeNull();
  });

  it("rises on a record that shows no data, and again on the next one", async () => {
    // Only a goal is stored: `hasCycleData` is false before and after.
    await getPrismaClient().cycleProfile.create({
      data: { userId: USER_ID, goal: "AVOID_PREGNANCY" },
    });
    expect(await hasCycleData()).toBe(false);
    expect((await purge()).status).toBe(200);
    const first = await mark();
    expect((await purge()).status).toBe(200);
    expect(await mark()).toBeGreaterThan(first);
  });

  it("rises past a mark that lies ahead of the clock", async () => {
    await getPrismaClient().cycleProfile.create({
      data: {
        userId: USER_ID,
        dataDeletedAt: AHEAD,
        dataDeletionMark: AHEAD,
      },
    });
    await purge();
    expect(await mark()).toBe(AHEAD.getTime() + 1);
  });

  it("rises for each of several deletions at once", async () => {
    await getPrismaClient().cycleProfile.create({
      data: { userId: USER_ID, dataDeletionMark: AHEAD },
    });
    const answers = await Promise.all([purge(), purge(), purge()]);
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    expect(await mark()).toBe(AHEAD.getTime() + 3);
  });

  it("keeps the old value and the data when the deletion fails", async () => {
    await purge();
    const before = await mark();
    await logDay({ date: dayKey(-3), flow: "LIGHT" });
    failSyncReset.next = true;
    expect((await purge()).status).toBe(500);
    expect(await mark()).toBe(before);
    expect(await storedDays()).toEqual([dayKey(-3)]);
  });

  it("does not rise when a backup is restored", async () => {
    const prisma = getPrismaClient();
    const { buildCycleBackupSection, restoreCycleData } =
      await import("@/lib/cycle/backup");
    await purge();
    const before = await mark();
    const section = await buildCycleBackupSection(prisma, USER_ID);
    section.cycleProfile!.dataDeletedAt = AHEAD.toISOString();
    await prisma.$transaction((tx) =>
      restoreCycleData(tx, USER_ID, section as never, []),
    );
    expect(await mark()).toBe(before);
  });
});

describe("DELETE /api/cycle/all and text written from the cycle", () => {
  it("removes the cached notes, the briefing and the written summaries", async () => {
    const prisma = getPrismaClient();
    const { sealInsightsCachedText } =
      await import("@/lib/insights/cached-text-cipher");
    await logDay({ date: dayKey(-3), flow: "LIGHT" });
    const text = new Uint8Array(new ArrayBuffer(4));
    await prisma.insightStatusCache.create({
      data: {
        userId: USER_ID,
        metric: "weight",
        locale: "en",
        textEncrypted: text,
        dateKey: dayKey(0),
      },
    });
    await prisma.insightNarrative.createMany({
      data: [
        { period: "week", providerType: "OPENAI" },
        { period: "month", providerType: "deterministic" },
      ].map((n) => ({
        ...n,
        userId: USER_ID,
        locale: "en",
        dateKey: dayKey(0),
        encryptedContent: text,
      })),
    });
    await prisma.user.update({
      where: { id: USER_ID },
      data: {
        insightsCachedTextEncrypted: sealInsightsCachedText("{}"),
        insightsCachedAt: new Date(),
      },
    });

    expect((await purge()).status).toBe(200);

    expect(await prisma.insightStatusCache.count()).toBe(0);
    // The computed summary is data, not model text.
    expect(
      (await prisma.insightNarrative.findMany()).map((n) => n.period),
    ).toEqual(["month"]);
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: USER_ID },
    });
    expect(user.insightsCachedTextEncrypted).toBeNull();
    expect(user.insightsCachedAt).toBeNull();
  });
});

describe("a sync after DELETE /api/cycle/all", () => {
  const OLD = dayKey(-9);

  async function sendHealthConnect(records: Record<string, unknown>[]) {
    const { ingestHealthConnectBatch } =
      await import("@/lib/health-connect/batch");
    const { results } = await ingestHealthConnectBatch({
      userId: USER_ID,
      timezone: "UTC",
      phone: {
        deviceId: "phone-cycle-purge",
        model: null,
        pairedAt: new Date(),
      },
      records,
      aggregates: [],
      deletes: [],
      skipPackages: new Set<string>(),
    });
    return results.map(({ status, reason }) => ({ status, reason }));
  }

  const flowRecord = (n: number, lastModified?: string) => ({
    id: `0000000${n}-dddd-4eee-8fff-00000000000${n}`,
    type: "MenstruationFlowRecord",
    time: `${OLD}T12:00:00.000Z`,
    zoneOffsetSeconds: 0,
    flow: 2,
    ...(lastModified ? { lastModified } : {}),
  });
  const bleedingRecord = (n: number, lastModified: string) => ({
    id: `0000000${n}-dddd-4eee-8fff-00000000000${n}`,
    type: "IntermenstrualBleedingRecord",
    time: `${OLD}T12:00:00.000Z`,
    zoneOffsetSeconds: 0,
    lastModified,
  });
  const refused = { status: "skipped", reason: "deleted_in_healthlog" };

  it("keeps out Health Connect records unchanged since before it", async () => {
    const before = new Date(Date.now() - 60_000).toISOString();
    expect((await sendHealthConnect([flowRecord(1, before)]))[0]?.status).toBe(
      "inserted",
    );
    await purge();
    expect(
      await sendHealthConnect([
        flowRecord(1, before),
        bleedingRecord(2, before),
      ]),
    ).toEqual([refused, refused]);
    expect(await storedDays()).toEqual([]);
  });

  it("takes a Health Connect record written after it, for a past day too", async () => {
    await purge();
    const after = new Date(Date.now() + 1_000).toISOString();
    expect((await sendHealthConnect([flowRecord(3, after)]))[0]?.status).toBe(
      "inserted",
    );
    expect(await storedDays()).toEqual([OLD]);
  });

  it("drops nothing new when the stored purge lies ahead of the clock", async () => {
    const ahead = new Date(Date.now() + 86_400_000);
    await getPrismaClient().cycleProfile.create({
      data: { userId: USER_ID, dataDeletedAt: ahead, dataDeletionMark: ahead },
    });
    const { createSubordinatePeriodDays } =
      await import("@/lib/cycle/subordinate-period-days");
    expect(await createSubordinatePeriodDays(USER_ID, "GARMIN", [OLD])).toBe(1);

    // A purge now leaves the mark ahead, and the limit at the clock.
    await purge();
    const after = new Date(Date.now() + 1_000).toISOString();
    expect((await sendHealthConnect([flowRecord(5, after)]))[0]?.status).toBe(
      "inserted",
    );
  });

  it("takes a Health Connect record that does not say when it was written", async () => {
    await purge();
    expect((await sendHealthConnect([flowRecord(4)]))[0]?.status).toBe(
      "inserted",
    );
  });

  it("keeps out the past period days a watch reports again, not today's", async () => {
    const { createSubordinatePeriodDays } =
      await import("@/lib/cycle/subordinate-period-days");
    expect(await createSubordinatePeriodDays(USER_ID, "GARMIN", [OLD])).toBe(1);
    await purge();
    const purgedOn = (
      await getPrismaClient().cycleProfile.findUniqueOrThrow({
        where: { userId: USER_ID },
      })
    )
      .dataDeletedAt!.toISOString()
      .slice(0, 10);
    expect(
      await createSubordinatePeriodDays(USER_ID, "GARMIN", [OLD, purgedOn]),
    ).toBe(1);
    expect(await storedDays()).toEqual([purgedOn]);
  });

  it("writes an entry of the app or the iPhone: it cannot be told from a new one", async () => {
    await purge();
    for (const entry of [
      { date: OLD, source: "MANUAL", externalId: `cycle-manual:${OLD}` },
      {
        date: dayKey(-8),
        source: "APPLE_HEALTH",
        externalId: `cycle-hk:${dayKey(-8)}`,
      },
    ]) {
      expect((await logDay({ ...entry, flow: "HEAVY" })).status).toBe(201);
    }
  });
});
