/**
 * #2138: a warm-night verdict comes from one read. `isHotNight` and
 * `hotNightDates` (the rule, `src/lib/environment/day-flags.ts`) are called
 * only by `src/lib/environment/hot-nights.ts`, which picks each night's
 * reference; every reader imports from there. A reader that called the rule
 * with an empty or hand-picked reference would judge by another rule than
 * the chip, the Coach and MCP, and no type would stop it.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { scanSourceMatches } from "./helpers/source-files";

const SRC = join(__dirname, "..");
const notATest = (rel: string) => !rel.includes("__tests__/");

describe("warm-night readers", () => {
  it("call the rule only through hot-nights.ts", () => {
    const calls = scanSourceMatches(
      SRC,
      /\b(?:isHotNight|hotNightDates)\s*\(/g,
      {
        fileFloor: 1000,
        matchFloor: 2,
        include: notATest,
        stripComments: true,
      },
    );
    expect([...new Set(calls.map((m) => m.file))].sort()).toEqual([
      "lib/environment/day-flags.ts",
      "lib/environment/hot-nights.ts",
    ]);
  });

  it("finds the readers it guards", () => {
    const readers = scanSourceMatches(
      SRC,
      /from "@\/lib\/environment\/hot-nights"/g,
      { fileFloor: 1000, matchFloor: 2, include: notATest },
    );
    expect(readers.map((m) => m.file).sort()).toEqual([
      "app/api/environment/route.ts",
      "lib/ai/coach/tools/environment-read.ts",
      "lib/environment/day-weather.ts",
    ]);
  });
});
