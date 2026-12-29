import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * F-5 (mobile security audit, 2026-05-16): two security headers
 * needed to harden against first-visit MITM and against a script that
 * would send what it reads to another host.
 *
 *   - HSTS holds the host and its subdomains to HTTPS for a year. It
 *     carries no `preload`: that enters somebody else's domain on the
 *     browsers' list.
 *   - `connect-src` names no connected service: the browser never
 *     speaks to one.
 *
 * Both checks lock the proxy in place so a future refactor cannot
 * silently regress either one.
 */

vi.mock("@/lib/process-type", () => ({
  shouldRunWeb: () => true,
}));

import { proxy } from "../proxy";

// `NODE_ENV` is a special read-only property on node's `process.env`
// proxy. `vi.stubEnv` knows how to patch it without tripping the
// "only accepts a configurable, writable, and enumerable data
// descriptor" guard that a direct `defineProperty` runs into.
function setNodeEnv(value: "development" | "production") {
  vi.stubEnv("NODE_ENV", value);
}

beforeEach(() => {
  // Default to production so the production-only headers run; individual
  // tests can flip back to development if they care about the dev shape.
  setNodeEnv("production");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function makeRequest(
  pathname: string,
  cookies: Record<string, string> = {},
): NextRequest {
  const cookieHeader = Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  return new NextRequest(`http://localhost${pathname}`, {
    headers: cookieHeader ? { cookie: cookieHeader } : {},
  });
}

describe("proxy.ts HSTS (F-5, 2026-05-16)", () => {
  it("ships in production, without `preload`", () => {
    const res = proxy(makeRequest("/", { healthlog_session: "sess-1" }));
    expect(res.headers.get("strict-transport-security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
  });

  it("does not ship HSTS in development", () => {
    setNodeEnv("development");
    const res = proxy(makeRequest("/", { healthlog_session: "sess-1" }));
    expect(res.headers.get("strict-transport-security")).toBeNull();
  });
});

describe("proxy.ts connect-src", () => {
  // The server speaks to every connected service; a grant for one of them
  // would only be a way out for a script that got onto the page.
  it.each([
    "/",
    "/auth/login",
    "/settings/integrations",
    "/settings/integrations/withings",
    "/api/withings/callback",
    "/api/whoop/callback",
    "/api/strava/callback",
  ])("names no connected service on %s", (path) => {
    const res = proxy(makeRequest(path, { healthlog_session: "sess-1" }));
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toMatch(/connect-src 'self';/);
  });
});
