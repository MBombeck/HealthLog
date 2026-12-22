/**
 * Structural guard: the briefing gate lives once. The reply's parse and the
 * number check, with their corrective retries, are `briefing-gate.ts`; the
 * on-demand and the background generation both call it. Two copies of the
 * gate used to drift (only the background one repaired a reply's shape), so
 * "Re-run analysis" refused a reply the nightly run would have repaired.
 *
 * The paragraph re-roll keeps its own number check over a single paragraph
 * it reads off its reply; it is the one listed exception.
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder, stripComments } from "./helpers/source-files";

const SOURCES = readSourceFolder("src", {
  floor: 3000,
  include: (rel) =>
    !rel.startsWith("generated/") &&
    !rel.includes("__tests__") &&
    !rel.endsWith(".test.ts") &&
    !rel.endsWith(".test.tsx"),
});

function callers(name: string): string[] {
  const call = new RegExp(`\\b${name}\\s*\\(`);
  const definition = new RegExp(`function\\s+${name}\\s*\\(`);
  return SOURCES.filter(([rel, text]) => {
    const code = stripComments(text, rel).replace(definition, "");
    return call.test(code);
  })
    .map(([rel]) => rel)
    .sort();
}

describe("briefing gate single home", () => {
  it("parses a briefing reply in the gate alone", () => {
    expect(callers("parseInsightReply")).toEqual([
      "lib/insights/briefing-gate.ts",
    ]);
  });

  it("checks briefing numbers in the gate and the paragraph re-roll alone", () => {
    expect(callers("findUngroundedBriefingNumbers")).toEqual([
      "lib/insights/briefing-gate.ts",
      "lib/insights/comprehensive-support.ts",
    ]);
  });

  it("is called by both generation paths", () => {
    for (const name of ["parseOrRepairBriefingReply", "groundBriefingReply"]) {
      expect(callers(name), name).toEqual([
        "lib/insights/briefing-request/generate.ts",
        "lib/insights/comprehensive-steps.ts",
      ]);
    }
  });
});
