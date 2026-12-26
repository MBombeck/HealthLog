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

describe("work still running when DELETE /api/cycle/all lands", () => {
  const mark = async () => {
    const { cycleDeletionMark } = await import("@/lib/cycle/stored-data");
    return cycleDeletionMark(getPrismaClient(), USER_ID);
  };
  const past = (n: number) =>
    Array.from({ length: n }, (_, i) => dayKey(-(i + 5)));

  /** Delete once `count` days are stored, while `work` is still writing. */
  async function purgeDuring<T>(work: Promise<T>, count: number): Promise<T> {
    let done = false;
    void work.finally(() => (done = true)).catch(() => {});
    while (!done && (await storedDays()).length < count) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(done).toBe(false);
    expect((await purge()).status).toBe(200);
    return work;
  }

  it.each([1, 20])(
    "stops a Health Connect batch after %i days",
    async (count) => {
      const lastModified = new Date(Date.now() - 60_000).toISOString();
      const answers = await purgeDuring(
        sendHealthConnect(
          past(96).map((day, i) => ({
            id: `${String(i).padStart(8, "0")}-aaaa-4bbb-8ccc-000000000000`,
            type: "MenstruationFlowRecord",
            time: `${day}T12:00:00.000Z`,
            zoneOffsetSeconds: 0,
            flow: 2,
            lastModified,
          })),
        ),
        count,
      );
      expect(answers).toHaveLength(96);
      expect(answers.at(-1)).toEqual({
        status: "skipped",
        reason: "deleted_in_healthlog",
      });
      expect(await storedDays()).toEqual([]);
      expect(await getPrismaClient().menstrualCycle.count()).toBe(0);
    },
  );

  it("stops the batch of an app", async () => {
    const { POST } = await import("@/app/api/cycle/day-logs/bulk/route");
    const res = await purgeDuring(
      POST(
        new NextRequest("http://localhost/api/cycle/day-logs/bulk", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            entries: past(96).map((date) => ({
              date,
              flow: "MEDIUM",
              source: "APPLE_HEALTH",
              externalId: `cycle-hk:${date}`,
              loggedAt: `${date}T12:00:00.000Z`,
            })),
          }),
        }),
      ),
      3,
    );
    expect(res.status).toBe(200);
    expect((await res.json()).data.entries.at(-1)).toMatchObject({
      status: "skipped",
      reason: "deleted_in_healthlog",
    });
    expect(await storedDays()).toEqual([]);
  });

  it("stops the period days of a watch", async () => {
    const { createSubordinatePeriodDays } =
      await import("@/lib/cycle/subordinate-period-days");
    await purgeDuring(
      createSubordinatePeriodDays(USER_ID, "GARMIN", past(96)),
      3,
    );
    expect(await storedDays()).toEqual([]);
    expect(await getPrismaClient().menstrualCycle.count()).toBe(0);
  });

  /**
   * Answer `write` after all cycle data was deleted under it: the account's
   * row is held until the write waits for it, and the deletion commits first.
   */
  async function deletedUnder(
    write: () => Promise<Response>,
  ): Promise<Response> {
    const prisma = getPrismaClient();
    const { lockUserRow } = await import("@/lib/user-row-lock");
    const { nextDeletionMark } = await import("@/lib/cycle/stored-data");
    let answer!: Promise<Response>;
    let done = false;
    await prisma.$transaction(
      async (tx) => {
        await lockUserRow(tx, USER_ID);
        answer = write();
        void answer.finally(() => (done = true)).catch(() => {});
        for (let waiting = 0; waiting === 0 && !done;) {
          await new Promise((resolve) => setTimeout(resolve, 5));
          const [row] = await tx.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          waiting = row.n;
        }
        const now = new Date();
        await tx.cycleDayLog.deleteMany({ where: { userId: USER_ID } });
        await tx.menstrualCycle.deleteMany({ where: { userId: USER_ID } });
        await tx.cycleSymptom.deleteMany({ where: { userId: USER_ID } });
        await tx.cycleProfile.update({
          where: { userId: USER_ID },
          data: {
            dataDeletedAt: now,
            dataDeletionMark: nextDeletionMark(await mark(), now),
          },
        });
      },
      { timeout: 20_000 },
    );
    return answer;
  }

  const patchPrefs = async (body: unknown) => {
    const { PATCH } = await import("@/app/api/auth/me/cycle-prefs/route");
    return PATCH(request("/api/auth/me/cycle-prefs", "PATCH", body));
  };

  const SINGLE_WRITES: [string, number, () => Promise<Response>][] = [
    ["a day", 410, () => logDay({ date: dayKey(-3), flow: "MEDIUM" })],
    [
      "a period start",
      410,
      async () => {
        const { POST } = await import("@/app/api/cycle/period/route");
        return POST(
          request("/api/cycle/period", "POST", {
            action: "start",
            date: dayKey(-3),
            loggedAt: `${dayKey(-3)}T12:00:00.000Z`,
          }),
        );
      },
    ],
    [
      "an edited day",
      404,
      async () => {
        const { PATCH } = await import("@/app/api/cycle/day-logs/[id]/route");
        const { id } = await getPrismaClient().cycleDayLog.findFirstOrThrow({
          where: { userId: USER_ID },
        });
        return PATCH(
          request(`/api/cycle/day-logs/${id}`, "PATCH", { flow: "HEAVY" }),
          { params: Promise.resolve({ id }) },
        );
      },
    ],
    [
      "a symptom of her own",
      410,
      async () => {
        const { POST } = await import("@/app/api/cycle/symptoms/custom/route");
        return POST(
          request("/api/cycle/symptoms/custom", "POST", {
            label: "Dizzy",
            icon: null,
          }),
        );
      },
    ],
    [
      "a pregnancy",
      410,
      () =>
        patchPrefs({
          pregnancy: { state: "PREGNANT", startDate: dayKey(-60) },
        }),
    ],
  ];

  it.each(SINGLE_WRITES)(
    "stores nothing of %s",
    async (_name, status, write) => {
      expect((await logDay({ date: dayKey(-20), flow: "MEDIUM" })).status).toBe(
        201,
      );
      const res = await deletedUnder(write);
      expect(res.status).toBe(status);
      if (status === 410) {
        expect((await res.json()).meta).toMatchObject({
          reason: "deleted_in_healthlog",
          id: null,
        });
      }
      expect(await hasCycleData()).toBe(false);
    },
  );

  it("still saves a switch", async () => {
    expect((await logDay({ date: dayKey(-20), flow: "MEDIUM" })).status).toBe(
      201,
    );
    const res = await deletedUnder(() => patchPrefs({ rawChartMode: true }));
    expect(res.status).toBe(200);
    expect((await res.json()).data.rawChartMode).toBe(true);
  });

  it("stores no forecast, note, summary or briefing written from the old data", async () => {
    const prisma = getPrismaClient();
    const { persistPredictionCache } =
      await import("@/lib/cycle/prediction-cache");
    const { writeStatusNote } = await import("@/lib/insights/status-cache");
    const { generatePeriodNarrative } =
      await import("@/lib/insights/narrative/period-narrative-generate");
    const { commitInsightUnderScope } =
      await import("@/lib/insights/comprehensive-support");
    const { commitBriefing } =
      await import("@/lib/insights/briefing-request/commit");
    const { loadGenerationContext } =
      await import("@/lib/insights/briefing-request/context");
    const before = await mark();
    const asked = await loadGenerationContext({
      request: request("/api/insights/generate", "POST"),
      userId: USER_ID,
      userLocale: "en",
    });

    const summary = await generatePeriodNarrative(USER_ID, {
      period: "week",
      locale: "en",
      buildContext: async () => ({
        status: "ready",
        period: "week",
        metricDeltas: [],
        bandTransitions: [],
        drivers: [],
        coincidentFlags: [],
        pairsTested: 0,
        fdrQ: 0.1,
        provenance: {
          metrics: [],
          window: { from: dayKey(-9), to: dayKey(0) },
          computedAt: dayKey(-9),
        },
      }),
      runCompletion: async () => {
        expect((await purge()).status).toBe(200);
        return {
          kind: "ok",
          content: "A calm week.",
          providerType: "test",
          model: "test",
          tokensUsed: null,
        };
      },
    });
    expect(summary).toEqual({
      status: "failed",
      reason: "cycle-data-deleted",
    });
    expect(
      await writeStatusNote({
        userId: USER_ID,
        cacheAction: "insights.weight-status.en",
        todayKey: dayKey(0),
        text: "Pregnant, week 12.",
        deletionMark: before,
      }),
    ).toBeNull();
    expect(
      await commitInsightUnderScope(
        USER_ID,
        "aggregated",
        null,
        {
          insightsExcludeMetrics: [],
          gender: "FEMALE",
          displayName: null,
          deletionMark: before,
        },
        "en",
        null,
        { insightsCachedAt: new Date() },
      ),
    ).toBe("scope-changed");
    // The briefing she asked for herself, whose request read the data before.
    type Commit = Parameters<typeof commitBriefing>;
    expect(
      await commitBriefing(
        {
          ctx: asked,
          chain: [],
          prompt: {
            aboutMe: null,
            comparisonSnapshot: null,
            briefingForm: "full",
            pregnancyFingerprint: {},
          },
        } as unknown as Commit[0],
        { compactFeatures: {} } as unknown as Commit[1],
        {
          insights: { summary: "Pregnant, week 12." },
          result: { providerType: "test", model: "test" },
          workingProviderType: "test",
          briefingOmittedReason: null,
        } as unknown as Commit[2],
        { ipAddress: null, fallbackHopCount: 0 },
      ),
    ).toEqual({ ok: false, refusal: "scope-changed" });
    await persistPredictionCache(
      USER_ID,
      {
        method: "CALENDAR",
        nextPeriodStart: dayKey(9),
        nextPeriodStartLow: dayKey(8),
        nextPeriodStartHigh: dayKey(10),
        fertileWindowStart: null,
        fertileWindowEnd: null,
        predictedOvulation: null,
        confidence: 0.5,
        cyclesObserved: 3,
      } as unknown as Parameters<typeof persistPredictionCache>[1],
      new Date(),
      before,
    );
    expect(await prisma.insightNarrative.count()).toBe(0);
    expect(await prisma.insightStatusCache.count()).toBe(0);
    expect(await prisma.cyclePrediction.count()).toBe(0);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: USER_ID } }))
        .insightsCachedAt,
    ).toBeNull();
  });
});

