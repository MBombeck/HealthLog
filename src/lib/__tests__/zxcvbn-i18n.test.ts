import { describe, expect, it } from "vitest";

import en from "../../../messages/en.json";
import { readSource } from "@/__tests__/helpers/source-files";
import { locales } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { translatePasswordFeedback } from "@/lib/zxcvbn-i18n";

const SENTENCES = Object.values(en.auth.passwordFeedback);

describe("translatePasswordFeedback", () => {
  it("knows every sentence the library can say", () => {
    const source = readSource(
      "node_modules/zxcvbn-typescript/lib/feedback.js",
      "are easy to guess",
    );
    const said = [...source.matchAll(/"([^"\n]+)"|'([^'\n]+)'/g)]
      .map((match) => match[1] ?? match[2])
      .filter((text) => text.split(" ").length > 1 && text !== "use strict");
    expect(said).toHaveLength(27);
    const { t } = getServerTranslator("en");
    for (const sentence of said) {
      // Mapped to a key, not passed through.
      expect(translatePasswordFeedback(sentence, (key) => key)).toMatch(
        /^auth\.passwordFeedback\./,
      );
      expect(translatePasswordFeedback(sentence, t)).toBe(sentence);
    }
  });

  it.each(locales.filter((locale) => locale !== "en"))(
    "%s: words every one of them",
    (locale) => {
      const { t } = getServerTranslator(locale);
      for (const sentence of SENTENCES) {
        expect(translatePasswordFeedback(sentence, t)).not.toBe(sentence);
      }
    },
  );

  it("passes a sentence it does not know through", () => {
    expect(translatePasswordFeedback("Something new", (key) => key)).toBe(
      "Something new",
    );
  });
});
