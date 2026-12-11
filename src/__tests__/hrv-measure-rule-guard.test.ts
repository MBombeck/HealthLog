import { describe, expect, it } from "vitest";
import { join } from "node:path";

import {
  HRV_MEASURES,
  primaryHrvMeasure,
  type HrvMeasure,
} from "@/lib/measurements/hrv-measure";

import {
  readSourceText,
  scanSourceMatches,
  stripComments,
} from "./helpers/source-files";

/**
 * #2013 — one HRV measure rule for every surface.
 *
 * HRV is stored as RMSSD (`HRV_RMSSD`) and SDNN (`HEART_RATE_VARIABILITY`).
 * The HRV page, its assessment, its source link, the dashboard tile, the
 * MCP reads and the Coach each used to pick one by themselves, SDNN first, so
 * a Garmin account with an imported SDNN history saw an RMSSD chart beside an
 * SDNN summary, an SDNN assessment and a link to the SDNN source ladder.
 *
 * The rule now lives in `src/lib/measurements/hrv-measure.ts`: RMSSD whenever
 * the account has any, SDNN only without, never both in one figure. This
 * guard fails when a reader picks a measure by itself: it reads one HRV
 * type's summary or presence directly, or names a literal HRV type as a
 * page's primary or fallback series. The few places that read HRV presence
 * for another reason are listed below with that reason.
 */

const SRC = join(process.cwd(), "src");
const HRV = "(?:HEART_RATE_VARIABILITY|HRV_RMSSD)";

/**
 * A reader choosing an HRV measure by itself:
 *   - one HRV type's summary off a summaries map (`summaries?.HRV_RMSSD`,
 *     `summaries["HEART_RATE_VARIABILITY"]`);
 *   - a literal HRV type as a page's series (`measurementType="…"`,
 *     `fallbackMeasurementType="…"` or `: "…"`);
 *   - one HRV type looked up in a presence set (`present.has("HRV_RMSSD")`).
 */
const SELF_CHOICE = new RegExp(
  [
    `summaries\\s*(?:\\?\\.|\\.)\\s*${HRV}\\b`,
    `summaries\\s*(?:\\?\\.)?\\[\\s*["'\`]${HRV}["'\`]\\s*\\]`,
    `\\bmeasurementType=\\s*\\{?\\s*["'\`]${HRV}["'\`]`,
    `\\bfallbackMeasurementType\\s*[:=]\\s*\\{?\\s*["'\`]${HRV}["'\`]`,
    `\\.has\\(\\s*["'\`]${HRV}["'\`]\\s*\\)`,
  ].join("|"),
  "g",
);

/** Files that read HRV presence for a reason other than choosing a measure. */
const ALLOWED: Readonly<Record<string, string>> = {
  "lib/measurements/hrv-measure.ts": "the rule itself",
  "lib/insights/metric-availability.ts":
    "either measure lights the HRV page; it picks nothing",
  "lib/dashboard/served-tiles.ts":
    "whether the HRV tile toggle can do anything for the account",
  "lib/dashboard/widget-modules.ts":
    "the recovery module gate keeps RMSSD only for an account without SDNN",
};

/** The readers that choose a measure, each through the rule. */
const CHOOSERS = [
  "app/insights/hrv/page.tsx",
  "components/dashboard/dashboard-gates.ts",
  "components/settings/sources-section.tsx",
  "lib/insights/metric-status-registry.ts",
  "lib/insights/metric-status.ts",
  "lib/insights/trend-chart-select.ts",
  "lib/mcp/rich-reads.ts",
  "lib/ai/coach/snapshot-blocks/value-series-blocks.ts",
] as const;

/**
 * Where the decision is made: the rule and the server helper that applies it,
 * which every read publishing `hrvMeasure` calls. Nothing else applies it.
 */
const DECIDERS: ReadonlySet<string> = new Set([
  "lib/measurements/hrv-measure.ts",
  "lib/measurements/hrv-measure-read.ts",
]);

/** The reads that publish the decision, each from the one helper. */
const PUBLISHERS = [
  "app/api/analytics/route.ts",
  "app/api/insights/presence/route.ts",
  "lib/dashboard/snapshot-read.ts",
] as const;

/**
 * The web readers that need the account's measure, each reading the served
 * `hrvMeasure` (the dashboard snapshot, the summaries slice, the presence
 * answer) rather than counting summaries.
 */
const CLIENT_READERS = [
  "components/dashboard/tiles/tile-context.ts",
  "components/insights/healthkit-metric-page.tsx",
  "lib/insights/trend-chart-select.ts",
] as const;

