/**
 * GET /api/google-health/connect is a browser navigation, so every refusal
 * goes back to the settings page with a reason the card shows. None of them
 * is a JSON envelope or a 500.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  start: vi.fn(),
  rate: vi.fn(async () => ({ allowed: true })),
}));

vi.mock("@/lib/api-handler", () => ({
  apiHandler: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
  requireAuth: vi.fn(async () => ({ user: { id: "u-1" } })),
}));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: m.rate }));
vi.mock("@/lib/logging/context", () => ({ annotate: vi.fn() }));
vi.mock("@/lib/integrations/oauth-kit/connect-start", async (orig) => ({
  ...(await orig<
    typeof import("@/lib/integrations/oauth-kit/connect-start")
  >()),
  startOAuthConnect: m.start,
}));
vi.mock("@/lib/auth/secure-cookie", () => ({
  shouldEmitSecureCookie: () => true,
}));

import { GET } from "../route";

const req = new NextRequest(
  "https://health.example.test/api/google-health/connect",
);
const call = GET as unknown as (r: NextRequest) => Promise<Response>;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/google-health/connect", () => {
  it("redirects to Google with the state cookie", async () => {
    m.start.mockResolvedValue({
      ok: true,
      authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=n",
      cookie: {
        name: "google_health_oauth_state",
        value: "n",
        maxAgeSeconds: 600,
      },
    });
    const res = await call(req);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toMatch(
      /^https:\/\/accounts\.google\.com\//,
    );
    expect(res.headers.get("set-cookie")).toContain(
      "google_health_oauth_state=n",
    );
  });

  it.each([
    "nocreds",
    "credentials",
    "redirect_uri",
    "redirect_https",
    "connect",
  ])("redirects a %s refusal to the settings page", async (reason) => {
    m.start.mockResolvedValue({ ok: false, reason });
    const res = await call(req);
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/settings/integrations");
    expect(location.searchParams.get("googleHealth")).toBe("error");
    expect(location.searchParams.get("reason")).toBe(reason);
  });

  it("redirects when rate limited", async () => {
    m.rate.mockResolvedValueOnce({ allowed: false });
    const res = await call(req);
    expect(
      new URL(res.headers.get("location")!).searchParams.get("reason"),
    ).toBe("rate_limited");
    expect(m.start).not.toHaveBeenCalled();
  });
});
