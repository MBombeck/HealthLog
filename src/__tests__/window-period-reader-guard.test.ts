/**
 * Structural guard: a window summary of sleep or of a step-like total is read
 * per night or per completed day, never as a mean of rollup buckets.
 *
 * A DAY rollup averages whatever rows a day holds. For sleep that is stage
 * segments and in-bed envelopes, so a window "mean" of sleep came out under an
 * hour; for a step-like total it is pieces of one day's total, and a day still
 * running is part of one. `period-values.ts` names which metrics those are
 * (`periodKindOf`) and reads them (`readPeriodValues`), so every reader that
 * summarises a window through the rollup router either routes those metrics
 * through it in the same file, or is listed below with the reason no sleep or
 * step-like type reaches it. The floor fails the guard if the matcher stops
 * finding the rollup readers at all.
 *
 * Its limit: the matcher asks whether a period reader is named somewhere in
 * the file, not whether the rollup read sits behind `periodKindOf`, and an
 * allowed file is held to its reason only as far as the type lists checked
 * below reach. A caller handing such a file another type is not seen here.
 */
import { describe, expect, it } from "vitest";
import { join } from "node:path";

import { CUMULATIVE_HK_TYPES } from "@/lib/measurements/apple-health-mapping";
import {
  TRAJECTORY_TYPES,
  VITALS_BASELINE_TYPES,
} from "@/lib/insights/derived/registry";
import { MED_TARGET_MAP } from "@/lib/medications/med-target-map";
import { MILESTONE_SALIENT_TYPES } from "@/lib/daily/milestones";
import {
  readSourceText,
  scanSourceMatches,
  stripComments,
} from "./helpers/source-files";

const SRC = join(__dirname, "..");

const ALLOWED: Record<string, string> = {
  "lib/insights/derived/baseline.ts":
    "the day-mean band engine for readings; the coach read places sleep and step-like totals by period before it, and the vitals, trajectory, medication-target and milestone type lists that feed it are checked below; the efficacy and return-to-band callers are not",
  "lib/insights/graded-series.ts":
    "the graded display series; metric-status builds sleep from its nights, while step-like totals still read DAY bucket means here (an open finding of its own)",
  "lib/illness/correlation-read.ts":
    "illness context reads vitals through the rollups and sleep through its own night reconstruction",
};

const PERIOD_READER =
  /\b(?:periodKindOf|readPeriodValues|readNightlySleep|readDailyTotals)\s*\(/;

describe("window readers route sleep and step-like totals by period", () => {
  const matches = scanSourceMatches(
    SRC,
    /\b(?:readBestGranularityRollups|aggregateWmyBuckets)\s*\(/g,
    {
      fileFloor: 1000,
      matchFloor: 5,
      stripComments: true,
      include: (rel) =>
        (rel.startsWith("lib/") || rel.startsWith("app/")) &&
        !rel.includes("__tests__") &&
        rel !== "lib/rollups/measurement-read-wmy.ts",
    },
  );
  const files = [...new Set(matches.map((m) => m.file))].sort();

  it("finds the period reader beside every rollup window read, or a listed reason", () => {
    const unrouted = files.filter((file) => {
      if (file in ALLOWED) return false;
      return !PERIOD_READER.test(
        stripComments(readSourceText(join(SRC, file)), file),
      );
    });
    expect(unrouted).toEqual([]);
  });

  it("lists only files that still read the rollup router", () => {
    for (const file of Object.keys(ALLOWED)) expect(files).toContain(file);
  });

  it("keeps the assistant's window reads on the one window reader", () => {
    expect(files).toContain("lib/analytics/period-values.ts");
    expect(files).toContain("lib/analytics/range-delta.ts");
    // The MCP reads summarise windows through `readWindowSeries` alone.
    expect(files).not.toContain("lib/mcp/rich-reads.ts");
    expect(ALLOWED).not.toHaveProperty("lib/mcp/rich-reads.ts");
  });

  it("feeds the day-mean band engine no sleep or step-like type", () => {
    const fed = [
      ...VITALS_BASELINE_TYPES,
      ...TRAJECTORY_TYPES,
      ...Object.values(MED_TARGET_MAP).flat(),
      ...MILESTONE_SALIENT_TYPES,
    ];
    expect(fed.length).toBeGreaterThan(10);
    const byPeriod = fed.filter(
      (t) => t === "SLEEP_DURATION" || CUMULATIVE_HK_TYPES.has(t),
    );
    expect(byPeriod).toEqual([]);
  });

  it("gives every listed file a reason", () => {
    for (const [file, reason] of Object.entries(ALLOWED)) {
      expect(reason.length, file).toBeGreaterThan(20);
    }
  });
});
