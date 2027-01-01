/**
 * The read-only key never leaves over plain http to a public address; a host
 * the operator listed with its exact `http://` origin stays usable.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { probe, update } = vi.hoisted(() => ({
  probe: vi.fn(),
  update: vi.fn(),
}));

vi.mock("@/lib/api-handler", () => ({
  apiHandler: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
  requireAuth: vi.fn(async () => ({ user: { id: "u1" } })),
}));
vi.mock("@/lib/db", () => ({ prisma: { user: { update } } }));
vi.mock("@/lib/logging/context", () => ({
  annotate: vi.fn(),
  getEvent: () => null,
}));
vi.mock("@/lib/auth/audit", () => ({ auditLog: vi.fn() }));
vi.mock("@/lib/crypto", () => ({ encrypt: (s: string) => `enc:${s}` }));
vi.mock("@/lib/integrations/status", () => ({ markReconnected: vi.fn() }));
vi.mock("@/lib/jobs/boss-ready", () => ({ enqueueWhenBossReady: vi.fn() }));
vi.mock("@/lib/modules/gate", () => ({
  requireModuleEnabled: vi.fn(async () => ({ enabled: true })),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
  rateLimitHeaders: () => ({}),
}));
vi.mock("@/lib/tz/resolver", () => ({
  resolveUserTimezone: vi.fn(async () => "Europe/Berlin"),
}));
vi.mock("@/lib/sparkyfitness/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sparkyfitness/client")>()),
  probeSparkyFitness: probe,
}));

import { POST } from "../route";

const connect = (url: string) =>
  POST(
    new NextRequest("http://localhost/api/sparkyfitness/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url, apiKey: "read-only-key" }),
    }),
  );

describe("POST /api/sparkyfitness/connect", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("SPARKYFITNESS_PRIVATE_ORIGINS", "http://10.20.30.40:8080");
  });

  it("refuses a public address over plain http before anything is sent", async () => {
    const res = await connect("http://food.example.com");
    expect(res.status).toBe(422);
    expect((await res.json()).meta.errorCode).toBe(
      "sparkyfitness.https_required",
    );
    expect(probe).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it.each(["https://food.example.com", "http://10.20.30.40:8080"])(
    "connects %s",
    async (url) => {
      expect((await connect(url)).status).toBe(200);
      expect(probe).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledTimes(1);
    },
  );
});
