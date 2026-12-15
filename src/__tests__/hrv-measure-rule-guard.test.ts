import { describe, expect, it } from "vitest";
import { join } from "node:path";

import {
  HRV_MEASURES,
  primaryHrvMeasure,
  type HrvMeasure,
} from "@/lib/measurements/hrv-measure";

import { OVERLAY_KIND_SPECS } from "@/lib/sleep/night-overlays";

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
  "lib/insights/derived/readiness.ts",
  "lib/dashboard/score-narrative.ts",
  "lib/sleep/night-overlays.ts",
  "lib/ai/coach/memory/plan-progress.ts",
  "lib/analytics/intraday-vital-io.ts",
  "lib/personal-records/pr-detection-worker.ts",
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

/**
 * A reader that takes SDNN as its HRV by itself: the SDNN type literal passed
 * as a call's first argument (`vital("HEART_RATE_VARIABILITY", …)`), a list
 * of types that names SDNN and not RMSSD (the vitals a score, a narrative or
 * a scan reads), or SDNN as a `type:` field or a typed constant. Readiness,
 * the return-to-baseline narrative and the night overlay all read SDNN this
 * way after #2013 and were invisible to the shapes above.
 */
const Q = "[\"'`]";
const SDNN = `${Q}HEART_RATE_VARIABILITY${Q}`;
const SDNN_AS_SOURCE = new RegExp(
  [
    `(?<![.\\w$])[A-Za-z_$][\\w$]*\\s*\\(\\s*${SDNN}`,
    `\\[(?:(?!HRV_RMSSD)[^\\[\\]])*${SDNN}(?:(?!HRV_RMSSD)[^\\[\\]])*\\]`,
    `\\btype\\s*:\\s*${SDNN}`,
    `:\\s*MeasurementType\\s*=\\s*${SDNN}`,
  ].join("|"),
  "g",
);

/**
 * Files that name SDNN alone for a reason, each with it. Places that show
 * both measures side by side (the second chart, the Coach's `byMeasure`, the
 * doctor report's two rows) name RMSSD beside SDNN and do not match.
 */
const SDNN_ALLOWED: Readonly<Record<string, string>> = {
  "lib/withings/sync-sleep.ts": "a writer: Withings reports SDNN",
  "lib/insights/stress-score.ts":
    "the stress proxy is built from intra-day SDNN samples; RMSSD is nightly",
  "lib/jobs/stress-score.ts": "finds the accounts the stress proxy can score",
  "lib/measurements/dense-intraday-sources.ts":
    "the intra-day tier's types; SDNN is the intra-day HRV",
  "lib/measurements/categories.ts": "the category of each type",
  "components/settings/sources-section.tsx":
    "the SDNN source ladder's own type: it shows the ladder once SDNN has a reading, it picks no HRV",
  "lib/sync-stall/device-ingest.ts":
    "which types count as a device's ingest; it picks no HRV",
  "lib/insights/metric-status-registry.ts":
    "a reading of either measure refreshes the one HRV card",
  "lib/insights/trend-chart-select.ts":
    "the default row, rewritten to the account's measure (`withHrvMeasure`)",
  "lib/insights/score-detail/read.ts":
    "links to the HRV page, which chooses the measure itself",
  "lib/openapi/examples.ts": "documentation examples",
  // HRV (SDNN) balance, named SDNN on every surface that shows it.
  "lib/insights/derived/hrv-balance.ts": "HRV (SDNN) balance, named so",
  "lib/insights/derived/registry.ts":
    "the HRV (SDNN) balance and the vitals baseline it rides on",
  "components/insights/derived/vitals-dashboard.tsx":
    "the HRV (SDNN) balance tile",
  "components/insights/derived/use-dashboard-derived.ts":
    "the vitals baseline behind the HRV (SDNN) balance tile",
  // Scans that read SDNN as one vital among many and have no RMSSD arm yet.
  // An RMSSD-only account is simply not scanned there; nothing is mixed.
  // This list may only shrink.
  "lib/daily/milestones.ts": "SDNN-only vital scan, no RMSSD arm yet",
  "lib/day/notable.ts": "SDNN-only vital scan, no RMSSD arm yet",
  "lib/insights/derived/changepoint.ts":
    "base set; RMSSD rides the extended set",
  "lib/insights/mood-status.ts": "SDNN-only vital scan, no RMSSD arm yet",
  "lib/insights/narrative/period-narrative.ts":
    "SDNN-only vital scan, no RMSSD arm yet",
  "lib/insights/mood-crosstab.ts": "SDNN-only crosstab, no RMSSD arm yet",
  "lib/cycle/phase-crosstab.ts": "SDNN-only crosstab, no RMSSD arm yet",
  "lib/mood/linked-context.ts": "SDNN-only day context, no RMSSD arm yet",
};

