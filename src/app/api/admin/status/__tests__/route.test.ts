import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { count: vi.fn() },
    measurement: { count: vi.fn() },
    medication: { count: vi.fn() },
    medicationIntakeEvent: { count: vi.fn() },
    apiToken: { count: vi.fn(), findMany: vi.fn() },
    session: { count: vi.fn() },
    appSettings: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/crypto")>()),
  decrypt: (value: string) => value,
}));

vi.mock("@/lib/telegram-webhook-state", () => ({
  sendOnlyTelegramReasons: vi.fn(),
}));

vi.mock("@/lib/api-handler", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/api-handler")>(
      "@/lib/api-handler",
    );
  return {
    ...actual,
    apiHandler: <T extends (...args: unknown[]) => Promise<Response>>(
      h: T,
    ): T => h,
    requireAdmin: vi.fn(),
  };
});

vi.mock("@/lib/logging/context", () => ({
  annotate: vi.fn(),
  getEvent: vi.fn(() => null),
}));

vi.mock("@/lib/jobs/worker-status", () => ({
  getWorkerStatus: vi.fn(() => ({
    running: true,
    startedAt: new Date(Date.now() - 60_000).toISOString(),
    lastHeartbeat: null,
    lastReminderCheck: null,
    lastWithingsSync: null,
    lastInsightsRun: null,
    jobsProcessed: 0,
    errors: 0,
  })),
}));

const heapMock = vi.hoisted(() => ({
  mb: 792,
  container: 1536 as number | null,
}));
vi.mock("@/lib/support/heap-limit", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/support/heap-limit")
  >("@/lib/support/heap-limit");
  return {
    ...actual,
    heapLimitMb: () => heapMock.mb,
    containerMemoryLimitMb: () => heapMock.container,
  };
});

const geoMock = vi.hoisted(() => ({
  lookup: "online" as "offline" | "online" | "off",
  chosen: false,
  host: "ipwho.is",
}));
vi.mock("@/lib/geo", () => ({
  geoLookupMode: () => geoMock.lookup,
  geoProviderChosen: () => geoMock.chosen,
  resolveGeoProviderHost: () => geoMock.host,
}));

vi.mock("@/lib/jobs/job-failures", () => ({
  JOB_FAILURE_WINDOW_HOURS: 72,
  readFailingQueues: vi.fn(),
}));

vi.mock("@/lib/notifications/gone-registrations", () => ({
  readGoneHolds: vi.fn(),
}));

// v1.4.25 — `/api/admin/status` now reads the legacy-form
import { GET } from "../route";
import { prisma } from "@/lib/db";
import { requireAdmin, HttpError } from "@/lib/api-handler";
import { readFailingQueues } from "@/lib/jobs/job-failures";
import { readGoneHolds } from "@/lib/notifications/gone-registrations";
import { sendOnlyTelegramReasons } from "@/lib/telegram-webhook-state";

const ADMIN_CTX = {
  authMethod: "cookie" as const,
  session: { id: "s1", expiresAt: new Date(Date.now() + 3_600_000) },
  user: {
    id: "admin-1",
    username: "admin",
    role: "ADMIN",
  } as never,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireAdmin).mockResolvedValue(ADMIN_CTX);
  vi.mocked(prisma.user.count).mockResolvedValue(0);
  vi.mocked(prisma.measurement.count).mockResolvedValue(0);
  vi.mocked(prisma.medication.count).mockResolvedValue(0);
  vi.mocked(prisma.medicationIntakeEvent.count).mockResolvedValue(0);
  vi.mocked(prisma.apiToken.count).mockResolvedValue(0);
  vi.mocked(prisma.apiToken.findMany).mockResolvedValue([]);
  vi.mocked(prisma.session.count).mockResolvedValue(0);
  vi.mocked(prisma.appSettings.findUnique).mockResolvedValue(null);
  vi.mocked(sendOnlyTelegramReasons).mockResolvedValue([]);
  vi.mocked(readFailingQueues).mockResolvedValue([]);
  vi.mocked(readGoneHolds).mockResolvedValue([]);
});

