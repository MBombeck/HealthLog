import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { RECOMMENDATION_IDS } from "@/lib/checkups/recommendation-rules";
import { recommendationMeta } from "@/lib/checkups/recommendation-text";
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
    nameOf: (id) => id,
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
  it("words the rhythm and the ages", () => {
    const de = getServerTranslator("de").t;
    const en = getServerTranslator("en").t;
    const german = listed("DE", 60, "FEMALE");
    const line = (id: string) => recommendationMeta(german.get(id)!, de);
    expect(line("skin_cancer")).toBe("Alle 2 Jahre, ab 35");
    expect(line("breast_exam")).toBe("Jährlich, ab 30");
    expect(line("bowel_cancer")).toBe("Alle 2 oder 10 Jahre, ab 50");
    expect(line("mammography")).toBe("Alle 2 Jahre, 50 bis 75 Jahre");
    expect(line("dental")).toBe("Alle 6 Monate");
    expect(line("zoster_vaccine")).toBe("2 Dosen, ab 60");
    const young = listed("DE", 22, "FEMALE");
    expect(recommendationMeta(young.get("check_up")!, de)).toBe(
      "Einmalig, 18 bis 34 Jahre",
    );
    expect(recommendationMeta(young.get("chlamydia")!, de)).toBe(
      "Jährlich, bis 24 Jahre, wenn sexuell aktiv",
    );
    const us = listed("US", 30, "FEMALE");
    expect(recommendationMeta(us.get("blood_pressure")!, en)).toBe(
      "Every 3 to 5 years, ages 18 to 39",
    );
    // No interval at the source: the line starts with the ages.
    expect(recommendationMeta(us.get("hiv")!, en)).toBe("Ages 15 to 65");
  });
});

describe("the names", () => {
  it("reads every locale", () => {
    expect(LOCALES.length).toBeGreaterThanOrEqual(11);
  });

  it.each(LOCALES)("%s names every recommendation, each its own", (locale) => {
    const messages = JSON.parse(
      readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8"),
    );
    const names = messages.checkups.recommendations.names;
    expect(Object.keys(names).sort()).toEqual([...RECOMMENDATION_IDS].sort());
    expect(new Set(Object.values(names)).size).toBe(RECOMMENDATION_IDS.length);
  });
});
