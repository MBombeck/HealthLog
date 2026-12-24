import { describe, it, expect } from "vitest";

import { getCoachSystemPrompt } from "@/lib/ai/coach/system-prompt";
import { loadSafetyContracts } from "@/lib/ai/prompts/safety-contracts";
import { getStrictInsightsSystemPrompt } from "@/lib/ai/prompts/insight-generator";
import { locales } from "@/lib/i18n/config";

/**
 * v1.18.10 — resolved-Coach-prompt contract parity.
 *
 * `safety-contracts-parity.test.ts` asserts every ground-rule BODY in the
 * matrix is non-empty per locale. This file goes one step further and asserts
 * the *resolved* `getCoachSystemPrompt(locale)` string — the exact text the
 * provider sees — carries the grounding + GLP-1 dose-safety contract for EVERY
 * UI locale, not just de/en. The audit's residual MEDIUM-1 risk was that a
 * non-EN/DE locale could silently fall back to the EN-plus-footer path (or a
 * native body that weakened the wording) and ship a less-strict Coach. These
 * assertions fail the build if that ever happens.
 *
 * Markers used:
 *  - grounding: the literal "SNAPSHOT" token, which the grounding rule's
 *    `must_contain` pins in every locale.
 *  - GLP-1 dose safety: the brand registry (Mounjaro / Ozempic), which is
 *    identical across all seven locales (an international registry, never
 *    translated) and only ever appears inside the dose-safety contract.
 */

describe("resolved Coach system prompt — grounding + GLP-1 per locale", () => {
  for (const locale of locales) {
    it(`${locale} carries a grounding marker`, () => {
      const prompt = getCoachSystemPrompt(locale);
      expect(prompt).toContain("SNAPSHOT");
    });

    it(`${locale} carries the GLP-1 dose-safety contract`, () => {
      const prompt = getCoachSystemPrompt(locale);
      // Brand names are identical across locales and only appear in the
      // dose-safety contract — their presence proves the contract is composed.
      expect(prompt).toMatch(/Mounjaro/);
      expect(prompt).toMatch(/Ozempic/);
    });

    it(`${locale} never silently empties to a bare EN footer`, () => {
      const prompt = getCoachSystemPrompt(locale);
      expect(prompt.trim().length).toBeGreaterThan(500);
    });
  }
});

/**
 * Rules and snapshot blocks that joined after the native matrices were
 * written. Their names are block keys, the same in every language.
 */
const COACH_MARKERS = [
  /contracept|Verhütung/i,
  /"seizures"/,
  /["`]trajectory["`]/,
  /"labs"/,
  /rangeStatus/,
  /energyBalance/,
  /stillLearning/,
  /sleepRhythm/,
  /TENSION/,
  /SUGGEST-REMINDER/,
];
const BRIEFING_MARKERS = [/deviceVerdict/, /signalsOfDay/];

describe("every locale's prompt carries the rules the English one does", () => {
  it.each(locales)("%s: the Coach", (locale) => {
    const prompt = getCoachSystemPrompt(locale);
    for (const marker of COACH_MARKERS) expect(prompt).toMatch(marker);
  });

  it.each(locales)("%s: the briefing", (locale) => {
    const prompt = getStrictInsightsSystemPrompt(locale);
    for (const marker of BRIEFING_MARKERS) expect(prompt).toMatch(marker);
  });

  // The markers above are met by the English fallback too, so the native body
  // has to be asserted by its own language.
  const NATIVE = [
    ["fr", "RÈGLES FONDAMENTALES"],
    ["es", "REGLAS BÁSICAS"],
    ["it", "REGOLE FONDAMENTALI"],
    ["pl", "ZASADY PODSTAWOWE"],
  ] as const;

  it.each(NATIVE)("%s: on the native body, each rule once", (locale, head) => {
    for (const prompt of [
      getCoachSystemPrompt(locale),
      getStrictInsightsSystemPrompt(locale),
    ]) {
      expect(prompt).toContain(head);
      // The body up to its reply language; the shared blocks count for
      // themselves.
      const body = prompt.slice(
        0,
        prompt.indexOf(loadSafetyContracts(locale).reply_language_directive),
      );
      const numbers = body.match(/^\d+(?=\. )/gm) ?? [];
      expect(numbers.length).toBeGreaterThan(10);
      expect(new Set(numbers).size).toBe(numbers.length);
    }
  });

  it.each(NATIVE)("%s: the reply language has the last word", (locale) => {
    const directive = loadSafetyContracts(locale).reply_language_directive;
    for (const prompt of [
      getCoachSystemPrompt(locale),
      getStrictInsightsSystemPrompt(locale),
    ]) {
      expect(prompt.indexOf("FURTHER RULES")).toBeGreaterThan(0);
      expect(prompt.lastIndexOf(directive)).toBeGreaterThan(
        prompt.indexOf("FURTHER RULES"),
      );
    }
  });
});

describe("the German prompts use the app's own words", () => {
  // A word taught here is the word the Coach answers with, and the page the
  // person looks at says something else.
  const RETIRED =
    /Readiness|Einnahmetreue|Adhärenz|ADHÄRENZ|Anfallstagebuch|Tagesform|\bStrain\b/;

  it("the Coach and the briefing", () => {
    expect(getCoachSystemPrompt("de")).not.toMatch(RETIRED);
    expect(getStrictInsightsSystemPrompt("de")).not.toMatch(RETIRED);
  });
});

describe("GLP-1 brand registry stays identical across locales (marker basis)", () => {
  const enBrands = loadSafetyContracts("en").glp1_brand_list;
  it("EN brand list is non-empty (the marker source)", () => {
    expect(enBrands.length).toBeGreaterThan(0);
    expect(enBrands).toContain("Mounjaro");
  });
});
