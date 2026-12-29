/**
 * The GlitchTip forwarder must redact path-segment secrets in `url`.
 *
 * Cutting the query string covers `?secret=…` and
 * `?code=…&state=…`. It does NOT cover a secret carried as a path SEGMENT —
 * `/api/withings/webhook/<secret>`, `/api/whoop/webhook/<secret>` — and those
 * are exactly the shapes `PATH_SECRET_PATHS` exists for. Every other sink (the
 * stdout wide event, the admin app-logs render) already redacts them; GlitchTip
 * was the one gap, and it is the worst one, because the value lands durably in
 * an external incident UI.
 *
 * Asserted on what is sent: the scrub sits in `sendGlitchtipEvent`, the one
 * way out, so it holds for every reporter.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    apiToken: { findUnique: vi.fn(), update: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/auth/audit", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/logging/transports", () => ({ emitIfSampled: vi.fn() }));
vi.mock("@/lib/monitoring-settings", () => ({
  getGlitchtipSettings: vi.fn(async () => ({
    glitchtipEnabled: true,
    glitchtipDsn: "https://key@glitchtip.example/1",
    glitchtipEnvironment: "test",
  })),
}));

const safeFetch = vi.fn(async (_url: string, _init: { body: string }) => ({
  ok: true,
  status: 200,
}));
vi.mock("@/lib/safe-fetch", () => ({
  safeFetch: (url: string, init: { body: string }) => safeFetch(url, init),
}));
vi.mock("@/lib/monitoring/glitchtip-delivery", () => ({
  recordGlitchtipDelivery: vi.fn(async () => {}),
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => ({ get: () => null })),
  cookies: vi.fn(async () => ({
    get: () => undefined,
    set: () => {},
    delete: () => {},
  })),
}));

import { NextRequest } from "next/server";
import { apiHandler } from "../api-handler";

const WEBHOOK_SECRET = "s3cr3t-webhook-path-segment-value";

beforeEach(() => {
  safeFetch.mockClear();
});

function throwingHandler(): (request: NextRequest) => Promise<Response> {
  return apiHandler(async () => {
    throw new Error("boom");
  }) as unknown as (request: NextRequest) => Promise<Response>;
}

async function forwardedPayload(url: string) {
  const GET = throwingHandler();
  await GET(new NextRequest(url, { method: "GET" }));
  // The forwarder is fire-and-forget inside the handler's catch.
  await vi.waitFor(() => expect(safeFetch).toHaveBeenCalledTimes(1));
  // The envelope: its header, the item's header, the event.
  const event = JSON.parse(safeFetch.mock.calls[0][1].body.split("\n")[2]) as {
    request: { url: string };
  };
  return event.request;
}

describe("GlitchTip forwarder — path-segment secret redaction", () => {
  it("does not forward a Withings webhook path secret verbatim", async () => {
    const input = await forwardedPayload(
      `http://localhost/api/withings/webhook/${WEBHOOK_SECRET}`,
    );
    expect(input.url).not.toContain(WEBHOOK_SECRET);
  });

  it("does not forward a WHOOP webhook path secret verbatim", async () => {
    const input = await forwardedPayload(
      `http://localhost/api/whoop/webhook/${WEBHOOK_SECRET}`,
    );
    expect(input.url).not.toContain(WEBHOOK_SECRET);
  });

  it("does not forward a clinician share token verbatim", async () => {
    const shareToken = "hls_abcdef0123456789abcdef0123456789";
    const input = await forwardedPayload(`http://localhost/c/${shareToken}`);
    expect(input.url).not.toContain(shareToken);
  });

  it("does not forward a cycle calendar-feed token verbatim", async () => {
    // Built at run time so no token-shaped literal sits in the source.
    const feedToken = `hlf_${"3c".repeat(24)}`;
    const input = await forwardedPayload(
      `http://localhost/api/cycle/feed/${feedToken}.ics`,
    );
    expect(input.url).not.toContain(feedToken);
    expect(input.url).toContain("/api/cycle/feed/");
  });

  it("still strips the query string", async () => {
    const input = await forwardedPayload(
      "http://localhost/api/auth/oidc/callback?code=abc123&state=xyz789",
    );
    expect(input.url).not.toContain("abc123");
    expect(input.url).not.toContain("xyz789");
  });

  it("leaves an ordinary path readable", async () => {
    const input = await forwardedPayload("http://localhost/api/measurements");
    expect(input.url).toContain("/api/measurements");
  });
});
