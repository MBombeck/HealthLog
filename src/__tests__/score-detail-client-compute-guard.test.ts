/**
 * The score page draws what the server serves and works nothing out.
 *
 * Every number on a score page (`detail` on `GET /api/insights/derived`,
 * feature `insights.score-detail-v2`) is resolved on the server: the day's
 * score and band, the 30-day mean, each part's reading, the person's usual
 * for it and the method. The native app draws the same page from the same
 * payload, so a value the web derived on its own (a part's impact against the
 * usual, a usual from the bars, a mean, a band) would be one the app has to
 * mirror, and the two copies drift. That is the failure this page replaced:
 * the old anatomy ranked and labelled parts by rules of its own.
 *
 * The rule, for every file of the page (`src/components/insights/score-page/`
 * and its route):
 *
 *   - no arithmetic on a served comparison field: `usual`, `observed`,
 *     `mean30`, `comparison`, `weight`, `coverage`, or a part's or a day's
 *     `value` read off the payload, on either side of `+ - * /`;
 *   - no folding of the served lists (`days`, `components`) with `reduce`;
 *   - no identifier named like a derived comparison (`impact`, `delta`,
 *     `deviation`, `usualValue`);
 *   - no import of a band or score rule (`@/lib/analytics/score/*`,
 *     `@/lib/insights/derived/*` value modules, `bandForScore`).
 *
 * Formatting stays allowed (a percentage from a 0 to 1 weight, minutes on a
 * clock), because it takes a single served value and changes only how it
 * reads. {@link FORMATTING} names the one file that does it and how often.
 *
 * Limit, stated: it reads source text, not types. A served value copied
 * into a neutrally named local first and computed with afterwards slips
 * past; review catches that.
 */
import { describe, expect, it } from "vitest";

import { readSource, readSourceFolder } from "./helpers/source-files";

const PAGE_DIR = "src/components/insights/score-page";
const ROUTE = "src/app/insights/scores/[metric]/page.tsx";

/** Every file of the page, comments blanked so prose is not read as code. */
function pageSources(): Map<string, string> {
  const blank = (text: string) =>
    text
      .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
      .replace(/\/\/[^\n]*/g, "");
  const out = new Map<string, string>();
  for (const [rel, text] of readSourceFolder(PAGE_DIR, { floor: 4 })) {
    out.set(`${PAGE_DIR}/${rel}`, blank(text));
  }
  out.set(ROUTE, blank(readSource(ROUTE, "ScorePage")));
  return out;
}

const SERVED =
  String.raw`[\w.?!\]\[]*\.(?:usual|observed|mean30|comparison|weight|coverage)(?:\.\w+)*` +
  "|" +
  String.raw`\b(?:part|d|day|point|c|component)\.value\b`;

/** A served field on either side of an arithmetic operator. */
export const ARITHMETIC = new RegExp(
  String.raw`(?:${SERVED})\s*[-+*/](?![/*=>])` +
    "|" +
    String.raw`(?<![-+*/=<>!])[-+*/]\s*(?:${SERVED})`,
  "g",
);

export const FOLD = /\b(?:days|components)\s*\.\s*reduce\s*\(/g;

export const DERIVED_NAME =
  /\b(?:impact|delta|deviation|usualValue|meanValue)\b/g;

export const RULE_IMPORT =
  /from\s+["']@\/lib\/(?:analytics\/score\/(?!types)[\w/-]+|insights\/derived\/(?!types)[\w/-]+)["']|\bbandForScore(?:Kind)?\b/g;

/** Formatting of one served value, per file, with its reason. */
const FORMATTING: Record<string, { count: number; reason: string }> = {
  "src/components/insights/score-page/score-page.tsx": {
    count: 0,
    reason: "renders served values as given",
  },
};

function matches(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map((m) => m[0].trim());
}

describe("score page: no client-side comparison", () => {
  const sources = pageSources();
  const files = [...sources.keys()];
  const code = (file: string) => sources.get(file) ?? "";

  it("reads the page's files", () => {
    expect(files).toContain(`${PAGE_DIR}/score-page.tsx`);
    expect(files).toContain(`${PAGE_DIR}/score-reading.ts`);
    expect(files.length).toBeGreaterThanOrEqual(4);
  });

  it("does no arithmetic on a served comparison field", () => {
    const found = files.flatMap((file) =>
      matches(code(file), ARITHMETIC).map((m) => `${file}: ${m}`),
    );
    expect(found).toEqual([]);
    for (const [file, entry] of Object.entries(FORMATTING)) {
      expect(files, entry.reason).toContain(file);
      expect(matches(code(file), ARITHMETIC)).toHaveLength(entry.count);
    }
  });

  it("folds no served list", () => {
    const found = files.flatMap((file) =>
      matches(code(file), FOLD).map((m) => `${file}: ${m}`),
    );
    expect(found).toEqual([]);
  });

  it("names nothing it would have to derive", () => {
    const found = files.flatMap((file) =>
      matches(code(file), DERIVED_NAME).map((m) => `${file}: ${m}`),
    );
    expect(found).toEqual([]);
  });

  it("imports no band or score rule", () => {
    const found = files.flatMap((file) =>
      matches(code(file), RULE_IMPORT).map((m) => `${file}: ${m}`),
    );
    expect(found).toEqual([]);
  });
});

describe("score page guard: the matchers find what they look for", () => {
  it("catches an impact worked out against the usual", () => {
    const sample = "const gap = part.observed.value - part.usual.value;";
    expect(matches(sample, ARITHMETIC).length).toBeGreaterThan(0);
  });

  it("catches a mean folded out of the bars", () => {
    expect(
      matches("detail.days.reduce((s, d) => s + d.value, 0)", FOLD),
    ).toHaveLength(1);
    expect(
      matches("detail.days.reduce((s, d) => s + d.value, 0)", ARITHMETIC),
    ).toHaveLength(1);
  });

  it("catches a band rule pulled in", () => {
    expect(
      matches(
        'import { bandForScoreKind } from "@/lib/analytics/score/shared";',
        RULE_IMPORT,
      ).length,
    ).toBeGreaterThan(0);
  });

  it("stays quiet on a served value only formatted", () => {
    expect(matches("fmt.percent(input.weight, 0)", ARITHMETIC)).toEqual([]);
    expect(
      matches("fmt.integer(detail.comparison.mean30)", ARITHMETIC),
    ).toEqual([]);
    expect(matches("() => setDay(d.day)", ARITHMETIC)).toEqual([]);
  });
});
