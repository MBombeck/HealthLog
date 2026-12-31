/**
 * Turkish has four letters i: "i"/"İ" and "ı"/"I". `toLowerCase()`, the `i`
 * flag of a pattern and Unicode decomposition know the English pair only, so
 * every place that compares names, words or search text without regard to case
 * is run here with a Turkish word in both cases.
 */
import { describe, expect, it, vi } from "vitest";

import { filterMarkerRows } from "@/components/labs/lab-list-filters";
import type { MarkerRow } from "@/components/labs/lab-list-rows";
import { filterSymptomChips } from "@/components/symptoms/symptom-chip-filter";
import { applyCitationGuard } from "@/lib/ai/coach/medication-extract-prompt";
import { soundsDistressed } from "@/lib/ai/coach/crisis/language";
import { normaliseSearchText } from "@/lib/command-palette/rank";
import { parsePlaces } from "@/lib/dawarich/client";
import { specialtyKey } from "@/lib/encounters/preparation";
import { matchesProcedureQuery } from "@/lib/encounters/procedures";
import { capitalise } from "@/lib/i18n/capitalise";
import { foldForMatch } from "@/lib/i18n/fold-for-match";
import { foldLabel } from "@/lib/i18n/fold-label";
import { anyTurkishI, foldTurkishI, lowerForMatch } from "@/lib/i18n/turkish-i";
import type { MarkerIndex } from "@/lib/labs/marker-name-match";
import { resolveByOwnNames } from "@/lib/labs/marker-name-match";
import { nutrientChannelName } from "@/lib/insights/correlation-channels";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { readLabNumber } from "@/lib/labs/lab-text-parser";
import { parseReferenceRange } from "@/lib/labs/parse-reference-range";
import { medicationCategoryOptions } from "@/lib/medications/category-filter";
import { matchesMedicationFilters } from "@/lib/medications/medication-list-filters";
import { loadPractitionerSuggestions } from "@/lib/practitioners/suggestions";
import { foldForMatch as foldForSearch, markMatches } from "@/lib/search/match";
import { HELP_WORDS } from "@/lib/telegram-bare-words";
import { INTAKE_KEYWORD } from "@/lib/telegram-typed-words";

/** The same words small, in Turkish capitals, and typed without the dots. */
const PAIRS: ReadonlyArray<[string, string]> = [
  ["ilaç", "İLAÇ"],
  ["kırmızı", "KIRMIZI"],
  ["ışık", "IŞIK"],
  ["dinlenme sıklığı", "DİNLENME SIKLIĞI"],
];

describe("the folds", () => {
  it.each(PAIRS)("%s and %s are one word", (small, capitals) => {
    expect(lowerForMatch(capitals)).toBe(lowerForMatch(small));
    expect(foldForMatch(capitals)).toBe(foldForMatch(small));
    expect(foldLabel(capitals)).toBe(foldLabel(small));
    expect(normaliseSearchText(capitals)).toBe(normaliseSearchText(small));
  });

  it("leaves the length of the text alone", () => {
    expect(foldTurkishI("İıIi")).toBe("iiIi");
  });

  it("lets a pattern read all four letters, inside a class as well", () => {
    const pattern = new RegExp(`^${anyTurkishI("ılı[cçi]")}$`, "i");
    for (const text of ["ılıc", "ILIÇ", "İLİÇ", "ilii"]) {
      expect(pattern.test(text), text).toBe(true);
    }
    // An escape is no letter: `\i` stays what it was written as.
    expect(anyTurkishI("\\bi")).toBe("\\b[iıİ]");
  });
});

describe("the first letter of a sentence", () => {
  it("is the capital of the reader's language", () => {
    expect(capitalise("ilaçlar", "tr")).toBe("İlaçlar");
    expect(capitalise("ilk", "de")).toBe("Ilk");
  });
});

describe("the lists that filter as a person types", () => {
  it("finds a symptom", () => {
    const list = [
      { id: "a", label: "Işığa duyarlılık" },
      { id: "b", label: "İştahsızlık" },
    ];
    const ids = (q: string) => filterSymptomChips(list, q, []).map((d) => d.id);
    expect(ids("ışığa")).toEqual(["a"]);
    expect(ids("isiga")).toEqual(["a"]);
    expect(ids("iştah")).toEqual(["b"]);
    expect(ids("İŞTAH")).toEqual(["b"]);
  });

  it("finds a medication", () => {
    const med = { name: "İnderal 40 mg", category: "HEART", courses: [] };
    for (const q of ["inderal", "İNDERAL", "INDERAL"]) {
      expect(matchesMedicationFilters(med, { q }), q).toBe(true);
    }
  });

  it("finds a lab value", () => {
    const row = {
      key: "bm:1",
      analyte: "Açlık insülini",
      panel: null,
      latest: { takenAt: "2026-09-01T12:00:00.000Z" },
    } as unknown as MarkerRow;
    expect(filterMarkerRows([row], { q: "AÇLIK İNS" })).toHaveLength(1);
  });

  it("finds a place", () => {
    const places = [{ id: 1, name: "Işık Kliniği" }];
    expect(parsePlaces(places, "ışık kliniği")).toHaveLength(1);
    expect(parsePlaces(places, "IŞIK")).toHaveLength(1);
  });

  it("finds a procedure", () => {
    const item = { bodySite: "Sağ ALIN", reason: "KIRIK", laterality: null };
    expect(matchesProcedureQuery(item, { q: "alın kırık" }, () => [])).toBe(
      true,
    );
  });

  it("marks the letters it found, at their place", () => {
    expect(markMatches("KIRMIZI İlaç", "ilaç")).toEqual([[8, 12]]);
  });
});

