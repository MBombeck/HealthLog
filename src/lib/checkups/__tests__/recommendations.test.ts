/**
 * Which recommended check-ups apply: every rule at its age borders and per
 * sex, the vaccination log, the reminder made from one, the put-away ones and
 * the country.
 */
import { describe, expect, it } from "vitest";

import {
  RECOMMENDATION_IDS,
  RECOMMENDATION_RULES,
  recommendationAntigen,
  type RecommendationId,
} from "@/lib/checkups/recommendation-rules";
import {
  defaultRecommendationCountry,
  resolveCheckupRecommendations,
  type AntigenDoses,
  type RecommendationInput,
  type RecommendationReminder,
} from "@/lib/checkups/recommendations";
import type { AntigenSlug } from "@/lib/vaccinations/vaccine-catalog";
import type { TobaccoDetailValue } from "@/lib/validations/life-circumstances";
import { INTERVAL_PRESETS } from "@/components/measurement-reminders/checkups/reminder-form";

const NOW = new Date("2026-12-30T12:00:00.000Z");

type Over = Partial<Omit<RecommendationInput, "screening">> &
  Partial<RecommendationInput["screening"]>;

function resolve(over: Over = {}) {
  const { choice, reminders, hidden, doses, nameOf, ...screening } = over;
  return resolveCheckupRecommendations({
    choice: choice ?? null,
    reminders: reminders ?? [],
    hidden: hidden ?? [],
    nameOf: nameOf ?? (({ id }) => `name of ${id}`),
    doses: doses === undefined ? new Map() : doses,
    screening: {
      ageYears: 40,
      sex: "FEMALE",
      smokingStatus: null,
      detail: null,
      packYears: { value: null, status: "missing_inputs" },
      locale: "de",
      now: NOW,
      ...screening,
    },
  });
}
const ids = (over: Over) => resolve(over).items.map((item) => item.id);
const cadenceOf = (id: RecommendationId, over: Over) =>
  resolve(over).items.find((item) => item.id === id)?.cadence;

function reminder(
  over: Partial<RecommendationReminder>,
): RecommendationReminder {
  return {
    label: "Something else",
    recommendationId: null,
    vaccinationAntigen: null,
    intervalDays: null,
    rrule: null,
    lastSatisfiedAt: null,
    ...over,
  };
}
const dose = (iso: string, position = 1): AntigenDoses => ({
  latestAt: new Date(iso),
  position,
});
const log = (...entries: Array<[AntigenSlug, AntigenDoses]>) =>
  new Map(entries);

const SMOKER = {
  smokingStatus: "CURRENT",
  detail: {
    schema: 1,
    products: ["cigarettes"],
    cigarettesPerDay: 20,
    startYear: 1980,
    quitMonth: null,
    secondhandSmoke: null,
  } satisfies TobaccoDetailValue,
  packYears: { value: 30, status: "computed" } as const,
};

/**
 * [country, id, sex, first age, last age]. Ages outside are checked one year
 * past each border. Written out by hand, not derived from the table.
 */
const BORDERS: ReadonlyArray<
  ["DE" | "US", RecommendationId, "FEMALE" | "MALE", number, number | null]
> = [
  ["DE", "check_up", "MALE", 18, null],
  ["DE", "skin_cancer", "MALE", 35, null],
  ["DE", "bowel_cancer", "MALE", 50, null],
  ["DE", "bowel_cancer", "FEMALE", 50, null],
  ["DE", "cervical_cancer", "FEMALE", 20, null],
  ["DE", "breast_exam", "FEMALE", 30, null],
  ["DE", "mammography", "FEMALE", 50, 75],
  ["DE", "prostate_cancer", "MALE", 45, null],
  ["DE", "aaa_ultrasound", "MALE", 65, null],
  ["DE", "dental", "MALE", 18, null],
  ["DE", "chlamydia", "FEMALE", 18, 24],
  ["DE", "td_vaccine", "MALE", 18, null],
  ["DE", "influenza_vaccine", "MALE", 60, null],
  ["DE", "pneumococcal_vaccine", "MALE", 60, null],
  ["DE", "zoster_vaccine", "MALE", 60, null],
  ["DE", "rsv_vaccine", "MALE", 75, null],
  ["DE", "covid_vaccine", "MALE", 75, null],
  ["US", "blood_pressure", "MALE", 18, null],
  ["US", "bowel_cancer", "MALE", 45, 75],
  ["US", "cervical_cancer", "FEMALE", 21, 65],
  ["US", "mammography", "FEMALE", 40, 74],
  ["US", "osteoporosis", "FEMALE", 65, null],
  ["US", "hepatitis_c", "MALE", 18, 79],
  ["US", "hiv", "MALE", 18, 65],
  ["US", "chlamydia_gonorrhea", "FEMALE", 18, 24],
];

