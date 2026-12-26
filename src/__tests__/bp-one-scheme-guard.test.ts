import { describe, expect, it } from "vitest";
import { join } from "node:path";

import { BP_SCHEME, BP_TARGET_BANDS } from "@/lib/analytics/bp-targets";
import { getBloodPressureSystemPrompt } from "@/lib/ai/prompts/blood-pressure";
import { getStrictInsightsSystemPrompt } from "@/lib/ai/prompts/insight-generator";

import { scanSourceMatches } from "./helpers/source-files";

/**
 * Blood pressure follows one scheme, named once (`BP_SCHEME`), at every
 * surface.
 *
 *   - A category is given to the mean of a series, never to one reading: the
 *     targets panel graded the last reading while the overview, the alerts and
 *     the doctor report graded the 30-day mean, so one high reading read
 *     "Hypertension Grade 2" beside an overview that said "Normal".
 *   - The AI prompts take every target and threshold from the code's own
 *     constants. They carried prose numbers instead (an "ESH/ESC 2024" target
 *     of < 140/90, a document that does not exist, and age cut-offs at 70
 *     where the target bands change at 65), so the narrative and the targets
 *     panel disagreed on the same reading.
 *
 * Scope: the ladder-call matcher sees calls whose arguments hold no nested
 * parentheses, and the prose-pair check walks `src/lib/ai/prompts` only (the
 * Coach prompt under `src/lib/ai/coach` is outside it). Neither holds a
 * match today; a new call or prompt outside that reach is not covered.
 */

const SRC = join(process.cwd(), "src");
const isSource = (rel: string) =>
  !rel.startsWith("generated/") &&
  !rel.includes("__tests__/") &&
  !/\.test\.tsx?$/.test(rel);

/** A call into the blood-pressure ladder, with its arguments. */
const LADDER_CALL =
  /\b(?:classifyBP|bpCategory|getBpClassificationKey)\s*\(([^()]*)\)/g;

/** A systolic/diastolic pair written as a literal (`140/90`, `130 / 80`). */
const BP_PAIR = /^.*\b1\d\d\s*\/\s*\d{2,3}\b.*$/gm;

/** Words that make a pair a target or a threshold rather than an example. */
const NORMATIVE =
  /target|aim\b|ziel|ceiling|schwelle|threshold|grade|grad\b|optimal|normal|hypert/i;

const band = (t: (typeof BP_TARGET_BANDS)[number]["targets"]) =>
  `${t.sysLow}-${t.sysHigh}/${t.diaLow}-${t.diaHigh}`;

describe("blood pressure: one scheme", () => {
  it("grades a mean, never the latest reading", () => {
    const calls = scanSourceMatches(SRC, LADDER_CALL, {
      fileFloor: 3000,
      // The ladder itself, the targets panel, the overview, the alerts, the
      // doctor report and the achievements. Fewer means the matcher drifted.
      matchFloor: 7,
      include: isSource,
      stripComments: true,
    });
    const offenders = calls
      .filter((call) => /latest/i.test(call.text))
      .map((call) => `${call.file}:${call.line}  ${call.text}`);
    expect(offenders).toEqual([]);
  });

  it("writes no target or threshold pair as prose in the AI prompts", () => {
    const pairs = scanSourceMatches(join(SRC, "lib/ai/prompts"), BP_PAIR, {
      fileFloor: 10,
      // The reading-format examples (`142/88 [mmHg]`) stay; they grade nothing.
      matchFloor: 4,
      include: isSource,
      stripComments: true,
    });
    const offenders = pairs
      .filter((pair) => NORMATIVE.test(pair.text))
      .map((pair) => `${pair.file}:${pair.line}  ${pair.text.trim()}`);
    expect(offenders).toEqual([]);
  });

  it("names no joint ESC/ESH document other than 2018", () => {
    // Every ESH or ESC citation the AI layer sends, the joint ones with a
    // year other than 2018 filtered out.
    const citations = scanSourceMatches(
      join(SRC, "lib/ai"),
      /\b(?:ESH|ESC)\b[^\n]{0,12}/g,
      { fileFloor: 50, matchFloor: 5, include: isSource, stripComments: true },
    );
    const joint = citations
      .filter((m) =>
        /(?:ESH\s*\/\s*ESC|ESC\s*\/\s*ESH)\s*20(?!18)\d\d/.test(m.text),
      )
      .map((m) => `${m.file}:${m.line}  ${m.text}`);
    expect(joint).toEqual([]);
  });

  it.each(["en", "de"] as const)(
    "the %s prompts carry the code's own target bands",
    (locale) => {
      for (const prompt of [
        getStrictInsightsSystemPrompt(locale),
        getBloodPressureSystemPrompt(locale),
      ]) {
        expect(prompt).toContain(BP_SCHEME);
        for (const entry of BP_TARGET_BANDS) {
          expect(prompt).toContain(band(entry.targets));
        }
      }
    },
  );
});
