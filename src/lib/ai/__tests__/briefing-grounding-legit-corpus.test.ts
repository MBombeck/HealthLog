/**
 * Numbers a briefing writes honestly must pass the number check, in the way
 * the reader's language writes them; invented ones must still fail. And every
 * figure the guideline section of the prompt states is one the check admits.
 */
import { describe, expect, it } from "vitest";

import { findUngroundedBriefingNumbers } from "@/lib/ai/briefing-grounding";
import { findUnverifiedCoachNumbers } from "@/lib/ai/coach/coach-prose-grounding";
import {
  refusedProseNumbers,
  tokenizeMagnitudes,
} from "@/lib/ai/prose-numbers";
import {
  GUIDELINE_SOURCE_YEARS,
  GUIDELINE_TARGET_VALUES,
  GUIDELINE_TARGETS_SECTION,
} from "@/lib/ai/prompts/guideline-targets";
import type { Locale } from "@/lib/i18n/config";
import type { AggregatedFeatures, SignalOfDay } from "@/lib/insights/features";

const weight: SignalOfDay = {
  metric: "weight",
  label: "Weight",
  latest: 82.4,
  latestDaysAgo: 0,
  avg7: 82.9,
  avg30: 83.6,
  deltaVs7: -0.5,
  deltaVs30: -1.2,
  spread30: 0.6,
  outsideNormalSwing: true,
  emergingTrend: "falling",
  recentAnomaly: null,
};

const features = {
  activity: { avg7: 8512, avg30: 7990, latest: 9120 },
  sleep: { avg7: 452, avg30: 441, latest: 467 },
  medications: [{ complianceRate: 92.9 }],
} as unknown as AggregatedFeatures;

function ungrounded(paragraph: string, locale: Locale) {
  return findUngroundedBriefingNumbers(
    { paragraph },
    [weight],
    features,
    undefined,
    locale,
  ).map((f) => f.source);
}

const LEGIT: Array<[Locale, string]> = [
  ["en", "You averaged 8,512 steps a day this week."],
  ["de", "Diese Woche waren es im Schnitt 8.512 Schritte am Tag."],
  ["de", "Diese Woche waren es im Schnitt 8 512 Schritte am Tag."],
  ["de", "You averaged 8,512 steps a day this week."],
  ["en", "You slept 7.8 hours last night (7 h 47 min)."],
  ["de", "Du hast 7,8 Stunden geschlafen (7 h 47 min)."],
  ["en", "Your blood pressure stays below the 140/90 target."],
  ["en", "You are above the 8 000 steps reference."],
  ["de", "Du liegst über dem Richtwert von 8 000 Schritten."],
  ["en", "Your pulse sits inside the 60-100 bpm window."],
  ["en", "A BMI band of 18.5-24.9 is the broad reference."],
  ["en", "The broad BMI reference ends at 25."],
  ["de", "Das BMI-Band 18,5-24,9 ist die grobe Referenz."],
  ["de", "Seit dem 21.12. ist dein Gewicht 82,4 kg."],
  ["en", "Since 2026-12-15 your weight is 82.4 kg."],
  ["en", "Measured at 07:45, your weight was 82.4 kg."],
  ["en", "Adherence was 93 % this month."],
  ["en", "Your weight is 82.4 kg, down 1.2 kg on your monthly average."],
  ["en", "Your lowest weight in 2026 so far is 82.4 kg."],
  ["en", "Between 2024 and 2026, your weight settled at 82.4 kg."],
  ["de", "Seit 2025 liegt dein Gewicht bei 82,4 kg."],
  ["fr", "Depuis 2025, votre poids est de 82,4 kg."],
  ["ru", "В 2026 году ваш вес 82,4 kg."],
  ["ko", "2026년 체중은 82.4 kg이에요."],
  ["zh-CN", "2026年你的体重是 82.4 kg。"],
];