describe("ages", () => {
  it.each(BORDERS)("%s %s, %s, %i to %s", (choice, id, sex, first, last) => {
    expect(ids({ choice, sex, ageYears: first })).toContain(id);
    expect(ids({ choice, sex, ageYears: first - 1 })).not.toContain(id);
    expect(ids({ choice, sex, ageYears: last ?? 100 })).toContain(id);
    if (last !== null) {
      expect(ids({ choice, sex, ageYears: last + 1 })).not.toContain(id);
    }
  });

  it.each([
    ["DE", 50, 75],
    ["US", 50, 80],
  ] as const)("the lung CT, %s, %i to %i", (choice, first, last) => {
    const at = (ageYears: number) => ids({ choice, ageYears, ...SMOKER });
    expect(at(first)).toContain("lung_ldct");
    expect(at(last)).toContain("lung_ldct");
    expect(at(first - 1)).not.toContain("lung_ldct");
    expect(at(last + 1)).not.toContain("lung_ldct");
  });

  it("covers every id of the table", () => {
    const covered = new Set<string>([...BORDERS.map((row) => row[1])]);
    covered.add("lung_ldct");
    expect([...covered].sort()).toEqual([...RECOMMENDATION_IDS].sort());
  });

  it("changes the rhythm where the rule does", () => {
    const months = (id: RecommendationId, over: Over) => {
      const cadence = cadenceOf(id, over);
      return cadence?.kind === "interval"
        ? cadence.options.map((option) => option.everyMonths)
        : cadence?.kind;
    };
    expect(months("check_up", { ageYears: 34 })).toBe("once");
    expect(months("check_up", { ageYears: 35 })).toEqual([36]);
    expect(months("cervical_cancer", { ageYears: 34 })).toEqual([12]);
    expect(months("cervical_cancer", { ageYears: 35 })).toEqual([36]);
    const us = { choice: "US" } as const;
    expect(months("cervical_cancer", { ...us, ageYears: 29 })).toEqual([36]);
    expect(months("cervical_cancer", { ...us, ageYears: 30 })).toEqual([
      36, 60,
    ]);
    expect(months("blood_pressure", { ...us, ageYears: 39 })).toEqual([36]);
    expect(months("blood_pressure", { ...us, ageYears: 40 })).toEqual([12]);
  });

  it("lists nothing for a child", () => {
    expect(resolve({ ageYears: 17 })).toMatchObject({
      missing: [],
      items: [],
      hidden: [],
    });
  });

  it("never lists one check-up twice", () => {
    for (const choice of ["DE", "US"] as const) {
      for (const sex of ["FEMALE", "MALE", "OTHER"]) {
        for (let ageYears = 18; ageYears < 100; ageYears++) {
          const listed = ids({ choice, sex, ageYears, ...SMOKER });
          expect(new Set(listed).size).toBe(listed.length);
        }
      }
    }
  });
});

describe("sex", () => {
  it("lists the other sex's check-ups to neither", () => {
    const woman = ids({ ageYears: 66, sex: "FEMALE" });
    const man = ids({ ageYears: 66, sex: "MALE" });
    for (const id of ["cervical_cancer", "breast_exam", "mammography"]) {
      expect(woman).toContain(id);
      expect(man).not.toContain(id);
    }
    for (const id of ["prostate_cancer", "aaa_ultrasound"]) {
      expect(man).toContain(id);
      expect(woman).not.toContain(id);
    }
  });

  it("includes the organ check-ups for OTHER, and only those", () => {
    const listed = ids({ ageYears: 66, sex: "OTHER" });
    for (const id of [
      "cervical_cancer",
      "breast_exam",
      "mammography",
      "prostate_cancer",
      "skin_cancer",
    ]) {
      expect(listed).toContain(id);
    }
    expect(listed).not.toContain("aaa_ultrasound");
    expect(ids({ ageYears: 20, sex: "OTHER" })).not.toContain("chlamydia");
  });
});

