/**
 * "Detailed history in the briefing" does what it says: the mode is read by
 * the briefing alone, and the copy names the surfaces it does not cover. A new
 * reader of `insightsPrivacyMode` widens what the switch does, so the copy in
 * every locale, the OpenAPI text and this list change with it.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { scanSourceMatches } from "@/__tests__/helpers/source-files";
import { locales } from "@/lib/i18n/config";
import { buildUserPrompt } from "../insight-system-prompt";

/** Model-bound code that reads the mode. All of it is the briefing. */
const BRIEFING_READERS = [
  "insights/briefing-request/commit.ts",
  "insights/briefing-request/context.ts",
  "insights/briefing-request/features.ts",
  "insights/briefing-request/prompt.ts",
  "insights/comprehensive-generate.ts",
  "insights/comprehensive-support.ts",
];

/** Stores, copies or clears the choice; nothing here reaches a model. */
const NOT_MODEL_BOUND = new Set([
  "auth/session-user.ts",
  "data-wipe/wipe-plan.ts",
  "export/account-settings-backup-schema.ts",
  "export/account-settings-backup.ts",
]);

/** How each locale's switch names the briefing. */
const BRIEFING_WORD: Record<(typeof locales)[number], string> = {
  de: "Briefing",
  en: "briefing",
  es: "resumen",
  fr: "briefing",
  it: "briefing",
  ko: "브리핑",
  nl: "briefing",
  pl: "briefing",
  "pt-BR": "resumo",
  ru: "сводк",
  tr: "özet",
  "zh-CN": "简报",
};

describe("the briefing's privacy mode", () => {
  it("is read by the briefing alone", () => {
    const reads = scanSourceMatches(
      join(process.cwd(), "src/lib"),
      /\binsightsPrivacyMode\b/g,
      {
        fileFloor: 1000,
        matchFloor: BRIEFING_READERS.length,
        include: (rel) =>
          !rel.includes("__tests__/") && !NOT_MODEL_BOUND.has(rel),
        stripComments: true,
      },
    );
    const readers = [...new Set(reads.map((m) => m.file))];
    expect(readers).toEqual(BRIEFING_READERS);
  });

  it.each(locales)("says so in %s", async (locale) => {
    const { settings } = (
      (await import(`../../../../../messages/${locale}.json`)) as {
        default: {
          settings: {
            rawData: string;
            rawDataOffDescription: string;
            ai: { namedChains: { capabilities: Record<string, string> } };
          };
        };
      }
    ).default;
    const { statusText, coach } = settings.ai.namedChains.capabilities;
    expect(settings.rawData.toLowerCase()).toContain(
      BRIEFING_WORD[locale].toLowerCase(),
    );
    const off = settings.rawDataOffDescription.toLowerCase();
    expect(off).toContain(statusText.toLowerCase());
    expect(off).toContain(coach.toLowerCase());
  });

  it("tells the model what it was sent: averages, never raw values", () => {
    expect(buildUserPrompt("{}", "raw", "en")).toContain(
      "daily, weekly and monthly averages",
    );
    expect(buildUserPrompt("{}", "raw", "de")).toContain(
      "Tages-, Wochen- und Monatsmittel",
    );
    for (const locale of ["en", "de"] as const) {
      expect(buildUserPrompt("{}", "raw", locale)).not.toMatch(
        /raw values|Rohdaten|Rohwerte/,
      );
    }
  });
});
