/**
 * The shared refusal builders, run: each answers the shape an app takes for
 * HealthLog's own refusal (see `refusal-shape-guard.test.ts`, which holds the
 * hand-built ones to it and names these files as proven here).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { z } from "zod/v4";

const process_ = vi.hoisted(() => ({ web: true }));
vi.mock("@/lib/process-type", () => ({ shouldRunWeb: () => process_.web }));

import {
  apiError,
  apiValidationError,
  returnAllZodIssues,
  withErrorEnvelopeDefaults,
} from "@/lib/api-response";
import { bypassRouteRefusal } from "@/lib/http/proxy-bypass-routes";
import { RETIRED_ROUTES } from "@/lib/http/retired-routes";
import { proxy } from "@/proxy";

/** The rule the apps apply, spelled the way they spell it. */
async function isOwnRefusal(response: Response): Promise<boolean> {
  let body: unknown;
  try {
    body = JSON.parse(await response.text());
  } catch {
    return false;
  }
  return (
    typeof body === "object" &&
    body !== null &&
    !Array.isArray(body) &&
    "data" in body &&
    body.data === null &&
    "error" in body &&
    typeof body.error === "string"
  );
}

const request = (path: string, method = "GET", headers?: HeadersInit) =>
  new NextRequest(`http://localhost${path}`, { method, headers });

afterEach(() => {
  process_.web = true;
  vi.unstubAllEnvs();
});

describe("the shared refusal builders", () => {
  it.each([401, 403, 404, 410, 422])("apiError, %i", async (status) => {
    const plain = apiError("No", status);
    expect(plain.status).toBe(status);
    expect(await isOwnRefusal(plain)).toBe(true);
    const completed = await withErrorEnvelopeDefaults(
      apiError("No", status, { errorCode: "x.y", headers: { "X-A": "1" } }),
      "req-1",
    );
    expect(completed.status).toBe(status);
    expect(await isOwnRefusal(completed)).toBe(true);
  });

  it("the two validation refusals", async () => {
    const parsed = z.object({ a: z.string() }).safeParse({});
    expect(await isOwnRefusal(returnAllZodIssues(parsed.error!))).toBe(true);
    expect(await isOwnRefusal(apiValidationError("No", []))).toBe(true);
  });

  it("the proxy: a demo write, a retired path, a server action, a wrong verb, a worker", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("DEMO_MODE", "true");
    const demo = proxy(request("/api/measurements", "POST"));
    expect(demo.status).toBe(403);
    expect(await isOwnRefusal(demo)).toBe(true);
    vi.unstubAllEnvs();

    expect(RETIRED_ROUTES.length).toBeGreaterThan(0);
    for (const { path } of RETIRED_ROUTES) {
      const gone = proxy(request(path.replace(/\{[^}]+\}/g, "x")));
      expect(gone.status, path).toBe(410);
      expect(await isOwnRefusal(gone), path).toBe(true);
    }

    const action = proxy(request("/", "POST", { "next-action": "x" }));
    expect(action.status).toBe(404);
    expect(await isOwnRefusal(action)).toBe(true);

    const verb = proxy(request("/api/notifications/action/x"));
    expect(verb.status).toBe(405);
    expect(await isOwnRefusal(verb)).toBe(true);

    process_.web = false;
    const worker = proxy(request("/api/measurements"));
    expect(worker.status).toBe(503);
    expect(await isOwnRefusal(worker)).toBe(true);
  });

  it("the routes that bypass the proxy: a demo write", async () => {
    vi.stubEnv("DEMO_MODE", "true");
    const demo = bypassRouteRefusal("POST");
    expect(demo?.status).toBe(403);
    expect(await isOwnRefusal(demo!)).toBe(true);
  });

  it("does not take a proxy's page or a half envelope for one", async () => {
    for (const body of ["<html></html>", "null", "[]", '{"error":"No"}']) {
      expect(await isOwnRefusal(new Response(body))).toBe(false);
    }
  });
});
