/**
 * The snapshot read serves the briefing as it stands today, for every
 * client: the dashboard, the RSC prefetch, iOS and the digest all read
 * through `readDashboardSnapshotCached`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionUser } from "@/lib/auth/session-user";
import {
  AI_AVAILABLE,
  aiUnavailable,
} from "@/__tests__/helpers/ai-capability-fixtures";
import { sealInsightsCachedText } from "@/lib/insights/cached-text-cipher";
import { eventStorage } from "@/lib/logging/context";
import { WideEventBuilder } from "@/lib/logging/event-builder";

// The cached payload is sealed at rest, so seeding it needs a key.
vi.stubEnv("ENCRYPTION_KEY", "c".repeat(64));

const BRIEFING = {
  paragraph: "Your pulse is well above its usual level today.",
  signalsOfDay: [
    {
      sourceMetric: "pulse",
      tone: "watch",
      headline: "Pulse is up today",
      nudge: "Take it easy this evening.",
      delta: "+33.72 bpm vs your 30-day average",
    },
    {
      sourceMetric: "sleep",
      tone: "info",
      headline: "Shorter night",
      nudge: "An earlier night would suit it.",
      delta: null,
    },
  ],
  keyFindings: [],
};

const body = (pulseLastSeen: string) => ({
  tiles: {
    lastSeenByType: { PULSE: { lastSeenAt: pulseLastSeen, daysAgo: 0 } },
  },
  briefing: BRIEFING,
  briefingMemory: null,
  briefingState: "ready",
  // Stamped this morning, as every warm stamps the row.
  briefingUpdatedAt: "2026-10-05T02:30:00.000Z",
  briefingStale: false,
  briefingAi: null,
});
let current = body("2026-10-04T06:50:00.000Z");
const buildDashboardSnapshot = vi.fn(async () => current);

// The cached briefing text is read off its own row, not the session user.
const cacheRow = vi.hoisted(() => ({
  current: null as { insightsCachedTextEncrypted: Uint8Array | null } | null,
}));
// The account's HRV measure is one indexed read; its rule has its own tests.
vi.mock("@/lib/measurements/hrv-measure-read", () => ({
  readPrimaryHrvMeasure: vi.fn(async () => "HRV_RMSSD"),
}));
vi.mock("@/lib/db", () => ({
  prisma: { user: { findUnique: async () => cacheRow.current } },
}));
vi.mock("@/lib/dashboard/snapshot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/dashboard/snapshot")>()),
  buildDashboardSnapshot: () => buildDashboardSnapshot(),
}));
vi.mock("@/lib/i18n/server-locale", () => ({
  resolveServerLocale: async () => "en",
}));
const capability = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/ai/capabilities/gate", () => ({
  aiCapabilityToServe: async () => capability.current,
}));
const requestTodayBriefingWarm = vi.hoisted(() =>
  vi.fn(async (_input: unknown) => undefined),
);
vi.mock("@/lib/daily/briefing-today-warm", () => ({
  requestTodayBriefingWarm,
}));

const { readDashboardSnapshotCached } = await import("../snapshot-read");
const { __resetAllCachesForTests } = await import("@/lib/cache/server-cache");

/** 2026-10-05 21:00 in Berlin. */
const NOW = new Date("2026-10-05T19:00:00.000Z");

function user(generatedAt: string | null): SessionUser {
  cacheRow.current = {
    insightsCachedTextEncrypted: sealInsightsCachedText(
      JSON.stringify({
        dailyBriefing: BRIEFING,
        ...(generatedAt ? { briefingGeneratedAt: generatedAt } : {}),
      }),
    ),
  };
  return {
    id: "user-briefing-today",
    locale: "en",
    timezone: "Europe/Berlin",
  } as unknown as SessionUser;
}

beforeEach(() => {
  capability.current = AI_AVAILABLE;
  requestTodayBriefingWarm.mockClear();
  __resetAllCachesForTests();
  current = body("2026-10-04T06:50:00.000Z");
});

describe("readDashboardSnapshotCached — the briefing's own day", () => {
  it("does not serve yesterday's text that a warm only re-stamped", async () => {
    const { body: read } = await readDashboardSnapshotCached(
      user("2026-10-04T02:30:00.000Z"),
      undefined,
      { now: NOW },
    );
    expect(read.briefing).toBeNull();
    expect(read.briefingState).toBe("preparing");
  });

  it("does not serve a payload with no generation moment", async () => {
    const { body: read } = await readDashboardSnapshotCached(
      user(null),
      undefined,
      { now: NOW },
    );
    expect(read.briefing).toBeNull();
  });

  it("drops a pulse signal last measured yesterday and keeps the rest", async () => {
    const { body: read } = await readDashboardSnapshotCached(
      user("2026-10-05T02:30:00.000Z"),
      undefined,
      { now: NOW },
    );
    expect(read.briefing?.signalsOfDay?.map((s) => s.sourceMetric)).toEqual([
      "sleep",
    ]);
    expect(read.briefingState).toBe("ready");
  });

  it("serves today's pulse signal with its delta at display precision", async () => {
    current = body("2026-10-05T06:50:00.000Z");
    const { body: read } = await readDashboardSnapshotCached(
      user("2026-10-05T02:30:00.000Z"),
      undefined,
      { now: NOW },
    );
    expect(read.briefing?.signalsOfDay?.[0]?.delta).toBe(
      "+34 bpm vs your 30-day average",
    );
  });
});

describe("readDashboardSnapshotCached — asking for today's briefing", () => {
  it("hands the read's view of the day to the today warm", async () => {
    await readDashboardSnapshotCached(
      user("2026-10-04T02:30:00.000Z"),
      undefined,
      {
        now: NOW,
      },
    );
    expect(requestTodayBriefingWarm).toHaveBeenCalledTimes(1);
    const arg = requestTodayBriefingWarm.mock.calls[0][0] as {
      generatedAt: string;
      timezone: string;
      now: Date;
      lastSeenAt: (type: string) => string | null;
    };
    expect(arg.generatedAt).toBe("2026-10-04T02:30:00.000Z");
    expect(arg.timezone).toBe("Europe/Berlin");
    expect(arg.now).toBe(NOW);
    expect(arg.lastSeenAt("PULSE")).toBe("2026-10-04T06:50:00.000Z");
  });

  it("asks for nothing on a delegate's read, and still shows the briefing", async () => {
    const read = (origin: "delegate" | "guardian") => {
      const event = new WideEventBuilder();
      event.setAuth({
        user_id: "actor",
        user_role: "USER",
        auth_method: "session",
      });
      event.setProviderWorkAuthority({
        origin,
        recordUserId: "user-briefing-today",
        actorUserId: "actor",
        grantId: "grant-1",
      });
      return eventStorage.run(event, () =>
        readDashboardSnapshotCached(
          user("2026-10-05T02:30:00.000Z"),
          undefined,
          { now: NOW },
        ),
      );
    };
    const { body: shown } = await read("delegate");
    expect(shown.briefing).not.toBeNull();
    expect(requestTodayBriefingWarm).not.toHaveBeenCalled();

    // A guardian stands in for the profile, so the profile's day is asked for.
    await read("guardian");
    expect(requestTodayBriefingWarm).toHaveBeenCalledTimes(1);
  });

  it("asks for nothing while the briefing capability is unavailable", async () => {
    capability.current = aiUnavailable("consent_required");
    await readDashboardSnapshotCached(user(null), undefined, { now: NOW });
    expect(requestTodayBriefingWarm).not.toHaveBeenCalled();
  });
});