describe("the two hints", () => {
  it("prints the ages the hint is given by", () => {
    const ages = RECOMMENDATION_RULES.filter((rule) => rule.hint).map(
      ({ country, id, minAge, maxAge }) => [country, id, minAge, maxAge],
    );
    expect(ages).toEqual([
      ["DE", "aaa_ultrasound", 65, null],
      ["DE", "lung_ldct", 50, 75],
      ["US", "aaa_ultrasound", 65, 75],
      ["US", "lung_ldct", 50, 80],
    ]);
  });

  it("leaves the lung CT out without the smoking answers", () => {
    expect(ids({ ageYears: 60 })).not.toContain("lung_ldct");
    expect(ids({ ageYears: 60, ...SMOKER })).toContain("lung_ldct");
  });

  it("asks a US man whether he ever smoked", () => {
    const man = { choice: "US", sex: "MALE", ageYears: 66 } as const;
    expect(ids(man)).not.toContain("aaa_ultrasound");
    expect(ids({ ...man, ...SMOKER })).toContain("aaa_ultrasound");
    expect(ids({ ...man, smokingStatus: "NEVER" })).not.toContain(
      "aaa_ultrasound",
    );
  });
});

describe("profile", () => {
  it("names what is missing and lists nothing", () => {
    expect(resolve({ ageYears: null })).toMatchObject({
      missing: ["birthDate"],
      items: [],
    });
    expect(resolve({ sex: null })).toMatchObject({
      missing: ["sex"],
      items: [],
    });
    expect(resolve({ sex: null, ageYears: null }).missing).toEqual([
      "birthDate",
      "sex",
    ]);
  });
});

describe("country", () => {
  it("follows the account language, off for a language without one", () => {
    expect(defaultRecommendationCountry("de")).toBe("DE");
    expect(defaultRecommendationCountry("en")).toBe("US");
    for (const locale of ["fr", "es", "it", "pl", "nl", "ru", "ko"]) {
      expect(defaultRecommendationCountry(locale)).toBe("off");
    }
  });

  it("keeps only the two hints for a language without a country", () => {
    const man = { locale: "fr", sex: "MALE", ageYears: 66, ...SMOKER };
    expect(resolve(man).country).toBe("off");
    expect(ids(man)).toEqual(["aaa_ultrasound", "lung_ldct"]);
    expect(resolve({ ...man, ageYears: null }).missing).toEqual([]);
  });

  it("lists nothing at all once switched off", () => {
    for (const locale of ["de", "en", "fr"]) {
      expect(
        resolve({
          choice: "off",
          locale,
          sex: "MALE",
          ageYears: 66,
          ...SMOKER,
        }),
      ).toEqual({ country: "off", missing: [], items: [], hidden: [] });
    }
  });

  it("never mixes two countries", () => {
    for (const choice of ["DE", "US"] as const) {
      // The language of the account must not leak into the chosen country.
      const locale = choice === "DE" ? "en" : "de";
      const { items } = resolve({ choice, locale, ageYears: 60, ...SMOKER });
      const urls = new Set(
        RECOMMENDATION_RULES.filter((rule) => rule.country === choice).map(
          (rule) => rule.source.url,
        ),
      );
      expect(items.length).toBeGreaterThan(5);
      for (const item of items) expect(urls).toContain(item.source.url);
    }
  });
});

describe("a reminder made from one", () => {
  it("takes the row away, and its deletion brings it back", () => {
    const made = [reminder({ recommendationId: "dental", intervalDays: 180 })];
    expect(ids({ reminders: made })).not.toContain("dental");
    expect(ids({ reminders: made })).toContain("skin_cancer");
    expect(ids({ reminders: [] })).toContain("dental");
  });

  it("a one-time check-up that is done covers the one-time rule only", () => {
    const done = [
      reminder({ recommendationId: "check_up", lastSatisfiedAt: NOW }),
    ];
    expect(ids({ ageYears: 34, reminders: done })).not.toContain("check_up");
    expect(ids({ ageYears: 35, reminders: done })).toContain("check_up");
    const open = [reminder({ recommendationId: "check_up" })];
    expect(ids({ ageYears: 35, reminders: open })).not.toContain("check_up");
  });

  it("counts one typed by hand under exactly its name", () => {
    const typed = (label: string) =>
      ids({
        reminders: [reminder({ label, intervalDays: 365 })],
        nameOf: ({ id }) => (id === "dental" ? "Zahnvorsorge" : id),
      });
    expect(typed(" zahnvorsorge ")).not.toContain("dental");
    expect(typed("Zahnvorsorge beim Hausarzt")).toContain("dental");
  });

  it("counts a planned booster of the same antigen", () => {
    const planned = [
      reminder({ vaccinationAntigen: "tetanus", intervalDays: 3650 }),
    ];
    expect(ids({ reminders: planned })).not.toContain("td_vaccine");
  });
});

