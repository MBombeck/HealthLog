/**
 * #1761 — a ground rule reaches only the prompts its surface names.
 *
 * The native Insights builder once rendered every matrix rule, the Coach's
 * evidence-block sentinel among them, so the Insights model appended a
 * `---KEYVALUES---` block to the briefing paragraph and the card showed it.
 * These cases hold the rule for every locale and every prompt that composes
 * matrix rules, and freeze where the sentinel instruction may come from at
 * all, so a new builder cannot pick it up unnoticed.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { getCoachSystemPrompt } from "@/lib/ai/coach/system-prompt";
import { getStrictInsightsSystemPrompt } from "@/lib/ai/prompts/insight-generator";
import {
  GROUND_RULE_KEYS,
  getGroundRuleBody,
  groundRuleKeysForSurface,
  loadSafetyContracts,
} from "@/lib/ai/prompts/safety-contracts";
import { locales } from "@/lib/i18n/config";

const MATRIX_LOCALES = ["en", "de", "fr", "es", "it", "pl"] as const;
const OPEN = "---KEYVALUES---";

describe("groundRuleKeysForSurface", () => {
  it.each(MATRIX_LOCALES)(
    "%s: each surface gets its own rules plus the shared ones, nothing else",
    (locale) => {
      const rules = loadSafetyContracts(locale).ground_rules;
      for (const surface of ["coach", "insights"] as const) {
        const keys = groundRuleKeysForSurface(locale, surface);
        expect(keys.length).toBeGreaterThan(0);
        for (const key of GROUND_RULE_KEYS) {
          const marked = rules[key].surface;
          expect(keys.includes(key), `${locale} ${surface} ${key}`).toBe(
            marked === "both" || marked === surface,
          );
        }
      }
      expect(groundRuleKeysForSurface(locale, "insights")).not.toContain(
        "ground_rule_2_evidence_block_sentinel",
      );
      expect(groundRuleKeysForSurface(locale, "coach")).toContain(
        "ground_rule_2_evidence_block_sentinel",
      );
    },
  );
});

describe("the evidence-block sentinel stays on the Coach", () => {
  it.each([...locales])(
    "%s: the Insights prompt carries no sentinel instruction",
    (locale) => {
      expect(getStrictInsightsSystemPrompt(locale)).not.toContain(OPEN);
    },
  );

  it.each(["fr", "es", "it", "pl"] as const)(
    "%s: no Coach-only rule body reaches the Insights prompt; the Coach keeps them",
    (locale) => {
      const insights = getStrictInsightsSystemPrompt(locale);
      const coach = getCoachSystemPrompt(locale);
      const rules = loadSafetyContracts(locale).ground_rules;
      const coachOnly = GROUND_RULE_KEYS.filter(
        (key) => rules[key].surface === "coach",
      );
      expect(coachOnly).toContain("ground_rule_2_evidence_block_sentinel");
      for (const key of coachOnly) {
        const sample = getGroundRuleBody(locale, key).trim().slice(0, 80);
        expect(insights, `${locale} insights carries ${key}`).not.toContain(
          sample,
        );
        expect(coach, `${locale} coach lost ${key}`).toContain(sample);
      }
      expect(coach).toContain(OPEN);
    },
  );

  it.each([...locales])(
    "%s: the Coach prompt still asks for the block",
    (locale) => {
      expect(getCoachSystemPrompt(locale)).toContain(OPEN);
    },
  );

  it("only the Coach and the native Coach builder name the sentinel", () => {
    // A prompt can carry the instruction only from a source that spells the
    // marker or renders matrix rule bodies. Both sets are frozen here.
    const root = join(process.cwd(), "src");
    const spelled: string[] = [];
    const rendersRules: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (name === "__tests__" || name === "generated") continue;
        if (statSync(path).isDirectory()) {
          walk(path);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(name) || /\.test\.tsx?$/.test(name)) continue;
        const text = readFileSync(path, "utf8");
        const rel = relative(process.cwd(), path);
        if (text.includes("KEYVALUES")) spelled.push(rel);
        if (/getGroundRuleBody\s*\(/.test(text)) rendersRules.push(rel);
      }
    };
    walk(root);
    expect(spelled.length).toBeGreaterThan(0);
    for (const file of spelled) {
      const allowed =
        file.startsWith("src/lib/ai/coach/") ||
        file === "src/lib/ai/prompts/native-prompts.ts" ||
        // The reader that strips a stray block out of the briefing.
        file === "src/lib/ai/briefing-blocks.ts";
      expect(allowed, `${file} names the evidence-block sentinel`).toBe(true);
    }
    expect(rendersRules.sort()).toEqual([
      "src/lib/ai/prompts/native-prompts.ts",
      "src/lib/ai/prompts/safety-contracts.ts",
    ]);
  });
});
