import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// The read-merge-write runs under the account's row lock; here the
// transaction client is the mocked one.
vi.mock("@/lib/user-row-lock", async () => {
  const { prisma } = await import("@/lib/db");
  return {
    withUserRowLock: (_userId: string, fn: (tx: unknown) => unknown) =>
      fn(prisma),
    lockUserRow: async () => {},
  };
});

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    // v1.4.43 — audit-ledger breadcrumb for validation-failed paths.
    auditLog: { create: vi.fn() },
    // Per-metric freshness + first-run sync progress for the APPLE_HEALTH
    // source (#778).
    measurement: { aggregate: vi.fn() },
    workout: { groupBy: vi.fn(), aggregate: vi.fn() },
    // v1.42 — the newest sample per live type is one raw probe per type, and
    // the per-type arrival ledger (#1173) is read beside it.
    $queryRaw: vi.fn(),
    healthKitTypeSync: { findMany: vi.fn() },
  },
  toJson: <T>(v: T) => v,
}));

vi.mock("@/lib/measurements/live-types", () => ({
  listLiveMeasurementTypes: vi.fn(),
}));

// Its own read, covered against Postgres in
// `tests/integration/healthkit-skip-bundles.test.ts`.
vi.mock("@/lib/integrations/healthkit-skip-periods", () => ({
  loadHealthKitSkipBundles: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));

vi.mock("@/lib/auth/audit", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/logging/transports", () => ({ emitIfSampled: vi.fn() }));

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => ({ get: () => null })),
  cookies: vi.fn(async () => ({
    get: () => undefined,
    set: () => {},
    delete: () => {},
  })),
}));

import { GET, PATCH } from "../route";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth/session";
import { loadHealthKitSkipBundles } from "@/lib/integrations/healthkit-skip-periods";
import { listLiveMeasurementTypes } from "@/lib/measurements/live-types";
import { APPLE_HEALTH_DATA_STALE_AFTER_MS } from "@/lib/integrations/sync-verdict";
import { auditLog } from "@/lib/auth/audit";
import {
  APPLE_HEALTH_TYPE_MAP,
  HK_QUANTITY_TYPE_DEFERRED,
} from "@/lib/measurements/apple-health-mapping";

const SESSION_OK = {
  session: { id: "sess-1", expiresAt: new Date(Date.now() + 3_600_000) },
  user: { id: "user-1", username: "testuser", role: "USER" as const },
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(auditLog).mockResolvedValue(undefined);
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    healthKitConfigJson: null,
    healthKitLastSyncedAt: null,
  } as never);
  vi.mocked(prisma.user.update).mockResolvedValue({} as never);
  vi.mocked(prisma.auditLog.create).mockResolvedValue({} as never);
  vi.mocked(listLiveMeasurementTypes).mockResolvedValue([]);
  vi.mocked(loadHealthKitSkipBundles).mockResolvedValue([]);
  vi.mocked(prisma.$queryRaw).mockResolvedValue([] as never);
  vi.mocked(prisma.healthKitTypeSync.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.workout.groupBy).mockResolvedValue([] as never);
  vi.mocked(prisma.measurement.aggregate).mockResolvedValue({
    _count: { _all: 0 },
    _min: { measuredAt: null },
  } as never);
  vi.mocked(prisma.workout.aggregate).mockResolvedValue({
    _count: { _all: 0 },
    _min: { startedAt: null },
  } as never);
});

/**
 * The route issues two raw reads: the newest-sample probe per measurement type
 * and (v1.42.4) the newest Apple Health dose. Answer each by its SQL.
 */
function mockProbes(rows: unknown, doseLastSeen: Date | null = null): void {
  vi.mocked(prisma.$queryRaw).mockImplementation((async (
    strings: TemplateStringsArray,
  ) =>
    strings.join("?").includes("medication_intake_events")
      ? [{ last_seen: doseLastSeen }]
      : rows) as never);
}