/**
 * A reader that turns the name "HRV" into one measure: a `case "HRV":` whose
 * statement names a measure, an `hrv:` key whose value is one, a
 * `["hrv", …]` pair, or `=== "hrv" ? "…"`. Naming HRV and getting a measure
 * back is a choice, so a vital-scan excuse in {@link SDNN_ALLOWED} never
 * covers it.
 *
 * The Coach's plan target (`plan-metric.ts`) took this shape after #2013:
 * `case "HRV": … return { type: "HEART_RATE_VARIABILITY", … }`. The
 * SDNN-alone scan did match that line, but its file sat in `SDNN_ALLOWED`
 * as "no RMSSD arm yet", a reason written for scans that read SDNN as one
 * vital among many. The list only asks whether a file has a reason, not
 * whether the reason fits the match, so a reader resolving "HRV" itself
 * passed as a scan. This shape has its own short list, and a file on the
 * SDNN list is not on it by being there.
 */
const HRV_NAME = `${Q}[Hh][Rr][Vv]${Q}`;
const MEASURE = `${Q}(?:HEART_RATE_VARIABILITY|HRV_RMSSD)${Q}`;
const HRV_NAME_TO_MEASURE = new RegExp(
  [
    // The case's first statement names a measure (a further `case` label
    // naming one is an alias, not the answer).
    `\\bcase\\s+${HRV_NAME}\\s*:(?:(?!\\bbreak\\b|\\bdefault\\b|;)[\\s\\S])*?(?<!\\bcase\\s+)${MEASURE}`,
    `(?<![\\w$.])${Q}?[Hh][Rr][Vv]${Q}?\\s*:\\s*\\{?\\s*(?:(?:type|measurementType)\\s*:\\s*)?${MEASURE}`,
    `\\[\\s*${HRV_NAME}\\s*,\\s*${MEASURE}`,
    `${HRV_NAME}\\s*\\)?\\s*\\?\\s*${MEASURE}`,
  ].join("|"),
  "g",
);

/**
 * Where the name "HRV" maps to SDNN and the account's measure is still what
 * is read or shown. No reason here may be "not yet": a reader that resolves
 * HRV goes through the rule.
 */
const HRV_NAME_ALLOWED: Readonly<Record<string, string>> = {
  "lib/mcp/rich-reads.ts":
    "the alias finds the HRV entry; `withHrvMeasure` rewrites it to the account's measure",
  "lib/daily/briefing-today.ts":
    "the precision lookup; `SIGNAL_READING_TYPES` reads both measures",
  "lib/daily/morning-scores.ts":
    "the readiness contributor's link to the HRV page, which chooses itself",
};

/**
 * The two HRV measures written out as a list (`["HEART_RATE_VARIABILITY",
 * "HRV_RMSSD"]`), in either order. A list of exactly the pair is "HRV" and
 * is `HRV_MEASURES`: the intraday day chart walked such a list SDNN first and
 * charted whichever measure had more readings, so the HRV page's day chart
 * could draw SDNN under an RMSSD headline, and the dashboard tile's attention
 * judged SDNN first while the tile showed RMSSD. Only the rule spells the
 * pair out.
 */
const HRV_PAIR_LITERAL = new RegExp(
  `\\[\\s*${MEASURE}\\s*,\\s*${MEASURE}\\s*,?\\s*\\]`,
  "g",
);

