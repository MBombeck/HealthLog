/**
 * The normal resting pulse has one definition (`ADULT_RESTING_PULSE`, 60 to
 * 100 bpm, 40 to 59 unremarkable).
 *
 * It had five: 50 to 90 in the age table, 50 to 100 in the metric and the
 * signal registry, 60 to 100 in the reference table, the prompts and MCP, and
 * a percentile band of 61 to 77 on the goal card, which called a pulse of 55
 * "Slightly low". One person read four answers to one question.
 *
 * The first half holds every surface to the one range. The second finds a
 * range typed out again beside pulse words. What it cannot see: a range split
 * over distant lines, or written in words.
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder } from "@/__tests__/helpers/source-files";
import { getEffectiveRange } from "@/lib/analytics/effective-range";
import {
  classifyPulseByTarget,
  defaultRestingPulseTarget,
  isRestingPulseInTarget,
} from "@/lib/analytics/pulse-targets";
import { ADULT_RESTING_PULSE } from "@/lib/analytics/resting-pulse-range";
import { buildBandsFromTrafficRange } from "@/lib/analytics/value-bands";
import {
  classifyBandPosition,
  resolveInterpretation,
} from "@/lib/ai/insight-interpretation";
import { getPulseSystemPrompt } from "@/lib/ai/prompts/pulse";
import { buildReferenceGroundingBlock } from "@/lib/ai/coach/reference-grounding";
import { rangeTone } from "@/lib/dashboard/tile-comparison";
import {
  lookupNormalRange,
  restingPulseRange,
} from "@/lib/insights/derived/norms";
import { placeInBand } from "@/lib/insights/metric-signal";
import { getMetricStatusMeta } from "@/lib/insights/metric-status-registry";
import { classifyReference, REFERENCE_RANGES } from "@/lib/reference-ranges";
import { getSignal } from "@/lib/signals/registry";

const NORMAL = { low: 60, high: 100 };
const PROFILE = {
  heightCm: null,
  dateOfBirth: new Date("1986-05-01"),
  gender: "MALE",
  timezone: "Europe/Berlin",
};

describe("one normal resting pulse for adults", () => {
  it("is 60 to 100, with 40 to 59 unremarkable", () => {
    expect(ADULT_RESTING_PULSE).toEqual({ ...NORMAL, unremarkableLow: 40 });
  });

  it("is what every table and registry says", () => {
    expect(getMetricStatusMeta("RESTING_HEART_RATE")?.normalRange).toEqual(
      ADULT_RESTING_PULSE,
    );
    expect(getSignal("RESTING_HEART_RATE")?.normalRange).toEqual(
      ADULT_RESTING_PULSE,
    );
    const normal = REFERENCE_RANGES.RESTING_HEART_RATE.bands.find(
      (band) => band.normal,
    );
    expect(normal).toMatchObject(NORMAL);
    for (const age of [18, 25, 40, 69, 95]) {
      expect(lookupNormalRange("RESTING_HEART_RATE", age, "MALE")).toEqual(
        ADULT_RESTING_PULSE,
      );
    }
    expect(restingPulseRange(null)).toEqual(ADULT_RESTING_PULSE);
  });

  it("is what the goal card and the dashboard grade by, whatever the age and sex", () => {
    for (const age of [null, 18, 40, 85]) {
      expect(defaultRestingPulseTarget(age)).toMatchObject({
        greenMin: 60,
        greenMax: 100,
      });
    }
    expect(getEffectiveRange("PULSE", PROFILE, null).range).toMatchObject({
      greenMin: 60,
      greenMax: 100,
    });
  });

  it("is what the models read", () => {
    for (const locale of ["de", "en"] as const) {
      const prompt = getPulseSystemPrompt(locale);
      expect(prompt).toContain("normal 60-100");
      expect(prompt).toContain("40-59");
    }
    const grounding = buildReferenceGroundingBlock({
      metrics: [{ metric: "RESTING_HEART_RATE", value: 52 }],
      hasDiabetes: false,
      ageYears: null,
    });
    expect(grounding).toContain("60–100 bpm");
    expect(grounding).toContain("unremarkable");
    expect(grounding).not.toContain("outside the general reference band");
  });

  it("leaves the rows of children as they are", () => {
    const row = (age: number) => restingPulseRange(age);
    expect(row(1)).toEqual({ low: 100, high: 160 });
    expect(row(4)).toEqual({ low: 80, high: 120 });
    expect(row(10)).toEqual({ low: 70, high: 110 });
    expect(row(15)).toEqual({ low: 60, high: 100 });
    // No unremarkable stretch below a child's band: 45 at the age of ten is low.
    expect(isRestingPulseInTarget(45, defaultRestingPulseTarget(10))).toBe(
      false,
    );
  });
});

describe("40 to 59 draws no attention", () => {
  const target = defaultRestingPulseTarget(40);

  it.each([40, 52, 59])(
    "%i is not graded, warned about or called low",
    (bpm) => {
      expect(classifyPulseByTarget(bpm, target)).toMatchObject({
        category: "Normal",
        severity: "normal",
      });
      expect(isRestingPulseInTarget(bpm, target)).toBe(true);
      expect(rangeTone(bpm, target)).toEqual({ band: "good", side: null });
      expect(classifyReference("RESTING_HEART_RATE", bpm)).toBe("unremarkable");
      expect(placeInBand(bpm, ADULT_RESTING_PULSE)).toBe(
        "below band, unremarkable",
      );
      const bands = resolveInterpretation("RESTING_HEART_RATE", null)!.bands;
      expect(classifyBandPosition(bpm, bands).band.valence).toBe("neutral");
      const shaded = buildBandsFromTrafficRange(target, {
        lowerBound: 30,
        upperBound: 220,
      }).filter((band) => bpm > band.min && bpm < band.max);
      expect(shaded).toEqual([]);
    },
  );

  it("still grades what lies outside", () => {
    expect(classifyPulseByTarget(37, target).severity).toBe("warning");
    expect(classifyPulseByTarget(103, target).severity).toBe("warning");
    expect(classifyPulseByTarget(120, target).severity).toBe("danger");
    expect(rangeTone(37, target).side).toBe("below");
    expect(classifyReference("RESTING_HEART_RATE", 110)).toBe("outside");
  });

  it("gives way to a target the person set", () => {
    const own = getEffectiveRange("PULSE", PROFILE, {
      PULSE: { min: 55, max: 75 },
    }).range!;
    expect(own.unremarkableMin).toBeUndefined();
    expect(isRestingPulseInTarget(52, own)).toBe(false);
    expect(rangeTone(52, own).side).toBe("below");
  });
});

/** Two bounds of an adult pulse range, typed out as a pair. */
const PAIR =
  /\b(?:40|50|55|60)\s*(?:[-–—]|to|bis|and|und|,\s*(?:(?:high|max|greenMax)\s*:)?)\s*(?:80|90|100)\b/g;
