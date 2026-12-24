/**
 * A write that changes an input of a server-cached cell clears that cell
 * (`src/lib/cache/server-cache.ts`). These writes did not: the client
 * refetched right after the save and got the body from before it back, for up
 * to eleven minutes.
 *
 * The list is the sites that were found missing, not a proof that no other
 * is; `measurement-write-tail-guard.test.ts` covers the measurement writes.
 */
import { describe, expect, it } from "vitest";

import { readSource } from "./helpers/source-files";

const SITES: Array<[file: string, helper: string, calls: number]> = [
  ["app/api/auth/me/diabetes/route.ts", "invalidateUserProfile", 1],
  [
    "app/api/medications/categories/[key]/route.ts",
    "invalidateUserMedications",
    2,
  ],
  ["app/api/mood/tags/custom/[key]/route.ts", "invalidateUserMood", 2],
  [
    "app/api/illness/episodes/[id]/day-logs/route.ts",
    "invalidateUserHealthContext",
    1,
  ],
  [
    "app/api/environment/preferences/route.ts",
    "invalidateUserHealthContext",
    1,
  ],
  ["app/api/dawarich/disconnect/route.ts", "invalidateUserHealthContext", 1],
  ["lib/environment/service.ts", "invalidateUserHealthContext", 2],
  ["lib/environment/air-quality-history.ts", "invalidateUserHealthContext", 1],
  ["lib/dawarich/sync.ts", "invalidateUserHealthContext", 1],
];

describe("writes that feed a cached cell clear it", () => {
  it.each(SITES)("%s calls %s", (file, helper, calls) => {
    const source = readSource(`src/${file}`, helper);
    const found = source.split(`${helper}(`).length - 1;
    expect(found).toBeGreaterThan(0);
    expect(found).toBe(calls);
  });
});
