/**
 * v1.16.8 — batched card-compliance read (`GET /api/medications/compliance`).
 *
 * One round trip returns a compact adherence row per medication the
 * caller owns, replacing the per-card fan-out over the per-id endpoint.
 * The rows build through the SAME per-medication cache cells
 * (`${userId}|${medicationId}|compliance|${userTz}`) the per-id route
 * reads, so the two endpoints warm each other and invalidate together.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    medication: { findMany: vi.fn() },
    medicationIntakeEvent: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));

vi.mock("@/lib/cache/server-cache", async (importOriginal) => ({
  // The real key maker: a stale-serveable read keys on the reader's day.
  dayCellKey: (
    await importOriginal<typeof import("@/lib/cache/server-cache")>()
  ).dayCellKey,
  cachedSwr: vi.fn(
    async (_cache: unknown, _key: string, builder: () => Promise<unknown>) =>
      builder(),
  ),
  caches: { medicationCompliance: {} },
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({
    allowed: true,
    limit: 60,
    remaining: 29,
    resetAt: Date.now() + 60_000,
  }),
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

import { GET } from "../route";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth/session";
import { cachedSwr } from "@/lib/cache/server-cache";
import { checkRateLimit } from "@/lib/rate-limit";

const TZ = "UTC";

const LEGACY_EMPTY_COMPLIANCE = {
  totalExpected: 0,
  taken: 0,
  skipped: 0,
  missed: 0,
  rate: 0,
  scored: false,
  streak: 0,
};

const SESSION_OK = {
  session: { id: "sess-1", expiresAt: new Date(Date.now() + 3_600_000) },
  user: {
    id: "user-1",
    username: "testuser",
    role: "USER" as const,
    timezone: TZ,
  },
};

function dailySchedule(id: string) {
  return {
    id,
    windowStart: "08:00",
    windowEnd: "09:00",
    timesOfDay: ["08:00"],
    daysOfWeek: null,
    rrule: "FREQ=DAILY",
    rollingIntervalDays: null,
    reminderGraceMinutes: null,
    scheduleType: "SCHEDULED",
    cyclicOnWeeks: null,
    cyclicOffWeeks: null,
  };
}

function medication(id: string) {
  return {
    id,
    userId: "user-1",
    createdAt: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
    startsOn: null,
    endsOn: null,
    oneShot: false,
    asNeeded: false,
    schedules: [dailySchedule(`${id}-sched`)],
    scheduleRevisions: [],
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
  vi.mocked(cachedSwr).mockImplementation(
    async (_cache: unknown, _key: string, builder: () => Promise<unknown>) =>
      builder(),
  );
  vi.mocked(checkRateLimit).mockResolvedValue({
    allowed: true,
    limit: 60,
    remaining: 29,
    resetAt: Date.now() + 60_000,
  });
  vi.mocked(prisma.medicationIntakeEvent.findMany).mockResolvedValue(
    [] as never,
  );
});

describe("GET /api/medications/compliance", () => {
  it("returns one compact row per medication, without the heatmap grid", async () => {
    vi.mocked(prisma.medication.findMany).mockResolvedValue([
      medication("med-1"),
      medication("med-2"),
    ] as never);

    const res = await (GET as (req: Request) => Promise<Response>)(
      new Request("http://localhost"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    const items = body.data as Array<Record<string, unknown>>;

    expect(items).toHaveLength(2);
    expect(items.map((i) => i.medicationId)).toEqual(["med-1", "med-2"]);
    for (const item of items) {
      expect(item.applicable).toBe(true);
      expect(item.notApplicableReason).toBeNull();
      expect(item.compliance7).toBeDefined();
      expect(item.compliance30).toBeDefined();
      expect(item.complianceDisplay).toBeDefined();
      // The heavy per-day grid stays on the per-id endpoint.
      expect(item).not.toHaveProperty("dailyCompliance");
    }
  });

  it("returns a settled not-applicable row for a scheduled mirror with no local schedule", async () => {
    vi.mocked(prisma.medication.findMany).mockResolvedValue([
      {
        ...medication("mirror-1"),
        asNeeded: false,
        externalSource: "APPLE_HEALTH",
        externalId: "hk-concept-1",
        schedules: [],
      },
    ] as never);

    const res = await (GET as (req: Request) => Promise<Response>)(
      new Request("http://localhost"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual([
      {
        medicationId: "mirror-1",
        applicable: false,
        notApplicableReason: "NO_LOCAL_SCHEDULE",
        compliance7: LEGACY_EMPTY_COMPLIANCE,
        compliance30: LEGACY_EMPTY_COMPLIANCE,
        complianceDisplay: null,
      },
    ]);
    expect(prisma.medicationIntakeEvent.findMany).not.toHaveBeenCalled();
  });

  it("keeps a mixed scheduled/mirror batch decodable by the legacy non-null contract", async () => {
    vi.mocked(prisma.medication.findMany).mockResolvedValue([
      medication("med-1"),
      {
        ...medication("mirror-1"),
        externalSource: "APPLE_HEALTH",
        externalId: "hk-concept-1",
        schedules: [],
      },
    ] as never);

    const res = await (GET as (req: Request) => Promise<Response>)(
      new Request("http://localhost"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    const items = body.data as Array<Record<string, unknown>>;

    expect(items).toHaveLength(2);
    expect(items[0]?.applicable).toBe(true);
    expect(items[0]?.compliance7).toBeTruthy();
    expect(items[0]?.compliance30).toBeTruthy();
    expect(items[1]).toMatchObject({
      medicationId: "mirror-1",
      applicable: false,
      notApplicableReason: "NO_LOCAL_SCHEDULE",
      compliance7: LEGACY_EMPTY_COMPLIANCE,
      compliance30: LEGACY_EMPTY_COMPLIANCE,
      complianceDisplay: null,
    });
  });

  it("reads each medication through the shared per-medication cache cell", async () => {
    vi.mocked(prisma.medication.findMany).mockResolvedValue([
      medication("med-1"),
      medication("med-2"),
    ] as never);

    const res = await (GET as (req: Request) => Promise<Response>)(
      new Request("http://localhost"),
    );
    expect(res.status).toBe(200);

    // Same key shape as the per-id route, so the two endpoints warm each
    // other and `invalidateUserMedications` sweeps both with one prefix.
    const keys = vi.mocked(cachedSwr).mock.calls.map(([, key]) => key);
    expect(keys.map((key) => key.replace(/\|day:[^|]+$/, ""))).toEqual([
      "user-1|med-1|compliance|UTC",
      "user-1|med-2|compliance|UTC",
    ]);
  });

  it("scopes the medication read to the calling user", async () => {
    vi.mocked(prisma.medication.findMany).mockResolvedValue([] as never);

    const res = await (GET as (req: Request) => Promise<Response>)(
      new Request("http://localhost"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual([]);

    const call = vi.mocked(prisma.medication.findMany).mock.calls[0][0] as {
      where: { userId: string };
    };
    expect(call.where).toEqual({
      userId: "user-1",
      asNeeded: false,
      // v1.39.1 (#1033) — intake tracking off is left out like PRN.
      trackIntake: true,
      mergedInto: { is: null },
    });
  });

  it("returns 429 when the per-user rate limit is exhausted", async () => {
    vi.mocked(checkRateLimit).mockResolvedValue({
      allowed: false,
      limit: 60,
      remaining: 0,
      resetAt: Date.now() + 60_000,
    });

    const res = await (GET as (req: Request) => Promise<Response>)(
      new Request("http://localhost"),
    );
    expect(res.status).toBe(429);
    expect(vi.mocked(checkRateLimit)).toHaveBeenCalledWith(
      "medication-compliance-summary:user-1",
      30,
      60_000,
    );
    expect(prisma.medication.findMany).not.toHaveBeenCalled();
  });

  it("carries one account-wide figure in meta.aggregate, from applicable medications only", async () => {
    vi.mocked(prisma.medication.findMany).mockResolvedValue([
      medication("med-1"),
      medication("med-2"),
      {
        ...medication("mirror-1"),
        externalSource: "APPLE_HEALTH",
        externalId: "hk-concept-1",
        schedules: [],
      },
    ] as never);

    const res = await (GET as (req: Request) => Promise<Response>)(
      new Request("http://localhost"),
    );
    const body = await res.json();
    const items = body.data as Array<{
      compliance7: { totalExpected: number; missed: number };
      compliance30: { totalExpected: number };
    }>;
    expect(body.meta.aggregate.medicationCount).toBe(2);
    // Summed over the two scheduled medications; the mirror adds nothing.
    expect(body.meta.aggregate.compliance7.totalExpected).toBe(
      items[0].compliance7.totalExpected + items[1].compliance7.totalExpected,
    );
    expect(body.meta.aggregate.compliance30.totalExpected).toBe(
      items[0].compliance30.totalExpected + items[1].compliance30.totalExpected,
    );
    expect(body.meta.aggregate.compliance7.totalExpected).toBeGreaterThan(0);
    expect(body.meta).not.toHaveProperty("days");
  });

  it("answers meta.aggregate null when no medication's adherence applies", async () => {
    vi.mocked(prisma.medication.findMany).mockResolvedValue([] as never);
    const res = await (GET as (req: Request) => Promise<Response>)(
      new Request("http://localhost"),
    );
    const body = await res.json();
    expect(body.meta).toEqual({ aggregate: null });
  });

  it("adds a complianceN block per medication and to the aggregate on ?days=N", async () => {
    vi.mocked(prisma.medication.findMany).mockResolvedValue([
      medication("med-1"),
    ] as never);
    const res = await (GET as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/medications/compliance?days=90"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    const item = body.data[0] as Record<string, { totalExpected: number }>;
    expect(item.compliance90.totalExpected).toBeGreaterThan(
      item.compliance30.totalExpected,
    );
    expect(body.meta.days).toBe(90);
    expect(body.meta.aggregate.compliance90).toEqual(item.compliance90);
  });

  it("refuses a window the ledger does not serve", async () => {
    const res = await (GET as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/medications/compliance?days=45"),
    );
    expect(res.status).toBe(422);
    expect(prisma.medication.findMany).not.toHaveBeenCalled();
  });
});
