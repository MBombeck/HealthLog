/**
 * Every route a phone sends batches to answers a busy database so that the
 * phone sends the batch again (`writeFailureKind`, `@/lib/prisma-errors`).
 *
 * `tests/integration/phone-batch-transient-failure.test.ts` proves it against
 * a held lock, a deadlock and a refused row, for each case of
 * `phone-batch-cases.ts`. This guard holds that list to the routes that
 * exist: a route behind the ingest admission gate, or a `batch` / `bulk`
 * route that writes, without a case there fails here. A route no phone sends
 * to is listed below with its reason.
 */
import { describe, expect, it } from "vitest";

import { readSourceText, walkSourceFiles } from "./helpers/source-files";

const CASES = "tests/integration/phone-batch-cases.ts";

const NOT_A_PHONE_SYNC: Record<string, string> = {
  "/api/documents/inbound/bulk": "a selection made in the web app",
};

const SYNC_PATH = /\/(?:[\w-]+-)?(?:batch|bulk)$/;

const routes = walkSourceFiles("src/app/api", { floor: 400 })
  .filter((file) => file.endsWith("/route.ts"))
  .map((file) => ({
    route: `/api/${file.replace(/\/route\.ts$/, "")}`,
    code: readSourceText(`src/app/api/${file}`),
  }));

const phoneRoutes = routes
  .filter(
    ({ route, code }) =>
      /\bwithIngestAdmission\(/.test(code) ||
      (SYNC_PATH.test(route) && /export const (?:POST|PUT|PATCH)\b/.test(code)),
  )
  .map(({ route }) => route);

describe("a phone's batch route says when to send again", () => {
  const cases = readSourceText(CASES);
  const covered = new Set(
    [...cases.matchAll(/route: "(\/api\/[^"]+)"/g)].map((m) => m[1]!),
  );

  it("finds the routes", () => {
    expect(phoneRoutes.length).toBeGreaterThanOrEqual(11);
    expect(phoneRoutes).toContain("/api/medications/intake/bulk");
    expect(phoneRoutes).toContain("/api/health-connect/batch");
  });

  it("covers each with a case that fails its writes", () => {
    const missing = phoneRoutes.filter(
      (route) => !covered.has(route) && !(route in NOT_A_PHONE_SYNC),
    );
    expect(
      missing,
      `add a case to ${CASES}: what does the route answer when a write runs into a lock, and does every shipped app send that again?`,
    ).toEqual([]);
  });

  it("lists no exception that is gone or covered", () => {
    for (const route of Object.keys(NOT_A_PHONE_SYNC)) {
      expect(phoneRoutes).toContain(route);
      expect(covered.has(route)).toBe(false);
    }
  });
});