describe("GET /api/admin/status (integration health summary)", () => {
  it("rejects non-admin callers with 403", async () => {
    vi.mocked(requireAdmin).mockRejectedValue(
      new HttpError(403, "Admin access required"),
    );
    await expect(GET()).rejects.toThrow("Admin access required");
  });

  it("returns null integration entries when no app settings exist", async () => {
    vi.mocked(prisma.appSettings.findUnique).mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { integrations: Record<string, unknown> };
    };
    expect(body.data.integrations).toEqual({
      umami: null,
      glitchtip: null,
      webPush: null,
      telegram: null,
    });
  });

  it("counts live sessions and tokens and names the running build", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_VERSION", "9.9.9");
    vi.stubEnv("NEXT_PUBLIC_APP_BUILD_SHA", "abc1234");
    try {
      const { data } = (await (await GET()).json()) as {
        data: { version: string; gitCommit: string; buildTime: unknown };
      };
      expect(data).toMatchObject({
        version: "9.9.9",
        gitCommit: "abc1234",
        buildTime: null,
      });
    } finally {
      vi.unstubAllEnvs();
    }
    // Expired rows wait 30 days for the cleanup and are not active.
    const later = { gt: expect.any(Date) };
    expect(prisma.session.count).toHaveBeenCalledWith({
      where: { expiresAt: later },
    });
    expect(prisma.apiToken.count).toHaveBeenCalledWith({
      where: { revoked: false, expiresAt: later },
    });
  });

  it("reports Web Push as set up with keys from the environment", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", "pub");
    vi.stubEnv("VAPID_PRIVATE_KEY", "priv");
    vi.stubEnv("VAPID_SUBJECT", "mailto:push@example.com");
    try {
      const body = (await (await GET()).json()) as {
        data: { integrations: { webPush: unknown } };
      };
      expect(body.data.integrations.webPush).toEqual({ configured: true });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("counts the send-only Telegram channels and names the most frequent reason", async () => {
    vi.mocked(sendOnlyTelegramReasons).mockResolvedValue([
      { reason: "telegram.webhook.tls", count: 2 },
      { reason: "telegram.webhook.notHttps", count: 1 },
    ]);
    const res = await GET();
    const body = (await res.json()) as {
      data: { integrations: { telegram: unknown } };
    };
    expect(body.data.integrations.telegram).toEqual({
      sendOnly: 3,
      reason: "telegram.webhook.tls",
    });
  });

  it("aggregates configured + enabled flags for umami / glitchtip / web-push", async () => {
    vi.mocked(prisma.appSettings.findUnique).mockResolvedValue({
      umamiScriptUrl: "https://x/script.js",
      umamiWebsiteId: "site-1",
      umamiEnabled: true,
      glitchtipDsn: "https://abc@x/123",
      glitchtipEnabled: false,
      webPushVapidPublicKey: "pub",
      webPushVapidPrivateKeyEncrypted: "secret-blob",
      webPushVapidSubject: "mailto:a@b.com",
    } as never);

    const res = await GET();
    const body = (await res.json()) as {
      data: { integrations: Record<string, Record<string, unknown> | null> };
    };
    expect(body.data.integrations.umami).toEqual({
      configured: true,
      enabled: true,
    });
    // glitchtip is configured but the global toggle is off
    expect(body.data.integrations.glitchtip).toEqual({
      configured: true,
      enabled: false,
    });
    expect(body.data.integrations.webPush).toEqual({ configured: true });

    // Regression: encrypted blobs MUST never appear in the response envelope.
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("secret-blob");
    expect(serialized).not.toContain("token-blob");
  });

  it("does not mark webPush configured when only the public key is present", async () => {
    vi.mocked(prisma.appSettings.findUnique).mockResolvedValue({
      webPushVapidPublicKey: "pub",
      webPushVapidPrivateKeyEncrypted: null,
      webPushVapidSubject: null,
    } as never);
    const res = await GET();
    const body = (await res.json()) as {
      data: { integrations: { webPush: unknown } };
    };
    expect(body.data.integrations.webPush).toBeNull();
  });

  it("returns aggregate counts and the worker status block", async () => {
    vi.mocked(prisma.user.count).mockResolvedValue(7);
    vi.mocked(prisma.measurement.count).mockResolvedValue(123);
    vi.mocked(prisma.apiToken.count).mockResolvedValue(2);

    const res = await GET();
    const body = (await res.json()) as {
      data: {
        counts: Record<string, number>;
        worker: { running: boolean; errors?: number };
        database: string;
      };
    };
    expect(body.data.counts).toEqual({
      users: 7,
      measurements: 123,
      medications: 0,
      intakeEvents: 0,
      activeTokens: 2,
      activeSessions: 0,
    });
    expect(body.data.worker.running).toBe(true);
    expect(body.data.worker).not.toHaveProperty("errors");
    expect(body.data.database).toBe("connected");

    // Regression: only NON-revoked tokens are counted as "active".
    const tokenCallArgs = vi.mocked(prisma.apiToken.count).mock.calls[0]?.[0];
    expect(tokenCallArgs?.where).toMatchObject({ revoked: false });
  });

  it("flags a heap limit too small for a long-used account", async () => {
    heapMock.mb = 524;
    const low = (await (await GET()).json()) as {
      data: { memory: { heapLimitMb: number; low: boolean } };
    };
    expect(low.data.memory).toMatchObject({ heapLimitMb: 524, low: true });
    heapMock.mb = 792;
    const enough = (await (await GET()).json()) as {
      data: { memory: { heapLimitMb: number; low: boolean } };
    };
    expect(enough.data.memory).toMatchObject({ heapLimitMb: 792, low: false });
  });

  it("flags a container memory limit below the supported floor", async () => {
    type Memory = {
      containerLimitMb: number | null;
      floorMb: number;
      belowFloor: boolean;
    };
    heapMock.container = 1024;
    const below = (await (await GET()).json()) as { data: { memory: Memory } };
    expect(below.data.memory).toMatchObject({
      containerLimitMb: 1024,
      floorMb: 1536,
      belowFloor: true,
    });
    heapMock.container = 1536;
    const atFloor = (await (await GET()).json()) as {
      data: { memory: Memory };
    };
    expect(atFloor.data.memory.belowFloor).toBe(false);
    // No limit, or none readable: nothing to flag.
    heapMock.container = null;
    const none = (await (await GET()).json()) as { data: { memory: Memory } };
    expect(none.data.memory).toMatchObject({
      containerLimitMb: null,
      belowFloor: false,
    });
    heapMock.container = 1536;
  });

  it("reports named failing queues through failingJobs only", async () => {
    vi.mocked(readFailingQueues).mockResolvedValueOnce([
      {
        queue: "environment-fetch",
        failures: 2,
        lastFailedAt: "2026-07-28T12:00:00.000Z",
        lastError: "upstream unavailable",
      },
    ]);

    const res = await GET();
    const body = (await res.json()) as {
      data: {
        worker: Record<string, unknown>;
        failingJobs: {
          windowHours: number;
          queues: Array<{ queue: string; failures: number }>;
        };
      };
    };

    expect(body.data.worker).not.toHaveProperty("errors");
    expect(body.data.failingJobs).toEqual({
      windowHours: 72,
      queues: [
        expect.objectContaining({
          queue: "environment-fetch",
          failures: 2,
        }),
      ],
    });
  });

  it("lists a push channel whose deletions are held among the failing jobs", async () => {
    vi.mocked(readFailingQueues).mockResolvedValueOnce(null);
    vi.mocked(readGoneHolds).mockResolvedValueOnce([
      {
        channel: "apns",
        count: 50,
        trippedAt: new Date("2026-11-27T10:00:00.000Z"),
        until: new Date("2026-11-28T10:00:00.000Z"),
      },
    ]);

    const res = await GET();
    const body = (await res.json()) as {
      data: {
        failingJobs: {
          queues: Array<{ queue: string; failures: number; lastError: string }>;
        };
      };
    };

    expect(body.data.failingJobs.queues).toEqual([
      expect.objectContaining({
        queue: "push-registration-cleanup:apns",
        failures: 50,
        lastFailedAt: "2026-11-27T10:00:00.000Z",
      }),
    ]);
    expect(body.data.failingJobs.queues[0].lastError).toContain(
      "push configuration",
    );
  });

  it("carries the login-IP geo state the public version route no longer shows", async () => {
    geoMock.lookup = "online";
    geoMock.chosen = true;
    geoMock.host = "ip-api.com";
    const res = await GET();
    const body = (await res.json()) as { data: { geo: unknown } };
    expect(body.data.geo).toEqual({
      lookup: "online",
      providerChosen: true,
      providerHost: "ip-api.com",
    });
  });
});
