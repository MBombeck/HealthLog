import { describe, expect, it } from "vitest";

import { locales, type Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import {
  storedDoseText,
  wordUnmeasuredDose,
} from "@/lib/medications/dose-wording";
import {
  DOSE_UNIT_KEYS,
  isUnmeasuredDose,
  namedDose,
} from "@/lib/medications/dose-units";
import { formatDose } from "@/lib/medications/format-dose";

/** One, two, five and one and a half applications, as each language says it. */
const APPLICATIONS: Record<Locale, [string, string, string, string]> = {
  de: ["1 Anwendung", "2 Anwendungen", "5 Anwendungen", "1,5 Anwendungen"],
  en: ["1 application", "2 applications", "5 applications", "1.5 applications"],
  es: ["1 aplicación", "2 aplicaciones", "5 aplicaciones", "1,5 aplicaciones"],
  fr: ["1 application", "2 applications", "5 applications", "1,5 application"],
  it: [
    "1 applicazione",
    "2 applicazioni",
    "5 applicazioni",
    "1,5 applicazioni",
  ],
  ko: ["1 회 도포", "2 회 도포", "5 회 도포", "1.5 회 도포"],
  nl: ["1 toepassing", "2 toepassingen", "5 toepassingen", "1,5 toepassingen"],
  pl: ["1 aplikacja", "2 aplikacje", "5 aplikacji", "1,5 aplikacji"],
  "pt-BR": ["1 aplicação", "2 aplicações", "5 aplicações", "1,5 aplicação"],
  ru: ["1 нанесение", "2 нанесения", "5 нанесений", "1,5 нанесения"],
  tr: ["1 uygulama", "2 uygulama", "5 uygulama", "1,5 uygulama"],
  "zh-CN": ["1 次涂抹", "2 次涂抹", "5 次涂抹", "1.5 次涂抹"],
};
const STORED = [
  "1 applications",
  "2 applications",
  "5 applications",
  "1.5 applications",
];
const plain = (text: string) => text.replaceAll("\u00a0", " ");

describe("a dose in applications", () => {
  it.each(locales)("is worded by its number and read back in %s", (locale) => {
    const worded = STORED.map((dose) => wordUnmeasuredDose(dose, locale));
    expect(worded.map(plain)).toEqual(APPLICATIONS[locale]);
    expect(worded.map((dose) => storedDoseText(dose))).toEqual(STORED);
  });

  it("is read from the words 1.51 builds before the plural sent", () => {
    for (const word of [
      "Anwendung(en)",
      "application(s)",
      "aplicación(es)",
      "applicazione/i",
      "toepassing(en)",
      "aplikacja/e",
      "aplicação(ões)",
    ]) {
      expect(storedDoseText(`1\u00a0${word}`)).toBe("1 applications");
    }
  });

  it("keeps a typed dose as stored when only its spacing comes back changed", () => {
    for (const stored of ["1Anwendung", "1 Anwendung ", "1  Anwendung"]) {
      for (const sent of [stored, "1 Anwendung", "1\u00a0Anwendung"]) {
        expect(storedDoseText(sent, [null, stored])).toBe(stored);
      }
      expect(storedDoseText("2 Anwendungen", [stored])).toBe("2 applications");
    }
  });

  it("takes a new spacing of any other dose as the edit it is", () => {
    expect(storedDoseText("5 mg", ["5mg"])).toBe("5 mg");
  });

  it("reads the words as the unit when a plan already stores the unit", () => {
    expect(
      storedDoseText("1\u00a0Anwendung", ["1 Anwendung", "1 applications"]),
    ).toBe("1 applications");
  });

  it("leaves every other text as it came", () => {
    for (const dose of [
      "5 mg",
      "2 sachets",
      "2,5 ml",
      "1 Anwendung abends",
      "nach Bedarf",
    ]) {
      expect(storedDoseText(dose)).toBe(dose);
      expect(wordUnmeasuredDose(dose, "de")).toBe(dose);
      expect(isUnmeasuredDose(dose)).toBe(false);
      expect(namedDose(dose)).toBe(dose);
    }
    expect(namedDose("1 applications")).toBeNull();
  });
});

describe("every counted unit", () => {
  it.each(locales)("agrees with its number in %s", (locale) => {
    const { t } = getServerTranslator(locale);
    for (const unit of DOSE_UNIT_KEYS) {
      for (const amount of ["", "0.5", "1", "2", "5", "0.125"]) {
        const text = formatDose(`${amount} ${unit}`, t, locale);
        expect(text).not.toMatch(/[(){}/]|plural/);
      }
    }
  });

  it.each([
    ["de", "1 Tablette", "2 Tabletten"],
    ["en", "1 tablet", "2 tablets"],
    ["es", "1 comprimido", "2 comprimidos"],
    ["fr", "1 comprimé", "2 comprimés"],
    ["it", "1 compressa", "2 compresse"],
    ["ko", "1 정", "2 정"],
    ["nl", "1 tablet", "2 tabletten"],
    ["pl", "1 tabletka", "2 tabletki"],
    ["pt-BR", "1 comprimido", "2 comprimidos"],
    ["ru", "1 таб.", "2 таб."],
    ["zh-CN", "1 片", "2 片"],
    ["tr", "1 tablet", "2 tablet"],
  ] as const)("says one and two tablets in %s", (locale, one, two) => {
    const { t } = getServerTranslator(locale);
    expect(plain(formatDose("1 tablets", t, locale))).toBe(one);
    expect(plain(formatDose("2 tablets", t, locale))).toBe(two);
  });

  it("uses the three Russian and Polish forms", () => {
    const say = (locale: Locale, unit: string) =>
      ["1", "3", "5"].map((n) =>
        plain(
          formatDose(`${n} ${unit}`, getServerTranslator(locale).t, locale),
        ),
      );
    expect(say("ru", "pumps")).toEqual(["1 нажатие", "3 нажатия", "5 нажатий"]);
    expect(say("pl", "capsules")).toEqual([
      "1 kapsułka",
      "3 kapsułki",
      "5 kapsułek",
    ]);
  });
});