describe("DELETE /api/cycle/all and what is kept beside the record", () => {
  it("counts a day deleted on its own as stored, and removes it", async () => {
    await logDay({ date: dayKey(-3), flow: "LIGHT", note: "private" });
    await getPrismaClient().cycleDayLog.updateMany({
      data: { deletedAt: new Date() },
    });
    await getPrismaClient().menstrualCycle.deleteMany({});
    expect(await hasCycleData()).toBe(true);
    await purge();
    expect(await getPrismaClient().cycleDayLog.count()).toBe(0);
    expect(await hasCycleData()).toBe(false);
  });

  it("removes the stored answers and every ledger's cycle reminders, no others", async () => {
    const prisma = getPrismaClient();
    const guardian = await prisma.user.create({
      data: {
        id: "user-cycle-guardian",
        username: "cycle-guardian",
        email: "cycle-guardian@example.test",
      },
    });
    const answer = (userId: string, key: string, path: string) => ({
      userId,
      key,
      method: "POST",
      path,
      responseStatus: 201,
      responseBody: "{}",
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    await prisma.idempotencyKey.createMany({
      data: [
        answer(USER_ID, "own", "/api/cycle/day-logs"),
        answer(USER_ID, "own", "/api/measurements"),
        answer(guardian.id, `${USER_ID}\u001eg`, "/api/cycle/day-logs"),
        answer(guardian.id, "hers", "/api/cycle/day-logs"),
      ],
    });
    const deviceIds: string[] = [];
    for (const [i, userId] of [USER_ID, guardian.id].entries()) {
      const device = await prisma.device.create({
        data: {
          userId,
          platform: "ios",
          token: `cycle-purge-device-${i}`,
          bundleId: "example.test",
        },
      });
      deviceIds.push(device.id);
    }
    for (const eventType of ["CYCLE_PERIOD_SOON", "MEDICATION_REMINDER"]) {
      await prisma.notificationEgressAuthorization.create({
        data: {
          recordUserId: USER_ID,
          recipientUserId: guardian.id,
          channel: "APNS",
          eventType,
        },
      });
      for (const deviceId of deviceIds) {
        await prisma.pushRelayDelivery.create({
          data: {
            deviceId,
            ref: eventType,
            pushClass: "alert",
            eventType,
            expiresAt: new Date(Date.now() + 3_600_000),
          },
        });
      }
    }

    expect((await purge()).status).toBe(200);

    const cells = await prisma.idempotencyKey.findMany({
      orderBy: { key: "asc" },
      select: { key: true, path: true },
    });
    expect(cells).toEqual([
      { key: "hers", path: "/api/cycle/day-logs" },
      { key: "own", path: "/api/measurements" },
    ]);
    const kept = { select: { eventType: true } };
    expect(await prisma.notificationEgressAuthorization.findMany(kept)).toEqual(
      [{ eventType: "MEDICATION_REMINDER" }],
    );
    expect(await prisma.pushRelayDelivery.findMany(kept)).toEqual([
      { eventType: "MEDICATION_REMINDER" },
      { eventType: "MEDICATION_REMINDER" },
    ]);
  });
});