const INVENTED: Array<[Locale, string, string]> = [
  ["en", "Your weight dropped 6.4 kg this week.", "6.4"],
  ["de", "Dein Puls lag bei 72.", "72"],
  ["en", "You walked 12,345 steps yesterday.", "12,345"],
  ["de", "Du bist 12.345 Schritte gegangen.", "12.345"],
  ["en", "You slept 5.2 hours.", "5.2"],
  // A decimal written the English way closing a sentence is not a date. The
  // German reading refuses fewer tokens here, so it is the one reported.
  ["de", "Dein HbA1c lag bei 6.1.", "6"],
  ["de", "Average glucose was 5.6.", "5.6"],
  // The minute part of a sleep figure grounds a duration, not a bare number.
  ["en", "Your resting pulse was 47 today.", "47"],
  // A guideline target grounds itself, not the figures around it.
  ["en", "Your systolic pressure averaged 138.", "138"],
  ["de", "Dein Ruhepuls lag bei 99.", "99"],
  // A figure in the range of a year is a figure once a unit follows it.
  ["en", "You walked 1987 steps yesterday.", "1987"],
  ["en", "You burned 2050 kcal.", "2050"],
  ["en", "A 2050-calorie day.", "2050"],
  ["en", "You walked between 1950 and 2050 steps.", "1950"],
  ["en", "You burned 2050 to 2090 kcal.", "2050"],
  ["de", "Du bist 1987 Schritte gegangen.", "1987"],
  ["de", "Mit 1987 Schritten war es ruhig.", "1987"],
  ["de", "Du hast 2050 kcal verbraucht.", "2050"],
  ["fr", "Vous avez fait 1987 pas.", "1987"],
  ["es", "Has quemado 2050 calorías.", "2050"],
  ["it", "Hai fatto 1987 passi.", "1987"],
  ["nl", "Je zette 1987 stappen.", "1987"],
  ["pl", "Masz 1987 kroków.", "1987"],
  ["pt-BR", "Você deu 1987 passos.", "1987"],
  ["ru", "Вы прошли 1987 шагов.", "1987"],
  ["ko", "어제 1987걸음을 걸었어요.", "1987"],
  ["zh-CN", "你昨天走了1987步。", "1987"],
];

describe("the briefing number check reads honest numbers as written", () => {
  it.each(LEGIT)("[%s] admits: %s", (locale, paragraph) => {
    expect(ungrounded(paragraph, locale)).toEqual([]);
  });

  it.each(INVENTED)("[%s] still refuses: %s", (locale, paragraph, token) => {
    expect(ungrounded(paragraph, locale)).toContain(token);
  });
});

describe("the Coach check reads the same way", () => {
  const payloads = [{ aggregate: { avgSys30: 128, readings: 4 } }];

  it("refuses an invented decimal that closes a sentence", () => {
    expect(
      findUnverifiedCoachNumbers("Dein HbA1c lag bei 6.1.", payloads, "de").map(
        (f) => f.source,
      ),
    ).toContain("6");
  });

  it("admits a date introduced as one", () => {
    expect(
      findUnverifiedCoachNumbers(
        "Seit dem 21.12. lag dein Wert bei 128 mmHg.",
        payloads,
        "de",
      ),
    ).toEqual([]);
  });

  it("keeps a count apart from the value it counts", () => {
    expect(
      findUnverifiedCoachNumbers(
        "Du hattest 4 128 mmHg Werte.",
        payloads,
        "de",
      ),
    ).toEqual([]);
  });
});

describe("a space between a count and a value", () => {
  it.each([
    ["Du hattest 4 120 mmHg Werte.", [120, 4]],
    ["Es gab 3 100er Tage.", [3, 100]],
    ["Du bist 8 000 Schritte gegangen.", [8000]],
  ] as const)("%s", (text, values) => {
    expect(
      tokenizeMagnitudes(text, "de")
        .map((t) => t.value)
        .sort((a, b) => a - b),
    ).toEqual([...values].sort((a, b) => a - b));
  });
});

describe("the guideline section of the prompt", () => {
  const admitted = new Set<number>([
    ...GUIDELINE_TARGET_VALUES,
    ...GUIDELINE_SOURCE_YEARS,
  ]);
  it.each([
    ["en", GUIDELINE_TARGETS_SECTION.en],
    ["de", GUIDELINE_TARGETS_SECTION.de],
  ] as const)("states only GUIDELINE_TARGETS figures (%s)", (locale, text) => {
    const stray = refusedProseNumbers(
      text,
      locale,
      (value) => admitted.has(value) || value === 0,
    ).map((t) => t.raw);
    expect(stray).toEqual([]);
  });

  it("names every target it holds", () => {
    const stated = new Set<number>();
    refusedProseNumbers(GUIDELINE_TARGETS_SECTION.en, "en", (value) => {
      stated.add(value);
      return true;
    });
    for (const value of GUIDELINE_TARGET_VALUES) {
      expect(stated.has(value)).toBe(true);
    }
  });
});