const HRV_PAIR_ALLOWED: ReadonlySet<string> = new Set([
  "lib/measurements/hrv-measure.ts",
]);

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

  it("matches a reader that takes SDNN as its HRV", () => {
    // The shapes readiness and the narrative took, and their neighbours.
    const planted = [
      `vital("HEART_RATE_VARIABILITY", "higher-better"),`,
      `const TYPES = ["RESTING_HEART_RATE", "HEART_RATE_VARIABILITY", "WEIGHT"];`,
      `const TYPES = [\n  "RESTING_HEART_RATE",\n  "HEART_RATE_VARIABILITY",\n];`,
      `where: { type: "HEART_RATE_VARIABILITY" }`,
      `const HRV_TYPE: MeasurementType = "HEART_RATE_VARIABILITY";`,
    ];
    for (const line of planted) {
      expect(line.match(SDNN_AS_SOURCE), line).not.toBeNull();
    }
    // Both measures named, a method call, a record key: not a choice.
    for (const line of [
      `hrv: ["HEART_RATE_VARIABILITY", "HRV_RMSSD"],`,
      `rows.push("HEART_RATE_VARIABILITY")`,
      `HEART_RATE_VARIABILITY: "ms",`,
    ]) {
      expect(line.match(SDNN_AS_SOURCE), line).toBeNull();
    }
  });

  it("finds SDNN read alone only where the reason is written down", () => {
    const matches = scanSourceMatches(SRC, SDNN_AS_SOURCE, {
      fileFloor: 3000,
      matchFloor: Object.keys(SDNN_ALLOWED).length,
      include: isSource,
      stripComments: true,
    });
    const offenders = matches
      .filter((m) => !(m.file in SDNN_ALLOWED))
      .map((m) => `${m.file}:${m.line}  ${m.text.replace(/\s+/g, " ")}`);
    expect(offenders).toEqual([]);
    // An entry whose file no longer matches is stale: drop it.
    const matched = new Set(matches.map((m) => m.file));
    expect(
      Object.keys(SDNN_ALLOWED).filter((rel) => !matched.has(rel)),
    ).toEqual([]);
  });

  it("matches a reader that turns the name HRV into one measure", () => {
    const planted = [
      // The Coach plan target before the fix, verbatim in shape.
      `case "HRV":\n    case "HEART_RATE_VARIABILITY":\n      return {\n        type: "HEART_RATE_VARIABILITY",\n        label: "HRV",\n      };`,
      `case "hrv": return "HRV_RMSSD";`,
      `const ALIASES = { hrv: "HEART_RATE_VARIABILITY" };`,
      `const M = { "HRV": { type: "HRV_RMSSD" } };`,
      `new Map([["hrv", "HEART_RATE_VARIABILITY"]])`,
      `metric === "HRV" ? "HEART_RATE_VARIABILITY" : metric`,
    ];
    for (const line of planted) {
      expect(line.match(HRV_NAME_TO_MEASURE), line).not.toBeNull();
    }
    for (const line of [
      // The name resolved through the rule, aliases only on case labels.
      `case "HRV":\n    case "HEART_RATE_VARIABILITY":\n      return { series: HRV_PLAN, label: "HRV" };`,
      // A case whose first statement names no measure.
      `case "hrv": {\n  const env = await read();\n  push(mapHrv(env, "HRV_RMSSD"));`,
      `hrv: ["HEART_RATE_VARIABILITY", "HRV_RMSSD"],`,
      `HRV_RMSSD: "measurements.typeHrvRmssd",`,
      `metric: "hrv", type: HRV_MEASURES,`,
    ]) {
      expect(line.match(HRV_NAME_TO_MEASURE), line).toBeNull();
    }
  });

  it("finds the name HRV mapped to one measure only where the reason is written down", () => {
    const matches = scanSourceMatches(SRC, HRV_NAME_TO_MEASURE, {
      fileFloor: 3000,
      matchFloor: Object.keys(HRV_NAME_ALLOWED).length,
      include: isSource,
      stripComments: true,
    });
    const offenders = matches
      .filter((m) => !(m.file in HRV_NAME_ALLOWED))
      .map((m) => `${m.file}:${m.line}  ${m.text.replace(/\s+/g, " ")}`);
    expect(offenders).toEqual([]);
    const matched = new Set(matches.map((m) => m.file));
    expect(
      Object.keys(HRV_NAME_ALLOWED).filter((rel) => !matched.has(rel)),
    ).toEqual([]);
  });

  it("matches the HRV pair written out as a list", () => {
    for (const line of [
      `hrv: ["HEART_RATE_VARIABILITY", "HRV_RMSSD"],`,
      `(["HEART_RATE_VARIABILITY", "HRV_RMSSD"] as const).map(read)`,
      `const T = [\n  "HRV_RMSSD",\n  "HEART_RATE_VARIABILITY",\n];`,
    ]) {
      expect(line.match(HRV_PAIR_LITERAL), line).not.toBeNull();
    }
    for (const line of [
      `hrv: HRV_MEASURES,`,
      `["RESTING_HEART_RATE", "HEART_RATE_VARIABILITY", "HRV_RMSSD"]`,
      `metric === "hrv" ? [type, x] : [type]`,
    ]) {
      expect(line.match(HRV_PAIR_LITERAL), line).toBeNull();
    }
  });

  it("spells the HRV pair out only in the rule", () => {
    const matches = scanSourceMatches(SRC, HRV_PAIR_LITERAL, {
      fileFloor: 3000,
      // The rule's own `HRV_MEASURES`.
      matchFloor: 1,
      include: isSource,
      stripComments: true,
    });
    const offenders = matches
      .filter((m) => !HRV_PAIR_ALLOWED.has(m.file))
      .map((m) => `${m.file}:${m.line}  ${m.text.replace(/\s+/g, " ")}`);
    expect(offenders).toEqual([]);
  });

  it("breaks a tie between the two measures RMSSD first", () => {
    // The night overlay's tie order is the rule's order.
    expect(OVERLAY_KIND_SPECS.hrv.types).toEqual(HRV_MEASURES);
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