describe("the vaccination log", () => {
  it("lists a booster until every antigen of it holds", () => {
    expect(ids({ doses: log() })).toContain("td_vaccine");
    const recent = dose("2017-01-15T00:00:00.000Z");
    expect(ids({ doses: log(["tetanus", recent]) })).toContain("td_vaccine");
    const both = log(["tetanus", recent], ["diphtheria", recent]);
    expect(ids({ doses: both })).not.toContain("td_vaccine");
    const old = dose("2016-12-29T00:00:00.000Z");
    expect(
      ids({ doses: log(["tetanus", old], ["diphtheria", old]) }),
    ).toContain("td_vaccine");
  });

  it("counts the doses of a one-time vaccination", () => {
    const at = (doses: Map<AntigenSlug, AntigenDoses>) =>
      ids({ ageYears: 66, doses });
    const first = dose("2010-01-01T00:00:00.000Z");
    expect(at(log(["pneumococcal", first]))).not.toContain(
      "pneumococcal_vaccine",
    );
    expect(at(log(["herpes-zoster", first]))).toContain("zoster_vaccine");
    expect(
      at(log(["herpes-zoster", dose("2010-06-01T00:00:00.000Z", 2)])),
    ).not.toContain("zoster_vaccine");
  });

  it("offers the second dose after the first settled its reminder", () => {
    const reminders = [
      reminder({
        recommendationId: "zoster_vaccine",
        vaccinationAntigen: "herpes-zoster",
        lastSatisfiedAt: NOW,
      }),
    ];
    const first = log(["herpes-zoster", dose("2026-12-01T00:00:00.000Z")]);
    const person = { ageYears: 66, reminders };
    expect(ids({ ...person, doses: first })).toContain("zoster_vaccine");
    // Marked done by hand with nothing in the log: the person's word stands.
    expect(ids({ ...person, doses: log() })).not.toContain("zoster_vaccine");
  });

  it("lists no vaccination while the log is off", () => {
    const listed = ids({ ageYears: 80, doses: null });
    expect(listed.filter((id) => id.endsWith("_vaccine"))).toEqual([]);
    expect(listed).toContain("dental");
  });

  it("keys the reminder on the antigen a dose clears", () => {
    expect(recommendationAntigen("td_vaccine")).toBe("tetanus");
    expect(recommendationAntigen("dental")).toBeNull();
    expect(recommendationAntigen(null)).toBeNull();
  });
});

describe("put away", () => {
  it("moves a row to the hidden ones and back", () => {
    const away = resolve({ hidden: ["dental", "prostate_cancer"] });
    expect(away.items.map((item) => item.id)).not.toContain("dental");
    // Only what applies: the prostate row was put away under another sex.
    expect(away.hidden.map((item) => item.id)).toEqual(["dental"]);
    expect(resolve({ hidden: [] }).hidden).toEqual([]);
    expect(ids({ hidden: [] })).toContain("dental");
  });
});

describe("the table", () => {
  it("prefills a rhythm the reminder form offers by name", () => {
    for (const sex of ["FEMALE", "MALE"]) {
      for (const choice of ["DE", "US"] as const) {
        for (let ageYears = 18; ageYears < 90; ageYears++) {
          for (const item of resolve({ sex, choice, ageYears, ...SMOKER })
            .items) {
            if (item.intervalDays === null) continue;
            expect(INTERVAL_PRESETS as readonly number[]).toContain(
              item.intervalDays,
            );
          }
        }
      }
    }
  });

  it("names an official source for every rule", () => {
    const official = {
      DE: ["www.g-ba.de", "gesund.bund.de", "www.rki.de"],
      US: ["uspstf.ahrq.gov"],
    };
    for (const rule of RECOMMENDATION_RULES) {
      const { protocol, host } = new URL(rule.source.url);
      expect(protocol).toBe("https:");
      expect(official[rule.country]).toContain(host);
    }
  });
});
