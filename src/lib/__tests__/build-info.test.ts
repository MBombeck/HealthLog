import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { scanSourceMatches } from "@/__tests__/helpers/source-files";

vi.mock("@/lib/api-handler", () => ({
  apiHandler: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
}));
vi.mock("@/lib/geo", () => ({
  offlineGeoReady: () => false,
  resolveGeoProviderHost: () => "ipwho.is",
}));

import { GET } from "@/app/api/version/route";
import { getDeployContext, resetLoggingConfig } from "@/lib/logging/config";

const STAMPS = [
  "NEXT_PUBLIC_APP_BUILD_SHA",
  "NEXT_PUBLIC_APP_VERSION",
  "SOURCE_COMMIT",
  "GIT_COMMIT",
  "COMMIT_SHA",
] as const;

beforeEach(() => {
  for (const k of STAMPS) vi.stubEnv(k, "");
  resetLoggingConfig();
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetLoggingConfig();
});

async function versionRoute(): Promise<{ version: string; buildSha: string }> {
  const res = await (GET as unknown as () => Promise<Response>)();
  return (await res.json()).data;
}

describe("build provenance", () => {
  it("names the image's commit in every wide event, not the deploy tool's", async () => {
    // Coolify sets SOURCE_COMMIT to the compose repository's head.
    vi.stubEnv("SOURCE_COMMIT", "4388999732c2");
    vi.stubEnv("GIT_COMMIT", "deadbeef0000");
    vi.stubEnv("COMMIT_SHA", "feedface0000");
    vi.stubEnv("NEXT_PUBLIC_APP_BUILD_SHA", "03a696589b9d");
    vi.stubEnv("NEXT_PUBLIC_APP_VERSION", "1.50.2");

    const route = await versionRoute();
    const deploy = getDeployContext();
    expect(route.buildSha).toBe("03a696589b9d");
    expect(deploy?.commit_hash).toBe(route.buildSha);
    expect(deploy?.version).toBe(route.version);
  });

  it("leaves the commit empty outside an image instead of borrowing one", () => {
    vi.stubEnv("SOURCE_COMMIT", "4388999732c2");
    expect(getDeployContext()?.commit_hash).toBeUndefined();
    expect(getDeployContext()?.version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("reads the version through the literal next.config inlines", () => {
    // vitest inlines nothing, so only the source can show that the build
    // replaces this read with the package.json version, the value the PWA
    // shell compares /api/version against.
    const source = readFileSync(
      join(process.cwd(), "src/lib/build-info.ts"),
      "utf8",
    );
    expect(source).toMatch(
      /: process\.env\.NEXT_PUBLIC_APP_VERSION\?\.trim\(\)/,
    );
    const config = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");
    expect(config).toMatch(/NEXT_PUBLIC_APP_VERSION: PKG_VERSION/);
  });

  it("reads the provenance stamps in build-info.ts alone", () => {
    const matches = scanSourceMatches(
      join(process.cwd(), "src"),
      /\benv\.(?:NEXT_PUBLIC_APP_BUILD_SHA|NEXT_PUBLIC_APP_BUILT_AT|SOURCE_COMMIT|GIT_COMMIT|COMMIT_SHA|BUILD_TIMESTAMP|npm_package_version)\b|NEXT_PUBLIC_APP_VERSION\?\.trim\(\)/g,
      {
        fileFloor: 3000,
        // build-info.ts's own three reads keep the scan from passing empty.
        matchFloor: 3,
        stripComments: true,
        include: (rel) =>
          !rel.startsWith("generated/") &&
          !rel.includes("__tests__") &&
          !/\.test\.tsx?$/.test(rel),
      },
    );
    const elsewhere = matches
      .filter((m) => m.file !== "lib/build-info.ts")
      .map((m) => `${m.file}:${m.line} ${m.text}`);
    expect(elsewhere).toEqual([]);
  });
});
