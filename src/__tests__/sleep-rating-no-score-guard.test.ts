/**
 * The person's own night rating (`SLEEP_QUALITY_SELF`) is felt, not
 * measured, and feeds no score: not the sleep score, not readiness, not the
 * health score, not a signal the scores are built from. Its value lies in
 * the gap between felt and measured, which a score would hide. This guard
 * walks every module a score is computed in and fails when one names the
 * type.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { readSourceText, walkSourceFiles } from "./helpers/source-files";

const ROOT = join(__dirname, "..", "lib");
const SCORE_DIRS = ["scores", "score-config", "insights/derived", "signals"];

describe("sleep rating feeds no score", () => {
  const files = SCORE_DIRS.flatMap((dir) =>
    walkSourceFiles(join(ROOT, dir), { floor: 2 })
      .filter((rel) => !rel.includes("__tests__"))
      .map((rel) => join(ROOT, dir, rel)),
  );

  it("walks the score modules", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it("no score module names SLEEP_QUALITY_SELF", () => {
    const offenders = files.filter((f) =>
      readSourceText(f).includes("SLEEP_QUALITY_SELF"),
    );
    expect(offenders).toEqual([]);
  });
});
