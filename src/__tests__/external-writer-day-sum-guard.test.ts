/**
 * Summed day totals keep one EXTERNAL access token per hour (#1940).
 *
 * Two bridges sending one day's steps through two tokens are two writers of
 * one total. The rule lives in one place, `oneExternalWriterPerHourSql` in
 * `src/lib/analytics/source-rank-sql.ts` (its in-memory twin is
 * `keepOneExternalWriterPerHour`, which `pickCanonicalSourceRows` runs first).
 * Raw rows reach the in-memory pick only with `ingestTokenId`, because
 * `SourcePickerRow` requires it: a reader that forgets to select it does not
 * compile.
 *
 * What the compiler cannot see is SQL. This guard freezes it: every file
 * whose SQL reads `measurements` and adds values up (`SUM(`) either applies the pick or is listed below with the
 * reason it does not need one. A new reader that sums across tokens fails
 * here until it routes through the pick or a reviewer accepts its reason.
 *
 * The matchers must find something: an empty match set fails, so a guard
 * that matches nothing cannot pass.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSource,
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

/** Reads that add up `measurements` values but never a summed day type. */
const EXEMPT: Record<string, string> = {
  "lib/targets/glucose-read.ts": "glucose only, a spot type",
  "lib/sleep/night-overlays.ts":
    "sleep stages, picked per night by the sleep writer",
  "lib/measurements/list/sleep-nights.ts":
    "sleep stages, picked per night by the sleep writer",
  "lib/gamification/achievements-result.ts":
    "weight, blood pressure and pulse only",
  "lib/dashboard/summary-reads.ts":
    "sums rollup counts and reads single latest values",
  "lib/measurements/dense-series-read.ts":
    "means of dense spot types, never a day sum",
  "lib/export/pre-restore-copy.ts":
    "sums write stamps to tell a changed account, never values",
  "lib/doctor-report/dense-buckets.ts":
    "pulse, HRV, SpO2 and glucose buckets, never a day sum",
};

/** `prisma.measurement.groupBy` sums that are not day totals. */
const GROUP_BY_EXEMPT: Record<string, string> = {
  "lib/insights/stress-score.ts": "HRV mean, not a day sum",
};

function sourceFiles(): string[] {
  return walkSourceFiles(SRC, { floor: 3000 })
    .filter((p) => !p.startsWith("generated/"))
    .filter((p) => !p.includes("__tests__"))
    .filter((p) => !p.endsWith(".test.ts") && !p.endsWith(".test.tsx"))
    .sort();
}

function code(rel: string): string {
  return stripComments(readSourceText(join(SRC, rel)));
}

const READS_MEASUREMENTS = /\bFROM\s+"?measurements"?(\s|$)/;
const SUMS = /\bSUM\(/;
const PICKS = /oneExternalWriterPerHour(Sql|Text)\(/;

describe("summed day totals keep one EXTERNAL token", () => {
  it("every SQL reader that sums measurements applies the pick or says why not", () => {
    const summing = sourceFiles().filter((rel) => {
      const src = code(rel);
      return READS_MEASUREMENTS.test(src) && SUMS.test(src);
    });
    expect(summing.length).toBeGreaterThan(10);
    const picking = summing.filter((rel) => PICKS.test(code(rel)));
    expect(picking.length).toBeGreaterThan(10);
    const missing = summing.filter(
      (rel) => !PICKS.test(code(rel)) && !(rel in EXEMPT),
    );
    expect(missing).toEqual([]);
  });

  it("the exemptions still describe files that sum measurements", () => {
    for (const rel of Object.keys(EXEMPT)) {
      const src = code(rel);
      expect({
        rel,
        reads: READS_MEASUREMENTS.test(src) && SUMS.test(src),
      }).toEqual({
        rel,
        reads: true,
      });
    }
  });

  it("no grouped Prisma sum of measurements adds up a day total", () => {
    // `groupBy` cannot group per hour, so it cannot apply the pick; a day
    // total belongs in SQL with `oneExternalWriterPerHourSql`.
    const grouped = sourceFiles().filter((rel) =>
      /measurement\.groupBy\(\{[\s\S]*?_sum/.test(code(rel)),
    );
    expect(grouped.length).toBeGreaterThan(0);
    expect(grouped.filter((rel) => !(rel in GROUP_BY_EXEMPT))).toEqual([]);
  });

  it("the source picker requires the token on every row", () => {
    const picker = stripComments(
      readSource("src/lib/analytics/source-priority.ts", [
        "interface SourcePickerRow",
        "keepOneExternalWriterPerHour(",
      ]),
    );
    expect(picker).toMatch(
      /interface SourcePickerRow \{[^}]*\bingestTokenId: string \| null;/,
    );
    expect(picker).toMatch(
      /interface SourcePickerRow \{[^}]*\bexternalId: string \| null;/,
    );
    expect(picker).toMatch(/keepOneExternalWriterPerHour\(/);
  });
});
