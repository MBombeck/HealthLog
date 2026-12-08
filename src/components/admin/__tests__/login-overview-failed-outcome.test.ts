import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { isFailedAuthAction } from "../_shared";

/**
 * A refused credential reads as failed on every admin surface.
 *
 * The login overview table and the recent-activity card each compared the
 * action against `auth.login.failed` alone, so a refused Bearer token
 * (`auth.bearer.failure`) was drawn with the success tick while the CSV
 * export of the same row said "Failed". One predicate now decides for all
 * three, and the sweep below keeps a new failure action from being missed.
 */

const SRC = join(process.cwd(), "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "generated" || name === "__tests__") return [];
      return sourceFiles(path);
    }
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("isFailedAuthAction", () => {
  it("marks a refused Bearer token as failed", () => {
    expect(isFailedAuthAction("auth.bearer.failure")).toBe(true);
  });

  it("marks the other refusals as failed", () => {
    expect(isFailedAuthAction("auth.login.failed")).toBe(true);
    expect(isFailedAuthAction("auth.mfa.failed")).toBe(true);
    expect(isFailedAuthAction("auth.token.refresh.failed")).toBe(true);
    expect(isFailedAuthAction("auth.refresh.reuse")).toBe(true);
    expect(isFailedAuthAction("auth.stepup.mint.failed")).toBe(true);
  });

  it("leaves successful sign-ins alone", () => {
    expect(isFailedAuthAction("auth.login.password")).toBe(false);
    expect(isFailedAuthAction("auth.login.passkey")).toBe(false);
    expect(isFailedAuthAction("auth.token.refresh")).toBe(false);
    expect(isFailedAuthAction("auth.bearer.success")).toBe(false);
  });

  it("covers every auth failure action the server writes", () => {
    const written = new Set<string>();
    for (const file of sourceFiles(SRC)) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(
        /auditLog\(\s*"(auth\.[a-z_.]+\.(?:failed|failure))"/g,
      )) {
        written.add(match[1]);
      }
    }
    // The sweep must find something, or it proves nothing.
    expect(written.size).toBeGreaterThan(0);
    expect(written).toContain("auth.bearer.failure");
    for (const action of written) {
      expect(isFailedAuthAction(action), action).toBe(true);
    }
  });

  it("is the only test the admin rows use to mark a failure", () => {
    for (const name of [
      "login-overview-section.tsx",
      "recent-audit-preview.tsx",
    ]) {
      const text = readFileSync(join(SRC, "components/admin", name), "utf8");
      expect(text, name).toContain("isFailedAuthAction(entry.action)");
      expect(text, name).not.toMatch(/entry\.action === "auth\.[a-z_.]+"/);
    }
  });
});