const PULSE_WORDS = /bpm|puls|heart|resting|rhr/i;

const MAY_NAME_IT: Readonly<Record<string, string>> = {
  "lib/analytics/resting-pulse-range.ts": "the definition",
  "lib/insights/derived/norms.ts":
    "the row of 13 to 17, which happens to carry the adult numbers",
};

function withoutComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (c) => "\n".repeat(c.split("\n").length - 1))
    .replace(/(^|\s)\/\/[^\n]*/g, "");
}

function rangesBesidePulseWords(text: string): string[] {
  const code = withoutComments(text);
  const lines = code.split("\n");
  return [...code.matchAll(PAIR)]
    .filter((match) => {
      const line = code.slice(0, match.index).split("\n").length - 1;
      return PULSE_WORDS.test(
        lines.slice(Math.max(0, line - 8), line + 4).join("\n"),
      );
    })
    .map((match) => match[0]);
}

describe("no second copy of the range", () => {
  it("recognises the copies there used to be", () => {
    for (const copy of [
      'unit: "bpm",\n normalRange: { low: 50, high: 100 },',
      "RESTING_HEART_RATE_NORMS = [{ range: { low: 50, high: 90 } }]",
      "- Adult resting pulse: 60-100 bpm is the window.",
      "// pulse\nconst pulse = { greenMin: 60,\n greenMax: 100 }",
    ]) {
      expect(rangesBesidePulseWords(copy), copy).toHaveLength(1);
    }
  });

  it("finds it where it is defined and nowhere else", () => {
    const files = readSourceFolder("src", {
      floor: 1000,
      include: (rel) =>
        !rel.startsWith("generated/") &&
        !rel.includes("__tests__/") &&
        !/\.test\.tsx?$/.test(rel),
    });
    const found = files
      .filter(([, text]) => rangesBesidePulseWords(text).length > 0)
      .map(([rel]) => rel)
      .sort();
    expect(
      found,
      "read ADULT_RESTING_PULSE or restingPulseRange instead of typing the range",
    ).toEqual(Object.keys(MAY_NAME_IT).sort());
  });
});
