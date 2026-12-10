import { describe, expect, it } from "vitest";

import { readSource, readSourceFolder } from "@/__tests__/helpers/source-files";

import { FAILED_AUTH_ACTIONS } from "@/lib/auth/audit-families";

import { isFailedAuthAction } from "../_shared";
import { buildAuditLogQueryParams } from "../login-overview-section";

/**
 * A refused credential reads as failed on every admin surface.
 *
 * The login overview table and the recent-activity card each compared the
 * action against `auth.login.failed` alone, so a refused Bearer token
 * (`auth.bearer.failure`) was drawn with the success tick while the CSV
 * export of the same row said "Failed". One predicate now decides for all
 * three, and the sweep below keeps a new failure action from being missed.
 *
 * The "Failed only" pill asked the server for `action=auth.login.failed`, so
 * the same refused Bearer token that now read as failed in the table was
 * missing from the failed view. The pill sends `outcome=failed`, and the
 * route filters by the list the predicate reads.
 */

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
    const files = readSourceFolder("src", {
      floor: 1000,
      include: (rel) =>
        !rel.startsWith("generated/") &&
        !rel.includes("__tests__/") &&
        !/\.test\.tsx?$/.test(rel),
    });
    for (const [, text] of files) {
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
    for (const name of ["login-overview-row.tsx", "recent-audit-preview.tsx"]) {
      const text = readSource(
        `src/components/admin/${name}`,
        "isFailedAuthAction",
      );
      expect(text, name).toContain("isFailedAuthAction(entry.action)");
      expect(text, name).not.toMatch(/entry\.action === "auth\.[a-z_.]+"/);
    }
  });

  it("is the list the Failed only filter asks the server for", () => {
    const params = buildAuditLogQueryParams({
      page: 1,
      perPage: 50,
      actor: "",
      actionFilter: "",
      target: "",
      range: "all",
      failedOnly: true,
    });
    expect(params.get("outcome")).toBe("failed");
    expect(params.has("action")).toBe(false);

    const section = readSource(
      "src/components/admin/login-overview-section.tsx",
      "buildAuditLogQueryParams",
    );
    expect(section).not.toMatch(/"auth\.[a-z_.]+\.(?:failed|failure)"/);

    const route = readSource(
      "src/app/api/admin/audit-log/route.ts",
      "FAILED_AUTH_ACTIONS",
    );
    expect(route).toContain("action: { in: [...FAILED_AUTH_ACTIONS] }");
    for (const action of FAILED_AUTH_ACTIONS) {
      expect(isFailedAuthAction(action), action).toBe(true);
    }
  });
});
