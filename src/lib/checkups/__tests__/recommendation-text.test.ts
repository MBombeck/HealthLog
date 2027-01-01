import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { RECOMMENDATION_IDS } from "@/lib/checkups/recommendation-rules";
import {
  recommendationMeta,
  recommendationName,
} from "@/lib/checkups/recommendation-text";
import {
  resolveCheckupRecommendations,
  type CheckupRecommendation,
} from "@/lib/checkups/recommendations";
import { getServerTranslator } from "@/lib/i18n/server-translator";

const LOCALES = readdirSync(join(process.cwd(), "messages")).map((file) =>
  file.replace(".json", ""),
);

function listed(
  choice: "DE" | "US",
  ageYears: number,
  sex: string,
): Map<string, CheckupRecommendation> {
  const { items } = resolveCheckupRecommendations({
    choice,
    reminders: [],
    hidden: [],
    nameOf: ({ id }) => id,
    doses: new Map(),
    screening: {
      ageYears,
      sex,
      smokingStatus: null,
      detail: null,
      packYears: { value: null, status: "missing_inputs" },
      locale: "de",
      now: new Date("2026-12-30T12:00:00.000Z"),
    },
  });
  return new Map(items.map((item) => [item.id, item]));
}

describe("recommendationMeta", () => {
  it("opens with the capital of the language", () => {
    const tr = getServerTranslator("tr").t;
    const german = listed("DE", 60, "FEMALE");
    const line = recommendationMeta(german.get("skin_cancer")!, tr, "tr");
    expect(line.charAt(0)).toBe(line.charAt(0).toLocaleUpperCase("tr-TR"));
    const lower = (key: string) =>
      key.includes("cadence") ? "iki yılda bir" : "";
    expect(recommendationMeta(german.get("dental")!, lower, "tr")).toMatch(
      /^İki yılda bir/,
    );
  });

  it("words the rhythm and the ages", () => {
    const de = getServerTranslator("de").t;
    const en = getServerTranslator("en").t;
    const german = listed("DE", 60, "FEMALE");
    const line = (id: string) => recommendationMeta(german.get(id)!, de, "de");
    expect(line("skin_cancer")).toBe("Alle 2 Jahre, ab 35");
    expect(line("breast_exam")).toBe("Jährlich, ab 30");
    expect(line("bowel_cancer")).toBe("Alle 2 oder 10 Jahre, ab 50");
    expect(line("mammography")).toBe("Alle 2 Jahre, 50-75");
    expect(line("dental")).toBe("Alle 6 Monate");
    expect(line("zoster_vaccine")).toBe("2 Dosen, ab 60");
    const young = listed("DE", 22, "FEMALE");
    expect(recommendationMeta(young.get("check_up")!, de, "de")).toBe(
      "Einmalig, 18-34",
    );
    expect(recommendationMeta(young.get("chlamydia")!, de, "de")).toBe(
      "Jährlich, unter 25",
    );
    const us = listed("US", 30, "FEMALE");
    expect(recommendationMeta(us.get("blood_pressure")!, en, "en")).toBe(
      "Every 3 to 5 years, 18 to 39",
    );
    // No interval at the source: the ages stand alone and say so.
    expect(recommendationMeta(us.get("hiv")!, en, "en")).toBe("Ages 15 to 65");
    const youngUs = listed("US", 22, "FEMALE");
    expect(
      recommendationMeta(youngUs.get("chlamydia_gonorrhea")!, en, "en"),
    ).toBe("Under 25, if sexually active");
  });
});

describe("the names", () => {
  it("calls the cervical screening by the test it asks for", () => {
    const de = getServerTranslator("de").t;
    const name = (country: "DE" | "US", age: number) =>
      recommendationName(
        listed(country, age, "FEMALE").get("cervical_cancer")!,
        de,
      );
    expect(name("DE", 25)).toBe("Pap-Test");
    expect(name("DE", 40)).toBe("Pap- und HPV-Test");
    expect(name("US", 25)).toBe("Pap-Test");
    expect(name("US", 40)).toBe("Pap- oder HPV-Test");
  });

  it("reads every locale", () => {
    expect(LOCALES.length).toBeGreaterThanOrEqual(11);
  });

  it.each(LOCALES)("%s names every recommendation, each its own", (locale) => {
    const messages = JSON.parse(
      readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8"),
    );
    const names = messages.checkups.recommendations.names;
    expect(Object.keys(names).sort()).toEqual([...RECOMMENDATION_IDS].sort());
    const { cervical_cancer: tests, ...rest } = names;
    expect(Object.keys(tests).sort()).toEqual(["pap", "pap_hpv", "pap_or_hpv"]);
    const all = [...Object.values(rest), ...Object.values(tests)];
    expect(new Set(all).size).toBe(all.length);
  });
});