describe("names that must be one name", () => {
  it("reads one specialty", () => {
    expect(specialtyKey("İç Hastalıkları")).toBe(
      specialtyKey("iç hastalıkları"),
    );
    expect(specialtyKey("DERİ HASTALIKLARI")).toBe(
      specialtyKey("Deri hastalıkları"),
    );
  });

  it("offers one specialty once", async () => {
    const row = (specialty: string) => ({
      userId: "u",
      name: "p",
      practice: null,
      specialty,
      location: null,
      locationEncrypted: null,
      phone: null,
      phoneEncrypted: null,
    });
    const prisma = {
      practitioner: {
        findMany: vi
          .fn()
          .mockResolvedValue([row("İç Hastalıkları"), row("iç hastalıkları")]),
      },
    };
    const { body } = await loadPractitionerSuggestions(
      prisma as unknown as Parameters<typeof loadPractitionerSuggestions>[0],
      "u",
    );
    expect(body.specialties).toEqual(["İç Hastalıkları"]);
  });

  it("matches a lab value to its marker", () => {
    const marker = {
      id: "m",
      name: "Açlık insülini",
      unit: "",
      units: [],
      hidden: false,
    };
    expect(
      resolveByOwnNames(
        { markers: [marker], aliases: [] } as unknown as MarkerIndex,
        "AÇLIK İNSÜLİNİ",
      )?.marker.id,
    ).toBe("m");
  });

  it("keeps a medication the message named in capitals", () => {
    const kept = applyCitationGuard(
      { name: "İnderal", dose: "40 mg" } as unknown as Parameters<
        typeof applyCitationGuard
      >[0],
      "her sabah İNDERAL 40 MG alıyorum",
    );
    expect(kept.name).toBe("İnderal");
    expect(kept.dose).toBe("40 mg");
  });
});

describe("words the app has to hear", () => {
  it.each(["İNTİHAR", "intihar", "INTIHAR", "Kendimi öldüreceğim"])(
    "hears distress in %s",
    (text) => expect(soundsDistressed(text)).toBe(true),
  );

  it.each(["yardım", "YARDIM", "Yardım"])("hears %s as help", (text) => {
    expect(HELP_WORDS).toContain(foldForMatch(text));
  });
});

describe("a dose typed to the bot", () => {
  it.each(["aldım İnderal", "ALDIM İnderal", "aldim", "taken X"])(
    "takes %s as a dose",
    (text) => expect(INTAKE_KEYWORD.test(text)).toBe(true),
  );

  it.each(["aldımsa İnderal", "aldıması", "takenaway"])(
    "does not take %s for one",
    (text) => expect(INTAKE_KEYWORD.test(text)).toBe(false),
  );
});

describe("the search page", () => {
  it.each(PAIRS)("compares %s and %s as one word", (small, capitals) => {
    expect(foldForSearch(capitals)).toBe(foldForSearch(small));
  });
});

describe("a Turkish lab sheet", () => {
  it("reads the decimal comma", () => {
    expect(readLabNumber("5,4", null)?.value).toBe(5.4);
  });

  it.each([
    ["3,5 - 5,0", 3.5, 5],
    ["3,5 ile 5,0", 3.5, 5],
    ["Referans aralığı: 3,5 - 5,0", 3.5, 5],
    ["REFERANS ARALIĞI 3,5 - 5,0", 3.5, 5],
    ["en fazla 5,0", null, 5],
    ["EN AZ 3,5", 3.5, null],
    ["en az 3,5 en fazla 5,0", 3.5, 5],
    ["en az 3,5 mg/dL, en çok 5,0 mg/dL", 3.5, 5],
    ["5,0'dan küçük", null, 5],
    ["5,0’DAN KÜÇÜK", null, 5],
    ["5,0'dan büyük", 5, null],
    ["200 mg/dL'den düşük", null, 200],
    ["5,0 altında", null, 5],
    ["3,5 ve üzeri", 3.5, null],
    ["Referans: 40 mg/dL üstü", 40, null],
    // No bound is better than a guessed one.
    ["5,0'dan sonra", null, null],
    ["5,0", null, null],
  ])("reads the range %s", (text, low, high) => {
    const range = parseReferenceRange(text);
    expect(range).toMatchObject({ low, high });
  });
});

describe("the order of a list", () => {
  it("sorts by the reader's alphabet", () => {
    const meds = ["Çarpıntı", "Cilt", "Işın", "İdrar", "Hormon"].map(
      (categoryLabel, i) => ({ category: `custom_${i}`, categoryLabel }),
    );
    expect(
      medicationCategoryOptions(meds, (key) => key, "tr").map((o) => o.label),
    ).toEqual(["Cilt", "Çarpıntı", "Hormon", "Işın", "İdrar"]);
  });
});

it("words a nutrient inside a sentence with one plain i", () => {
  const { t } = getServerTranslator("tr");
  expect(nutrientChannelName("NUTRIENT:iodine", t, "tr")).toBe("iyot alımı");
});