/** Applying the rule: calling it, or walking the measures for one with data. */
const APPLIES_RULE =
  /\bprimaryHrvMeasure\s*\(|\bHRV_MEASURES\s*\.\s*(?:find|findIndex|filter|some|every)\s*\(/g;

function isSource(rel: string): boolean {
  return (
    !rel.startsWith("generated/") &&
    !rel.includes("__tests__") &&
    !/\.test\.tsx?$/.test(rel)
  );
}

describe("the HRV measure rule", () => {
  const has =
    (...measures: HrvMeasure[]) =>
    (measure: HrvMeasure) =>
      measures.includes(measure);

  it("takes RMSSD whenever there is any, SDNN only without", () => {
    expect(primaryHrvMeasure(has("HRV_RMSSD", "HEART_RATE_VARIABILITY"))).toBe(
      "HRV_RMSSD",
    );
    expect(primaryHrvMeasure(has("HRV_RMSSD"))).toBe("HRV_RMSSD");
    expect(primaryHrvMeasure(has("HEART_RATE_VARIABILITY"))).toBe(
      "HEART_RATE_VARIABILITY",
    );
    expect(primaryHrvMeasure(has())).toBeNull();
    expect(HRV_MEASURES).toEqual(["HRV_RMSSD", "HEART_RATE_VARIABILITY"]);
  });
});

describe("no reader picks its own HRV measure (#2013)", () => {
  it("matches the shapes it is meant to catch", () => {
    // Write it, then break it: each line is a shape a self-chosen measure
    // took before the rule.
    const planted = [
      `const primary = summaries?.HEART_RATE_VARIABILITY;`,
      `const x = summaries["HRV_RMSSD"];`,
      `<Page measurementType="HEART_RATE_VARIABILITY" />`,
      `<Page fallbackMeasurementType="HRV_RMSSD" />`,
      `return { ...metric, fallbackMeasurementType: "HRV_RMSSD" };`,
      `if (present.has("HEART_RATE_VARIABILITY")) return metric;`,
    ];
    for (const line of planted) {
      expect(line.match(SELF_CHOICE), line).not.toBeNull();
    }
    expect(
      `measurementType: "HEART_RATE_VARIABILITY",`.match(SELF_CHOICE),
    ).toBeNull();
  });

  it("finds a self-chosen measure only where the reason is written down", () => {
    const matches = scanSourceMatches(SRC, SELF_CHOICE, {
      fileFloor: 3000,
      // The allowed presence reads: availability (2), served tiles (2) and
      // the module gate (1). Fewer means the matcher drifted.
      matchFloor: 5,
      include: isSource,
      stripComments: true,
    });
    const offenders = matches
      .filter((m) => !(m.file in ALLOWED))
      .map((m) => `${m.file}:${m.line}  ${m.text}`);
    expect(offenders).toEqual([]);
  });

  it.each(CHOOSERS)("%s chooses through the rule", (rel) => {
    const code = stripComments(readSourceText(join(SRC, rel)));
    expect(code).toMatch(
      /from\s+["']@\/lib\/measurements\/hrv-measure(?:-read)?["']/,
    );
  });
});

describe("the HRV measure is decided once, on the server (ios-dev#233)", () => {
  it("matches the shapes it is meant to catch", () => {
    const planted = [
      `const m = primaryHrvMeasure((t) => (summaries?.[t]?.count ?? 0) > 0);`,
      `const m = HRV_MEASURES.find((t) => counts[t] > 0);`,
      `HRV_MEASURES . some((t) => has(t))`,
    ];
    for (const line of planted) {
      expect(line.match(APPLIES_RULE), line).not.toBeNull();
    }
    expect(`HRV_MEASURES.map((type) => [type, x])`.match(APPLIES_RULE)).toBe(
      null,
    );
  });

  it("applies the rule only in the server helper", () => {
    const matches = scanSourceMatches(SRC, APPLIES_RULE, {
      fileFloor: 3000,
      // The rule's own definition and walk, and the helper's two calls
      // (gated, then ungated).
      matchFloor: 4,
      include: isSource,
      stripComments: true,
    });
    const offenders = matches
      .filter((m) => !DECIDERS.has(m.file))
      .map((m) => `${m.file}:${m.line}  ${m.text}`);
    expect(offenders).toEqual([]);
  });

  it.each(PUBLISHERS)("%s publishes the helper's answer", (rel) => {
    const code = stripComments(readSourceText(join(SRC, rel)));
    expect(code).toMatch(
      /from\s+["']@\/lib\/measurements\/hrv-measure-read["']/,
    );
    expect(code).toMatch(/\breadPrimaryHrvMeasure\s*\(/);
  });

  it.each(CLIENT_READERS)("%s reads the served hrvMeasure", (rel) => {
    const code = stripComments(readSourceText(join(SRC, rel)));
    expect(code).toMatch(/\.hrvMeasure\b/);
    expect(code).not.toMatch(/hrv-measure-read/);
  });
});
