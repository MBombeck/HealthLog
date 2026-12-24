/**
 * The five mood levels have five names in every language. Spanish called both
 * "good" and "okay" "Bien", so a screen reader read two buttons alike and the
 * Daylio import, which looks a word up across all languages, knew neither.
 */
import { expect, it } from "vitest";

import { locales } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { MOOD_LABEL_KEYS } from "@/lib/mood/labels";

it("no word names two levels, in one language or across them", () => {
  const levels = new Map<string, Set<string>>();
  for (const locale of locales) {
    const { t } = getServerTranslator(locale);
    for (const [level, key] of Object.entries(MOOD_LABEL_KEYS)) {
      const word = t(key).toLowerCase();
      levels.set(word, (levels.get(word) ?? new Set()).add(level));
    }
  }
  expect(levels.size).toBeGreaterThan(20);
  expect([...levels].filter(([, named]) => named.size > 1)).toEqual([]);
});
