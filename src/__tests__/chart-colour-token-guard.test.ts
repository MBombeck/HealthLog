/**
 * Chart code reads colour through the semantic tokens only.
 *
 * A chart's colour has four meanings (`docs/contributing/ui-standards.md`
 * §4): a status, a measurement family, a sleep stage, a step on a scale.
 * Each has its tokens in `globals.css`. The raw `--dracula-*` primitives
 * and literal colours carry none of the four, and a chart that reads one
 * drifts from its neighbours the day a token is retuned: the sleep stages
 * rode `--info` and `--success` until a status retune would have recoloured
 * a night.
 *
 * The rule, over the chart and insight folders ({@link ROOTS}):
 *
 * - no `--dracula-*` token in code, except the strings the server
 *   answers with ({@link WIRE_COLOURS});
 * - no literal colour (hex, `rgb()`, `hsl()`, `oklch()`) in code;
 * - no status token in a file that hands out series colours
 *   ({@link SERIES_PALETTES});
 * - the stage palette and the scale are read at least once each, so a
 *   sweep that matches nothing fails instead of passing.
 *
 * {@link ALLOWED} names the exceptions with their reason and their count.
 *
 * Limit, stated: it reads text with comments stripped, not values. A colour
 * assembled at run time, or a token reached through a variable defined
 * outside these folders, slips past.
 */
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const ROOTS: ReadonlyArray<{ root: string; floor: number }> = [
  { root: "src/components/charts", floor: 30 },
  { root: "src/components/insights", floor: 150 },
  { root: "src/components/mood", floor: 10 },
  { root: "src/lib/insights", floor: 120 },
  { root: "src/lib/analytics", floor: 60 },
  { root: "src/lib/targets", floor: 10 },
];

const PRIMITIVE = /--dracula-[a-z]+/g;
const LITERAL =
  /["'`][^"'`\n]*(?:#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch)\()[^"'`\n]*["'`]/g;

/** `path` → the matches it may carry, each with the reason it stays. */
const ALLOWED: Record<string, { count: number; reason: string }> = {
  "src/components/charts/chart-tooltip.tsx": {
    count: 1,
    reason:
      "the tooltip's drop shadow, a black at two strengths; no token names a shadow",
  },
};

/**
 * The files that hand out series colours. A status token there would paint
 * a line in the colour of an error or a success without meaning either: a
 * body-temperature trend once drew in the delete red.
 */
const SERIES_PALETTES = [
  "src/components/measurements/measurement-type-colors.ts",
  "src/lib/insights/trend-chart-select.ts",
  "src/components/insights/mood/mood-dimension-trends.tsx",
  "src/components/insights/sleep/sleep-night-overlays.tsx",
  "src/components/insights/sleep-stage-stacked-bar.tsx",
  "src/components/insights/sleep/sleep-hypnogram-chart.tsx",
  "src/components/insights/sleep/sleep-quality-section.tsx",
  "src/components/insights/recovery/recovery-section.tsx",
  "src/components/insights/nutrients/micronutrients-card.tsx",
  "src/components/charts/nutrient-daily-bar-chart.tsx",
  "src/components/charts/mood-chart/plot.tsx",
  "src/components/charts/health-chart.tsx",
] as const;
const STATUS = /var\(--(?:destructive|success|warning|info)\)/g;

/**
 * Colour strings that leave the server. `/api/insights/targets` answers a
 * classification with its `color`, and the iOS client maps exactly these
 * strings to its chip tones, so they are a wire contract and not a token
 * choice: renaming one is a contract change that both clients ship
 * together. `path` → the primitives it still names, in order.
 */
const WIRE_COLOURS: Record<string, string[]> = {
  "src/lib/analytics/classifications.ts": Array(4).fill("--dracula-yellow"),
  "src/lib/targets/glucose-builder.ts": ["--dracula-yellow"],
  "src/lib/targets/medication-builder.ts": ["--dracula-yellow"],
  "src/lib/targets/mood-builder.ts": Array(2).fill("--dracula-yellow"),
  "src/lib/targets/vitals-builder.ts": ["--dracula-yellow"],
};

function codeFiles(): string[] {
  return ROOTS.flatMap(({ root, floor }) =>
    walkSourceFiles(root, { floor })
      .filter(
        (rel) => !rel.includes("__tests__/") && !/\.test\.tsx?$/.test(rel),
      )
      .map((rel) => `${root}/${rel}`),
  );
}

function sweep(pattern: RegExp): Map<string, string[]> {
  const hits = new Map<string, string[]>();
  for (const file of codeFiles()) {
    const code = stripComments(readSourceText(file), file);
    const found = code.match(pattern);
    if (found) hits.set(file, found);
  }
  return hits;
}

describe("chart colour tokens", () => {
  it("the matchers find what they look for", () => {
    expect('stroke: "var(--dracula-yellow)"'.match(PRIMITIVE)).toHaveLength(1);
    expect('fill="#ff5555"'.match(LITERAL)).toHaveLength(1);
    expect('"0 6px rgba(0, 0, 0, 0.3)"'.match(LITERAL)).toHaveLength(1);
    expect('href="/insights#weight"'.match(LITERAL)).toBeNull();
  });

  it("no chart file reads a raw palette primitive", () => {
    const hits = sweep(PRIMITIVE);
    expect(Object.fromEntries(hits)).toEqual(WIRE_COLOURS);
  });

  it("no chart file carries a literal colour outside the allowlist", () => {
    const hits = sweep(LITERAL);
    const counts = Object.fromEntries(
      [...hits].map(([file, found]) => [file, found.length]),
    );
    expect(counts).toEqual(
      Object.fromEntries(
        Object.entries(ALLOWED).map(([file, entry]) => [file, entry.count]),
      ),
    );
  });

  it("no series palette hands out a status colour", () => {
    expect('stroke: "var(--destructive)"'.match(STATUS)).toHaveLength(1);
    const hits = SERIES_PALETTES.flatMap((file) => {
      const found = stripComments(readSourceText(file), file).match(STATUS);
      return found ? [`${file}: ${found.join(", ")}`] : [];
    });
    expect(hits).toEqual([]);
  });

  it("the stage palette and the scale are read", () => {
    const stages = sweep(/var\(--sleep-[a-z]+\)/g);
    const scale = sweep(/var\(--scale-[a-z-]+\)/g);
    expect([...stages.values()].flat().length).toBeGreaterThanOrEqual(7);
    expect([...scale.values()].flat().length).toBeGreaterThanOrEqual(4);
  });
});
