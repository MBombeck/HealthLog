/**
 * The warm night has one verdict (#2138): a night is judged against the
 * earlier stored nights at its place, which only `hotNightDates` over a run of
 * stored nights can do. A caller that hands `isHotNight` a single minimum gets
 * the old absolute rule and disagrees with the chip, the Coach and the day
 * view. So `isHotNight(` is called only inside `day-flags.ts`, and a reader
 * maps its rows through `storedNightOf` from `hot-nights.ts`.
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder } from "@/__tests__/helpers/source-files";

const OWNER = "lib/environment/day-flags.ts";

describe("warm night, one verdict", () => {
  const files = readSourceFolder("src", {
    floor: 3000,
    include: (rel) =>
      !rel.startsWith("generated/") &&
      !rel.includes("__tests__") &&
      !/\.test\.tsx?$/.test(rel),
  }).map(([rel, text]) => ({ rel, text }));

  it("calls isHotNight only inside day-flags.ts", () => {
    const owner = files.find((f) => f.rel === OWNER);
    // The matcher finds the definition's own call site, so it cannot pass by
    // matching nothing.
    expect(owner?.text).toMatch(/\bisHotNight\s*\(/);
    const callers = files
      .filter((f) => f.rel !== OWNER && /\bisHotNight\s*\(/.test(f.text))
      .map((f) => f.rel);
    expect(callers).toEqual([]);
  });

  it("maps stored rows to nights in one place", () => {
    const readers = files
      .filter((f) => /\bhotNightDates\s*\(/.test(f.text) && f.rel !== OWNER)
      .map((f) => ({
        rel: f.rel,
        mapped: /\bstoredNightOf\b/.test(f.text),
      }));
    expect(readers.length).toBeGreaterThan(0);
    expect(readers.filter((r) => !r.mapped)).toEqual([]);
  });
});
