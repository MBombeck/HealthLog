/**
 * The Coach names no setting the app does not have (#1817).
 *
 * A Coach asked about an area it held nothing for told the person the area
 * was "disabled for this conversation" and sent them to "Advanced" and
 * "Research Mode". Both names came out of its own prompt: the drug-level rule
 * still pointed at a Research Mode switch under Settings → Advanced that was
 * removed in 1.37.2. A model that has to explain a gap reaches for the setting
 * names it was given, so every one of them has to be real.
 *
 * Structural, no model call: every settings path the assembled prompt spells
 * out must be a section the settings shell serves, in every locale, and the
 * prompt must carry the instruction that a gap is not a setting.
 */
import { describe, expect, it } from "vitest";

import { getCoachSystemPrompt } from "@/lib/ai/coach/system-prompt";
import { buildToolModeAddendum } from "@/lib/ai/coach/tools/system-addendum";
import { renderDataInventory } from "@/lib/ai/coach/tools/inventory";
import { locales } from "@/lib/i18n/config";
import { SETTINGS_SECTION_SLUGS } from "@/lib/settings/section-slugs";

/** The label a prompt writes after "Settings →", and the section it means. */
const SETTINGS_LABEL_SECTION: Readonly<Record<string, string>> = {
  AI: "ai",
  KI: "ai",
};

/** Settings and modes that were removed and must not be named again. */
const RETIRED_NAMES = ["Research Mode", "Research-Mode", "Preview features"];

const SETTINGS_PATH =
  /(?:Settings|Einstellungen|Ustawienia|Paramètres|Ajustes|Impostazioni)\s*(?:→|->|>)\s*([\p{L}][\p{L}&-]*)/gu;

function assembled(locale: (typeof locales)[number]): string {
  return [
    getCoachSystemPrompt(locale, undefined, "about me"),
    buildToolModeAddendum(locale),
    renderDataInventory({
      entries: [],
      restMode: false,
      cycleEnabled: false,
      window: "last30days",
      lookbackLimit: "last90days",
      probeScope: { sources: [] },
    }),
  ].join("\n\n");
}

describe("the Coach prompt names only settings that exist", () => {
  it("matches a settings path when there is one (the matcher is not blind)", () => {
    const found = [
      ..."see Settings → Advanced and Einstellungen → KI".matchAll(
        SETTINGS_PATH,
      ),
    ].map((m) => m[1]);
    expect(found).toEqual(["Advanced", "KI"]);
  });

  for (const locale of locales) {
    it(`${locale}: every settings path is a real section`, () => {
      const prompt = assembled(locale);
      const labels = [...prompt.matchAll(SETTINGS_PATH)].map((m) => m[1]);
      // The about-me block names its own home, so the set is never empty.
      expect(labels.length).toBeGreaterThan(0);
      for (const label of labels) {
        const section = SETTINGS_LABEL_SECTION[label];
        expect(section, `unknown settings path "${label}"`).toBeDefined();
        expect(SETTINGS_SECTION_SLUGS).toContain(section);
      }
    });

    it(`${locale}: no retired setting or mode is named`, () => {
      const prompt = assembled(locale);
      for (const name of RETIRED_NAMES) {
        expect(prompt).not.toContain(name);
      }
    });

    it(`${locale}: a gap is stated as a gap, not as a setting`, () => {
      const prompt = assembled(locale);
      expect(prompt).toMatch(
        /never name a setting, menu, tab, mode or switch of the app|nenne nie eine Einstellung, ein Menü, einen Reiter, einen Modus oder einen Schalter der App/,
      );
      expect(prompt).toMatch(
        /was not in front of you this turn, say exactly that|in diesem Zug nicht vor, sage genau das/,
      );
      expect(prompt).not.toMatch(
        /module may be (?:switched )?off|can check it in settings|möglicherweise abgeschaltet/i,
      );
    });
  }
});
