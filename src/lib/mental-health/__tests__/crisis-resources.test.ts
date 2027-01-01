import { describe, expect, it } from "vitest";

import { locales } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";

import {
  crisisResourcesForLocale,
  EMERGENCY_NUMBERS,
  knownEmergencyNumber,
} from "../crisis-resources";

describe("crisisResourcesForLocale", () => {
  it("gives a Portuguese reader with no region 112 first, then each country's lines by name", () => {
    // The web stores the folded app locale: someone in Portugal reads the
    // pt-BR bundle too, so "pt-BR" is no evidence of Brazil.
    for (const locale of ["pt-BR", "pt_BR", "pt", "pt-AO"]) {
      const set = crisisResourcesForLocale(locale);
      expect(set.emergencyNumber, locale).toBe("112");
      expect(set.resources.map((r) => r.id)).toEqual([
        "findahelpline",
        "cvv",
        "samu",
        "sns24",
        "sosVozAmiga",
      ]);
    }
    const { t } = getServerTranslator("pt-BR");
    expect(t("mentalHealth.crisisResource.cvv.name")).toContain("Brasil");
    expect(t("mentalHealth.crisisResource.samu.name")).toContain("Brasil");
    expect(t("mentalHealth.crisisResource.sns24.name")).toContain("Portugal");
    expect(t("mentalHealth.crisisResource.sosVozAmiga.name")).toContain(
      "Portugal",
    );
  });

  it("gives an explicit Brazilian region CVV and SAMU", () => {
    const set = crisisResourcesForLocale("br");
    expect(set.emergencyNumber).toBe("192");
    expect(set.resources[0]).toEqual({
      id: "cvv",
      contacts: ["188", "cvv.org.br/chat"],
    });
  });

  it("gives an explicit Portuguese region 112, SNS 24 and SOS Voz Amiga, never Brazil's lines", () => {
    for (const locale of ["pt-PT", "pt_PT", "pt-pt"]) {
      const set = crisisResourcesForLocale(locale);
      expect(set.emergencyNumber).toBe("112");
      expect(set.resources[0]).toEqual({
        id: "sns24",
        contacts: ["808 24 24 24"],
      });
      const ids = set.resources.map((r) => r.id);
      expect(ids).toContain("sosVozAmiga");
      expect(ids).not.toContain("cvv");
      expect(ids).not.toContain("samu");
    }
  });

  it("gives a Dutch reader with no region 112, then the Dutch and Belgian lines by name", () => {
    for (const locale of ["nl", "nl-SR"]) {
      const set = crisisResourcesForLocale(locale);
      expect(set.emergencyNumber, locale).toBe("112");
      expect(set.resources).toEqual([
        {
          id: "zelfmoordpreventie113",
          contacts: ["113", "0800-0113", "113.nl"],
        },
        { id: "zelfmoordlijn1813", contacts: ["1813", "zelfmoord1813.be"] },
        { id: "findahelpline", contacts: ["findahelpline.com"] },
      ]);
    }
    const { t } = getServerTranslator("nl");
    expect(
      t("mentalHealth.crisisResource.zelfmoordpreventie113.name"),
    ).toContain("Nederland");
    expect(t("mentalHealth.crisisResource.zelfmoordlijn1813.name")).toContain(
      "België",
    );
  });

  it("gives an explicit Dutch region 113 and an explicit Belgian one 1813", () => {
    for (const locale of ["nl-NL", "nl_NL"]) {
      const ids = crisisResourcesForLocale(locale).resources.map((r) => r.id);
      expect(ids, locale).toEqual(["zelfmoordpreventie113", "findahelpline"]);
    }
    for (const locale of ["nl-BE", "nl_BE", "be"]) {
      const ids = crisisResourcesForLocale(locale).resources.map((r) => r.id);
      expect(ids, locale).toEqual(["zelfmoordlijn1813", "findahelpline"]);
    }
  });

  it("gives a Korean reader 119 and the 109 suicide prevention line", () => {
    for (const locale of ["ko", "ko-KR", "ko_KR", "kr", "en-KR"]) {
      const set = crisisResourcesForLocale(locale);
      expect(set.emergencyNumber, locale).toBe("119");
      expect(set.resources, locale).toEqual([
        { id: "suicidePrevention109", contacts: ["109"] },
        { id: "findahelpline", contacts: ["findahelpline.com"] },
      ]);
    }
    const { t } = getServerTranslator("ko");
    expect(
      t("mentalHealth.crisisResource.suicidePrevention109.name"),
    ).toContain("109");
  });

  it("gives mainland China 120, Taiwan 119, Hong Kong and Macao 999 only when the region tag names them", () => {
    const cases: Array<[string, string]> = [
      ["zh-Hans-CN", "120"],
      ["en-CN", "120"],
      ["zh-TW", "119"],
      ["zh-Hant-TW", "119"],
      ["zh-HK", "999"],
      ["zh-Hant-HK", "999"],
      ["en-HK", "999"],
      ["zh-MO", "999"],
      ["pt-MO", "999"],
    ];
    for (const [locale, emergency] of cases) {
      const set = crisisResourcesForLocale(locale);
      expect(set.emergencyNumber, locale).toBe(emergency);
      expect(
        set.resources.map((r) => r.id),
        locale,
      ).toEqual(
        emergency === "120"
          ? ["psychologicalAssistance12356", "findahelpline"]
          : ["findahelpline"],
      );
    }
    // 12356 is a mainland number; Taiwan, Hong Kong and Macao never get it.
    expect(crisisResourcesForLocale("zh-Hans-CN").resources[0]).toEqual({
      id: "psychologicalAssistance12356",
      contacts: ["12356"],
    });
  });

  it("gives French, Italian and Polish readers 112 and their country's line", () => {
    const cases: Array<[string, Array<{ id: string; contacts: string[] }>]> = [
      ["fr", [{ id: "numero3114", contacts: ["3114", "3114.fr"] }]],
      [
        "it",
        [
          {
            id: "telefonoAmico",
            contacts: ["02 2327 2327", "telefonoamico.it"],
          },
        ],
      ],
      [
        "pl",
        [
          { id: "telefonZaufania116123", contacts: ["116 123"] },
          { id: "telefonZaufania116111", contacts: ["116 111", "116111.pl"] },
        ],
      ],
    ];
    for (const [language, lines] of cases) {
      const expected = [
        ...lines,
        { id: "findahelpline", contacts: ["findahelpline.com"] },
      ];
      for (const locale of [
        language,
        `${language}-${language.toUpperCase()}`,
        `${language}_${language.toUpperCase()}`,
        `en-${language.toUpperCase()}`,
      ]) {
        const set = crisisResourcesForLocale(locale);
        expect(set.emergencyNumber, locale).toBe("112");
        expect(set.resources, locale).toEqual(expected);
      }
    }
    // A region with its own set still wins over the language.
    expect(crisisResourcesForLocale("fr-BE").resources[0]?.id).toBe(
      "zelfmoordlijn1813",
    );
    expect(crisisResourcesForLocale("it-CH").resources[0]?.id).toBe(
      "dargeboteneHand",
    );
    const { t } = getServerTranslator("fr");
    expect(t("mentalHealth.crisisResource.numero3114.name")).toContain(
      "France",
    );
  });

  it("keeps the folded web zh-CN, bare zh and Singapore on 112 and the worldwide directory", () => {
    // The web stores "zh-CN" for zh, zh-Hans and zh-SG alike; 120 would be
    // wrong in Singapore (995 ambulance, 999 police).
    const international = crisisResourcesForLocale("xx");
    for (const locale of [
      "zh-CN",
      "zh_CN",
      "zh",
      "zh-Hans",
      "zh-SG",
      "zh-Hans-SG",
      "en-SG",
    ]) {
      const set = crisisResourcesForLocale(locale);
      expect(set.emergencyNumber, locale).toBe("112");
      expect(set.resources, locale).toEqual(international.resources);
      // 12356 is a mainland line: it follows the region-only rule as well.
      expect(
        set.resources.some((r) => r.contacts.includes("12356")),
        locale,
      ).toBe(false);
    }
  });

  it("answers Türkiye with 112 and the worldwide directory, and no line it cannot vouch for", () => {
    // 112 answers every emergency there; no official page names a national
    // line for suicidal crises, so none is listed.
    for (const locale of ["tr", "tr-TR", "tr_TR", "en-TR"]) {
      const set = crisisResourcesForLocale(locale);
      expect(set.emergencyNumber, locale).toBe("112");
      expect(
        set.resources.map((r) => r.id),
        locale,
      ).toEqual(["findahelpline"]);
    }
  });

  it("resolves the country from the region subtag whatever the language", () => {
    const cases: Array<[string, string]> = [
      ["en-BE", "zelfmoordlijn1813"],
      ["fr-BE", "zelfmoordlijn1813"],
      ["en-NL", "zelfmoordpreventie113"],
      ["en-AT", "telefonSeelsorgeAt"],
      ["fr-CH", "dargeboteneHand"],
      ["it_CH", "dargeboteneHand"],
      ["en-DE", "telefonSeelsorge"],
      ["de-DE", "telefonSeelsorge"],
      ["en-PT", "sns24"],
      ["en-BR", "cvv"],
      ["es-US", "lifeline988"],
      ["zh-Hant-CH", "dargeboteneHand"],
    ];
    for (const [locale, first] of cases) {
      const set = crisisResourcesForLocale(locale);
      expect(set.resources[0]?.id, locale).toBe(first);
    }
    // A country set never carries another country's lines.
    expect(
      crisisResourcesForLocale("en-DE").resources.map((r) => r.id),
    ).not.toContain("dargeboteneHand");
    expect(crisisResourcesForLocale("en-AT").emergencyNumber).toBe("144");
    expect(crisisResourcesForLocale("es-US").emergencyNumber).toBe("911");
  });

  it("reads the region only from the region position, never from an extension", () => {
    const ids = (locale: string) =>
      crisisResourcesForLocale(locale).resources.map((r) => r.id);
    // A two-letter subtag inside a private-use or Unicode extension is no
    // region: "en-x-de" is English, not Germany.
    expect(ids("en-x-de")).toEqual(ids("en"));
    expect(ids("en-u-kr-latn")).toEqual(ids("en"));
    expect(ids("de-x-us")).toEqual(ids("de"));
    // A real region keeps deciding when an extension follows it.
    expect(ids("en-BE-u-ca-gregory")).toEqual(ids("en-BE"));
  });

  it("names the ambulance where 112 is the police", () => {
    // The seizure button and the crisis card read this set, the Coach the
    // known number: all of them must agree.
    for (const [locale, number] of [
      ["nb-NO", "113"],
      ["en-NO", "113"],
      ["de-CH", "144"],
      ["fr_CH", "144"],
      ["de-LI", "144"],
      ["de-AT", "144"],
      ["en-GB", "112"],
      ["en-IS", "112"],
      ["tr-TR", "112"],
      ["en-CA", "911"],
    ]) {
      const set = crisisResourcesForLocale(locale);
      expect(set.emergencyNumber, locale).toBe(number);
      expect(knownEmergencyNumber(locale), locale).toBe(number);
      expect(EMERGENCY_NUMBERS.has(number)).toBe(true);
    }
    expect(crisisResourcesForLocale("de").emergencyNumber).toBe("112");
    // Belarusian in the United Kingdom is no reader in Belgium.
    expect(crisisResourcesForLocale("be-GB").resources).toEqual(
      crisisResourcesForLocale("xx").resources,
    );
  });

  it("keeps the language rules when the region has no set of its own", () => {
    expect(
      crisisResourcesForLocale("de-LI").resources.map((r) => r.id),
    ).toEqual(crisisResourcesForLocale("de").resources.map((r) => r.id));
    expect(crisisResourcesForLocale("nl-SR").resources[0]?.id).toBe(
      "zelfmoordpreventie113",
    );
    expect(crisisResourcesForLocale("nl-SR").resources).toHaveLength(3);
    for (const locale of ["en", "en-GB", "ru", "ru-RU", "", null, undefined]) {
      expect(
        crisisResourcesForLocale(locale).resources.map((r) => r.id),
        String(locale),
      ).toEqual(crisisResourcesForLocale("xx").resources.map((r) => r.id));
    }
  });

  it("names every crisis resource in every language", () => {
    // History re-derives the set from the row's stored locale and renders it
    // in whatever language the reader uses now.
    const ids = new Set(
      [
        "pt-BR",
        "pt-PT",
        "br",
        "de",
        "de-AT",
        "de-CH",
        "en-US",
        "fr",
        "it",
        "pl",
        "nl",
        "ko",
        "zh-Hans-CN",
      ].flatMap((l) => crisisResourcesForLocale(l).resources.map((r) => r.id)),
    );
    for (const locale of locales) {
      const { t } = getServerTranslator(locale);
      for (const id of ids) {
        const key = `mentalHealth.crisisResource.${id}.name`;
        expect(t(key), `${locale} ${key}`).not.toBe(key);
      }
    }
  });

  it("names every resource of every locale's set in that locale", () => {
    for (const locale of locales) {
      const { t } = getServerTranslator(locale);
      for (const resource of crisisResourcesForLocale(locale).resources) {
        const key = `mentalHealth.crisisResource.${resource.id}.name`;
        expect(t(key), `${locale} ${key}`).not.toBe(key);
      }
    }
  });

  it("promises no more than the operators do, in every language", () => {
    const FREE =
      /free|kostenlos|gratis|gratuit|kostenfrei|bezpłat|бесплат|무료|免费|ücretsiz/i;
    const name = (locale: (typeof locales)[number], id: string) =>
      getServerTranslator(locale).t(`mentalHealth.crisisResource.${id}.name`);
    const phone = /phone|telefon|teléfono|téléphone|전화|телефон|电话/i;
    const europe = /europ|유럽|Европ|欧洲|avrupa/i;
    for (const locale of locales) {
      // The matcher knows the word in every language: this line is free.
      expect(name(locale, "telefonSeelsorge"), locale).toMatch(FREE);
      // 143.ch: "Je nach Telefonanbieter:in können Gebühren anfallen."
      expect(name(locale, "dargeboteneHand"), locale).not.toMatch(FREE);
      // nummergegenkummer.de: Monday to Saturday, 14:00 to 20:00.
      expect(name(locale, "nummerGegenKummer"), locale).toMatch(
        /(14|2 pm).*(20|8 pm)/,
      );
      // cvv.org.br: 188 answers around the clock, the chat has hours.
      expect(name(locale, "cvv"), locale).toMatch(phone);
      // 116 123 is no worldwide number.
      expect(name(locale, "euEmotionalSupport"), locale).toMatch(europe);
    }
  });
});