const callGet = GET as unknown as (req: NextRequest) => Promise<Response>;
function makeGetReq(): NextRequest {
  return new NextRequest("http://localhost/api/integrations/healthkit");
}

describe("GET /api/integrations/healthkit", () => {
  it("returns 401 when unauthenticated", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    const res = await callGet(makeGetReq());
    expect(res.status).toBe(401);
  });

  it("returns the default entries when nothing is stored", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    const res = await callGet(makeGetReq());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { entries: Array<{ id: string; direction: string }> };
    };
    expect(body.data.entries.length).toBeGreaterThan(0);
    const bodyMass = body.data.entries.find((e) => e.id === "bodyMass");
    expect(bodyMass?.direction).toBe("bidirectional");
  });

  it("answers an error, not an empty list, when the skip spans cannot be read", async () => {
    vi.mocked(getSession).mockResolvedValue(
      SESSION_OK as Awaited<ReturnType<typeof getSession>>,
    );
    const ok = (await (await callGet(makeGetReq())).json()) as {
      data: { skipBundles: unknown };
    };
    expect(ok.data.skipBundles).toEqual([]);
    vi.mocked(loadHealthKitSkipBundles).mockRejectedValue(new Error("down"));
    expect((await callGet(makeGetReq())).status).toBe(500);
  });

  it("lists the sample types the batch route maps, never a deferred one", async () => {
    vi.mocked(getSession).mockResolvedValue(
      SESSION_OK as Awaited<ReturnType<typeof getSession>>,
    );
    const res = await callGet(makeGetReq());
    const body = (await res.json()) as { data: { acceptedTypes: string[] } };
    expect(body.data.acceptedTypes).toEqual(
      [
        ...Object.keys(APPLE_HEALTH_TYPE_MAP),
        "HKScoredAssessmentTypeIdentifierGAD7",
        "HKScoredAssessmentTypeIdentifierPHQ9",
      ].sort(),
    );
    expect(body.data.acceptedTypes).toContain(
      "HKCategoryTypeIdentifierSleepAnalysis",
    );
    for (const id of HK_QUANTITY_TYPE_DEFERRED) {
      expect(body.data.acceptedTypes).not.toContain(id);
    }
  });
});

