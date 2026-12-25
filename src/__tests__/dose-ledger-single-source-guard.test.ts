/**
 * Structural guard: what was due, and what came of it, is built in one place.
 *
 * `reconstructDoseHistory` turns minted bands and intakes into dose rows. The
 * compliance ledger, the dose ledger and the cadence timeline each called it
 * on their own, and only the first left a pause out: after three paused days
 * the card said 100 % while the history and the dashboard counted three missed
 * doses. All of them read `expected-ledger.ts` now. A new caller is a new
 * ledger. Comments are stripped first.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { stripComments, walkSourceFiles } from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

const CALL = /\breconstructDoseHistory\s*\(/;

describe("one dose ledger", () => {
  it("the dose rows are built only there", () => {
    const callers = walkSourceFiles(SRC, { floor: 3000 })
      .filter(
        (file) =>
          !file.startsWith("generated/") &&
          !file.includes("__tests__/") &&
          !/\.test\.tsx?$/.test(file) &&
          file !== "lib/medications/scheduling/dose-history.ts",
      )
      .filter((file) =>
        CALL.test(stripComments(readFileSync(join(SRC, file), "utf8"))),
      )
      .sort();
    expect(callers).toEqual(["lib/medications/scheduling/expected-ledger.ts"]);
  });
});