describe("PATCH /api/integrations/healthkit", () => {
  function req(body: unknown): NextRequest {
    return new NextRequest("http://localhost/api/integrations/healthkit", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("returns 401 when unauthenticated", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    const res = await PATCH(req({ entries: [] }));
    expect(res.status).toBe(401);
  });

  it("returns 422 for invalid direction", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    const res = await PATCH(
      req({ entries: [{ id: "bodyMass", direction: "FOO" }] }),
    );
    expect(res.status).toBe(422);
  });

  it("updates known entries and silently ignores unknown ids", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    const res = await PATCH(
      req({
        entries: [
          { id: "bodyMass", direction: "readOnly" },
          { id: "totallyUnknown", direction: "bidirectional" },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
    const updateArgs = vi.mocked(prisma.user.update).mock
      .calls[0][0] as unknown as {
      data: { healthKitConfigJson: { entries: Array<{ id: string }> } };
    };
    const ids = updateArgs.data.healthKitConfigJson.entries.map((e) => e.id);
    expect(ids).toContain("bodyMass");
    expect(ids).not.toContain("totallyUnknown");
  });
});

describe("PATCH /api/integrations/healthkit — 422 multi-issue (v1.4.43 W6)", () => {
  function patchReq(body: unknown): NextRequest {
    return new NextRequest("http://localhost/api/integrations/healthkit", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("surfaces TWO simultaneous validation errors", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    // Two bad entries: first with bad direction, second with empty id.
    const res = await PATCH(
      patchReq({
        entries: [
          { id: "bodyMass", direction: "JUNK" },
          { id: "", direction: "readOnly" },
        ],
      }),
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      data: null;
      error: string;
      details: {
        issues: Array<{ path: string; code: string; message: string }>;
      };
    };
    expect(body.data).toBeNull();
    expect(body.error).toBe("Validation failed");
    expect(body.details.issues.length).toBeGreaterThanOrEqual(2);
    for (const issue of body.details.issues) {
      expect(
        // The declared bounds of a size issue come from the schema.
        Object.keys(issue)
          .filter(
            (k) => !["minimum", "maximum", "inclusive", "origin"].includes(k),
          )
          .sort(),
      ).toEqual(["code", "message", "path"]);
    }
  });

  it("surfaces THREE simultaneous validation errors", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    const res = await PATCH(
      patchReq({
        entries: [
          { id: "bodyMass", direction: "JUNK1" },
          { id: "", direction: "JUNK2" },
          { id: "weight", direction: "JUNK3" },
        ],
      }),
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      details: { issues: Array<unknown> };
    };
    expect(body.details.issues.length).toBeGreaterThanOrEqual(3);
  });

  it("writes the audit-ledger row keyed integrations.healthkit.validation-failed", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    const res = await PATCH(
      patchReq({ entries: [{ id: "bodyMass", direction: "JUNK" }] }),
    );
    expect(res.status).toBe(422);
    await new Promise((r) => setTimeout(r, 5));
    // Through `auditLog()`, which decides whether the refusal is filed.
    expect(auditLog).toHaveBeenCalledWith(
      "integrations.healthkit.validation-failed",
      expect.anything(),
    );
  });

  it("does not block the 422 when the audit-row write rejects", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(auditLog).mockRejectedValueOnce(new Error("db down"));
    const res = await PATCH(
      patchReq({ entries: [{ id: "bodyMass", direction: "JUNK" }] }),
    );
    expect(res.status).toBe(422);
  });
});

/**
 * Apple Health is push-based and has no ledger row, so `lastSyncedAt` was the
 * only signal the card had — and its mere presence painted green, whether the
 * data arrived this morning or three weeks ago. These pin the seven-day
 * threshold and the per-metric read that makes a silently revoked HealthKit
 * permission visible inside an otherwise healthy connection.
 */
describe("GET /api/integrations/healthkit — sync health", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const ago = (ms: number) => new Date(Date.now() - ms);

  type Body = {
    lastSyncedAt: string | null;
    lastSyncTrigger: string | null;
    lastBackgroundSyncAt: string | null;
    syncHealth: { verdict: string; since: string | null };
    metricFreshness: Array<{
      type: string;
      lastSeenAt: string;
      stale: boolean;
    }>;
    syncProgress: {
      recordsAccepted: number;
      oldestMeasuredAt: string | null;
    } | null;
  };

  async function read(): Promise<Body> {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    const res = await callGet(makeGetReq());
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: Body }).data;
  }

  it("calls a recent delivery fresh", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      healthKitConfigJson: null,
      healthKitLastSyncedAt: ago(2 * DAY),
    } as never);
    expect((await read()).syncHealth.verdict).toBe("fresh");
  });

  it("calls a pipe silent for over a week stale", async () => {
    const lastSyncedAt = ago(APPLE_HEALTH_DATA_STALE_AFTER_MS + DAY);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      healthKitConfigJson: null,
      healthKitLastSyncedAt: lastSyncedAt,
    } as never);
    const body = await read();
    expect(body.syncHealth.verdict).toBe("stale");
    expect(body.syncHealth.since).toBe(lastSyncedAt.toISOString());
  });

  it("calls an account that never delivered pending, not disconnected", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      healthKitConfigJson: null,
      healthKitLastSyncedAt: null,
    } as never);
    expect((await read()).syncHealth.verdict).toBe("pending_first_sync");
  });

  // The column only moves on a live batch. Rows that reached the account any
  // other way (the export.zip import, a batch before the column existed) left
  // it null, and the card said "waiting for first data" beside a four-digit
  // record count. Arrival is a data question: any Apple Health row settles it.
  it("is not pending when the per-type ledger records an arrival", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      healthKitConfigJson: null,
      healthKitLastSyncedAt: null,
    } as never);
    vi.mocked(prisma.healthKitTypeSync.findMany).mockResolvedValue([
      {
        type: "PULSE",
        lastReceivedAt: ago(2 * DAY),
        lastTrigger: null,
        lastNewSampleAt: null,
      },
    ] as never);
    expect((await read()).syncHealth.verdict).toBe("fresh");
  });

  it("is not pending when Apple Health rows exist without any sync stamp", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      healthKitConfigJson: null,
      healthKitLastSyncedAt: null,
    } as never);
    vi.mocked(listLiveMeasurementTypes).mockResolvedValue(["PULSE"]);
    mockProbes([{ type: "PULSE", last_seen: ago(DAY) }] as never);
    const body = await read();
    expect(body.syncHealth.verdict).toBe("fresh");
    expect(body.metricFreshness.map((e) => e.stale)).toEqual([false]);
  });

  it("flags one quiet metric inside an otherwise healthy connection", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      healthKitConfigJson: null,
      healthKitLastSyncedAt: ago(60 * 60 * 1000),
    } as never);
    vi.mocked(listLiveMeasurementTypes).mockResolvedValue([
      "RESPIRATORY_RATE",
      "PULSE",
    ]);
    mockProbes([
      { type: "RESPIRATORY_RATE", last_seen: ago(30 * DAY) },
      { type: "PULSE", last_seen: ago(60 * 60 * 1000) },
    ] as never);

    const body = await read();
    // Only the Apple Health source is read.
    expect(vi.mocked(listLiveMeasurementTypes).mock.calls[0]?.[1]).toEqual({
      source: "APPLE_HEALTH",
    });
    const byType = Object.fromEntries(
      body.metricFreshness.map((entry) => [entry.type, entry.stale]),
    );
    expect(byType.RESPIRATORY_RATE).toBe(true);
    expect(byType.PULSE).toBe(false);
  });

  // #1247 — weight entered here goes to Apple Health and never arrives back,
  // so a person who keeps their weight here watched the type go quiet.
  describe("a type the app writes back to the phone", () => {
    function mockWriteBack(enteredHereAt: Date | null): void {
      vi.mocked(listLiveMeasurementTypes).mockResolvedValue([
        "WEIGHT",
        "PULSE",
      ]);
      vi.mocked(prisma.$queryRaw).mockImplementation((async (
        strings: TemplateStringsArray,
      ) => {
        const sql = strings.join("?");
        if (sql.includes("medication_intake_events")) {
          return [{ last_seen: null }];
        }
        if (sql.includes("<> 'APPLE_HEALTH'")) {
          return [{ type: "WEIGHT", last_seen: enteredHereAt }];
        }
        return [
          { type: "WEIGHT", last_seen: ago(30 * DAY) },
          { type: "PULSE", last_seen: ago(30 * DAY) },
        ];
      }) as never);
    }

    function byType(body: Body) {
      return Object.fromEntries(
        body.metricFreshness.map((entry) => [entry.type, entry]),
      ) as Record<
        string,
        Body["metricFreshness"][number] & {
          lastEnteredHereAt?: string | null;
        }
      >;
    }

    it("is not quiet while readings are entered here", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue({
        healthKitConfigJson: null,
        healthKitLastSyncedAt: ago(60 * 60 * 1000),
      } as never);
      const enteredHereAt = ago(2 * DAY);
      mockWriteBack(enteredHereAt);
      const entries = byType(await read());
      expect(entries.WEIGHT.stale).toBe(false);
      expect(entries.WEIGHT.lastEnteredHereAt).toBe(
        enteredHereAt.toISOString(),
      );
      // The reading entered here is in Apple Health too, so it is the type's
      // newest reading: the row and the verdict read the same instant.
      expect(entries.WEIGHT.lastSeenAt).toBe(enteredHereAt.toISOString());
      // A read-only type keeps its own verdict and carries no such field.
      expect(entries.PULSE.stale).toBe(true);
      expect(entries.PULSE).not.toHaveProperty("lastEnteredHereAt");
    });

    it("is quiet when nothing arrived and nothing was entered here", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue({
        healthKitConfigJson: null,
        healthKitLastSyncedAt: ago(60 * 60 * 1000),
      } as never);
      mockWriteBack(null);
      const entries = byType(await read());
      expect(entries.WEIGHT.stale).toBe(true);
      expect(entries.WEIGHT.lastEnteredHereAt).toBeNull();
    });

    it("counts only what the entry still writes back", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue({
        healthKitConfigJson: {
          entries: [
            { id: "bodyMass", kind: "bodyMass", direction: "readOnly" },
          ],
        },
        healthKitLastSyncedAt: ago(60 * 60 * 1000),
      } as never);
      mockWriteBack(ago(2 * DAY));
      const entries = byType(await read());
      expect(entries.WEIGHT.stale).toBe(true);
      expect(entries.WEIGHT).not.toHaveProperty("lastEnteredHereAt");
    });
  });

  // #586 — the reporter's question is whether the phone delivers on its own or
  // only while the app is open. `lastSyncedAt` reads identically either way, so
  // it cannot answer it; these two fields are what can.
  it("publishes the trigger of the last batch and the last background arrival", async () => {
    const backgroundAt = ago(3 * 60 * 60 * 1000);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      healthKitConfigJson: null,
      healthKitLastSyncedAt: ago(60 * 60 * 1000),
      healthKitLastSyncTrigger: "background",
      healthKitLastBackgroundSyncAt: backgroundAt,
    } as never);

    const body = await read();
    expect(body.lastSyncTrigger).toBe("background");
    expect(body.lastBackgroundSyncAt).toBe(backgroundAt.toISOString());
  });

  it("reports honest absence when the client has never declared a trigger", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      healthKitConfigJson: null,
      healthKitLastSyncedAt: ago(60 * 60 * 1000),
      healthKitLastSyncTrigger: null,
      healthKitLastBackgroundSyncAt: null,
    } as never);

    const body = await read();
    // An older client that reports nothing, and a pipe that has never
    // delivered in the background, both read as null — never as a guess.
    expect(body.lastSyncTrigger).toBeNull();
    expect(body.lastBackgroundSyncAt).toBeNull();
  });

  // #778 — a first-run backfill was invisible from the web: nothing said how
  // many records had arrived or how far back they reached. The GET now carries
  // the two figures the server actually holds.
  it("publishes the accepted-row count and the oldest instant reached", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      healthKitConfigJson: null,
      healthKitLastSyncedAt: ago(60 * 60 * 1000),
    } as never);
    vi.mocked(prisma.measurement.aggregate).mockResolvedValue({
      _count: { _all: 4200 },
      _min: { measuredAt: new Date("2019-05-04T06:00:00.000Z") },
    } as never);
    vi.mocked(prisma.workout.aggregate).mockResolvedValue({
      _count: { _all: 12 },
      _min: { startedAt: new Date("2021-01-01T09:00:00.000Z") },
    } as never);

    const body = await read();
    expect(body.syncProgress).toEqual({
      recordsAccepted: 4212,
      oldestMeasuredAt: "2019-05-04T06:00:00.000Z",
    });
  });

  it("degrades to a null progress summary rather than failing the config read", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      healthKitConfigJson: null,
      healthKitLastSyncedAt: ago(DAY),
    } as never);
    vi.mocked(prisma.measurement.aggregate).mockRejectedValue(
      new Error("aggregate hiccup"),
    );
    const body = await read();
    expect(body.syncProgress).toBeNull();
    expect(body.syncHealth.verdict).toBe("fresh");
  });

  it("degrades to no per-metric data rather than failing the config read", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      healthKitConfigJson: null,
      healthKitLastSyncedAt: ago(DAY),
    } as never);
    vi.mocked(listLiveMeasurementTypes).mockRejectedValue(
      new Error("live-type hiccup"),
    );
    const body = await read();
    expect(body.metricFreshness).toEqual([]);
    expect(body.syncHealth.verdict).toBe("fresh");
  });

  // #1173 — when a type last ARRIVED and under which trigger, beside when its
  // newest sample was taken. A type that only ever comes with "Sync all" is
  // visible as `manual`; a type no live sync carried yet reads null.
  it("lays the per-type arrival facts over the freshness entries", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      healthKitConfigJson: null,
      healthKitLastSyncedAt: ago(60 * 60 * 1000),
    } as never);
    vi.mocked(listLiveMeasurementTypes).mockResolvedValue([
      "RESPIRATORY_RATE",
      "PULSE",
    ]);
    const oldest = ago(400 * DAY);
    mockProbes([
      {
        type: "RESPIRATORY_RATE",
        last_seen: ago(2 * DAY),
        first_seen: oldest,
      },
      { type: "PULSE", last_seen: ago(60 * 60 * 1000), first_seen: null },
    ] as never);
    const workoutAt = ago(DAY);
    vi.mocked(prisma.workout.groupBy).mockResolvedValue([
      {
        source: "APPLE_HEALTH",
        _max: { startedAt: workoutAt },
        _min: { startedAt: workoutAt },
      },
    ] as never);
    const receivedAt = ago(3 * 60 * 60 * 1000);
    vi.mocked(prisma.healthKitTypeSync.findMany).mockResolvedValue([
      {
        type: "RESPIRATORY_RATE",
        lastReceivedAt: receivedAt,
        lastTrigger: "manual",
        lastNewSampleAt: null,
      },
    ] as never);

    const body = await read();
    const byType = Object.fromEntries(
      body.metricFreshness.map((entry) => [entry.type, entry]),
    );
    expect(byType.RESPIRATORY_RATE).toMatchObject({
      lastReceivedAt: receivedAt.toISOString(),
      lastTrigger: "manual",
      lastNewSampleAt: null,
      // iOS #191: where the history walk may jump to.
      oldestSeenAt: oldest.toISOString(),
    });
    expect(byType.PULSE).not.toHaveProperty("oldestSeenAt");
    expect(byType.WORKOUTS).toMatchObject({
      oldestSeenAt: workoutAt.toISOString(),
    });
    expect(byType.PULSE).toMatchObject({
      lastReceivedAt: null,
      lastTrigger: null,
      lastNewSampleAt: null,
    });
    // Workouts ride their own batch route, which the ledger does not cover.
    expect(byType.WORKOUTS).not.toHaveProperty("lastReceivedAt");
  });

  // v1.42.4 — Apple Health doses join the list with their own arrival facts,
  // and every entry carries the last background arrival beside the last one.
  it("serves a MEDICATION_DOSE entry and the last background arrival", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      healthKitConfigJson: null,
      healthKitLastSyncedAt: ago(60 * 60 * 1000),
    } as never);
    vi.mocked(listLiveMeasurementTypes).mockResolvedValue(["PULSE"]);
    const doseAt = ago(40 * DAY);
    mockProbes([{ type: "PULSE", last_seen: ago(60 * 60 * 1000) }], doseAt);
    const receivedAt = ago(60 * 60 * 1000);
    const backgroundAt = ago(5 * 60 * 60 * 1000);
    vi.mocked(prisma.healthKitTypeSync.findMany).mockResolvedValue([
      {
        type: "MEDICATION_DOSE",
        lastReceivedAt: receivedAt,
        lastTrigger: "foreground",
        lastNewSampleAt: null,
        lastBackgroundAt: backgroundAt,
      },
      {
        type: "PULSE",
        lastReceivedAt: receivedAt,
        lastTrigger: "background",
        lastNewSampleAt: receivedAt,
        lastBackgroundAt: null,
      },
    ] as never);

    const body = await read();
    expect(body.metricFreshness.map((e) => e.type)).toEqual([
      "MEDICATION_DOSE",
      "PULSE",
    ]);
    const byType = Object.fromEntries(
      body.metricFreshness.map((entry) => [entry.type, entry]),
    );
    expect(byType.MEDICATION_DOSE).toEqual({
      type: "MEDICATION_DOSE",
      lastSeenAt: doseAt.toISOString(),
      // Forty days without a dose is not a dead pipe: as-needed medications.
      stale: false,
      lastReceivedAt: receivedAt.toISOString(),
      lastTrigger: "foreground",
      lastNewSampleAt: null,
      lastBackgroundAt: backgroundAt.toISOString(),
      lastBackfillAt: null,
      lastSeenDuplicateAt: null,
    });
    expect(byType.PULSE).toMatchObject({ lastBackgroundAt: null });
  });

  // v1.43 (ios #77) — a backfill's own ledger row reads as `lastBackfillAt`
  // of its type and moves none of the live facts.
  it("serves lastBackfillAt from the backfill row, apart from the live arrival", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      healthKitConfigJson: null,
      healthKitLastSyncedAt: ago(60 * 60 * 1000),
    } as never);
    vi.mocked(listLiveMeasurementTypes).mockResolvedValue([
      "PULSE",
      "ACTIVITY_STEPS",
    ]);
    mockProbes([
      { type: "PULSE", last_seen: ago(60 * 60 * 1000) },
      { type: "ACTIVITY_STEPS", last_seen: ago(60 * 60 * 1000) },
    ]);
    const receivedAt = ago(5 * 60 * 60 * 1000);
    const backfillAt = ago(60 * 1000);
    vi.mocked(prisma.healthKitTypeSync.findMany).mockResolvedValue([
      {
        type: "PULSE",
        lastReceivedAt: receivedAt,
        lastTrigger: "foreground",
        lastNewSampleAt: receivedAt,
        lastBackgroundAt: null,
      },
      {
        type: "backfill:PULSE",
        lastReceivedAt: backfillAt,
        lastTrigger: null,
        lastNewSampleAt: null,
        lastBackgroundAt: null,
      },
      {
        type: "backfill:ACTIVITY_STEPS",
        lastReceivedAt: backfillAt,
        lastTrigger: null,
        lastNewSampleAt: null,
        lastBackgroundAt: null,
      },
    ] as never);

    const body = await read();
    const byType = Object.fromEntries(
      body.metricFreshness.map((entry) => [entry.type, entry]),
    );
    expect(byType.PULSE).toMatchObject({
      lastReceivedAt: receivedAt.toISOString(),
      lastTrigger: "foreground",
      lastBackfillAt: backfillAt.toISOString(),
    });
    // A type that only ever arrived through a backfill has no live arrival.
    expect(byType.ACTIVITY_STEPS).toMatchObject({
      lastReceivedAt: null,
      lastTrigger: null,
      lastBackfillAt: backfillAt.toISOString(),
    });
    expect(body.metricFreshness.map((e) => e.type)).not.toContain(
      "backfill:PULSE",
    );
  });

  it("leaves the dose entry out when there is no Apple Health dose", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      healthKitConfigJson: null,
      healthKitLastSyncedAt: ago(DAY),
    } as never);
    vi.mocked(listLiveMeasurementTypes).mockResolvedValue(["PULSE"]);
    mockProbes([{ type: "PULSE", last_seen: ago(DAY) }], null);
    const body = await read();
    expect(body.metricFreshness.map((e) => e.type)).toEqual(["PULSE"]);
  });

  it("leaves the arrival facts off when the ledger read fails", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      healthKitConfigJson: null,
      healthKitLastSyncedAt: ago(DAY),
    } as never);
    vi.mocked(listLiveMeasurementTypes).mockResolvedValue(["PULSE"]);
    mockProbes([{ type: "PULSE", last_seen: ago(DAY) }] as never);
    vi.mocked(prisma.healthKitTypeSync.findMany).mockRejectedValue(
      new Error("ledger hiccup"),
    );
    const body = await read();
    expect(body.metricFreshness).toHaveLength(1);
    expect(body.metricFreshness[0]).not.toHaveProperty("lastReceivedAt");
  });
});
