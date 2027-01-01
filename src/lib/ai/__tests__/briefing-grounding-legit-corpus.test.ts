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
import { getStrictInsightsSystemPrompt } from "@/lib/ai/prompts/insight-generator";
import {
  GUIDELINE_SOURCE_YEARS,
  GUIDELINE_TARGET_VALUES,
  GUIDELINE_TARGETS_SECTION,
} from "@/lib/ai/prompts/guideline-targets";
import { BP_TARGET_BANDS } from "@/lib/analytics/bp-targets";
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
  activity: { avg7: 8512, avg30: 7410, latest: 9120 },
  sleep: { avg7: 452, avg30: 441, latest: 467 },
  bloodPressure: { avgSys30: 126, avgDia30: 84 },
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
  ["en", "Your 126/84 sits just above the 120-129/70-79 target band."],
  [
    "de",
    "Dein Wert von 126/84 mmHg liegt nahe am Zielband 120-129/70-79 mmHg.",
  ],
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
  ["tr", "2026 yılında kilonuz 82,4 kg."],
  ["tr", "2025'ten beri kilonuz 82,4 kg."],
  // A year between two weights of one sentence is no end of a range.
  ["en", "Your weight went from 83.6 kg in 2025 to 82.4 kg this month."],
  ["fr", "Votre poids est passé de 83,6 kg en 2025 à 82,4 kg."],
  ["es", "Tu peso pasó de 83,6 kg en 2025 a 82,4 kg."],
  ["it", "Il peso è passato da 83,6 kg nel 2025 a 82,4 kg."],
  ["nl", "Je gewicht ging van 83,6 kg in 2025 tot 82,4 kg."],
  // Written dates, "May" among them.
  ["en", "On 6 May your weight was 82.4 kg."],
  ["en", "On May 6, your weight was 82.4 kg."],
  ["en", "On 6 may 2026 your weight was 82.4 kg."],
  ["de", "Am 6. Mai lag dein Gewicht bei 82,4 kg."],
  ["ko", "12월 21일 체중은 82.4 kg이에요."],
  ["zh-CN", "12月21日你的体重是 82.4 kg。"],
  ["tr", "21 Aralık'ta kilonuz 82,4 kg idi."],
  ["tr", "21.12. tarihinde kilonuz 82,4 kg idi."],
  // Sleep in hours and minutes, 467 minutes in all.
  ["en", "You slept 7 hours and 47 minutes."],
  ["en", "You slept 7:47 hours."],
  ["de", "Du hast 7:47 Stunden geschlafen."],
  ["de", "Du hast 7 Std. 47 Min. geschlafen."],
  ["fr", "Vous avez dormi 7 h 47."],
  ["fr", "Vous avez dormi 7h47 cette nuit."],
  ["es", "Has dormido 7 horas y 47 minutos."],
  ["it", "Hai dormito 7 ore e 47 minuti."],
  ["nl", "Je sliep 7 uur en 47 minuten."],
  ["pl", "Sen trwał 7 godzin 47 minut."],
  ["pt-BR", "Você dormiu 7 horas e 47 minutos."],
  ["ru", "Вы спали 7 ч 47 мин."],
  ["ru", "Вы спали 7 часов 47 минут."],
  ["ko", "수면은 7시간 47분이었어요."],
  ["zh-CN", "你睡了7小时47分钟。"],
  ["zh-CN", "你睡了7个小时47分。"],
  ["tr", "7 saat 47 dakika uyudunuz."],
  ["tr", "7 sa 47 dk uyudunuz."],
  // Clock times stay clock times.
  ["de", "Um 22:45 h lag dein Gewicht bei 82,4 kg."],
  ["de", "Um 7.45 Uhr lag dein Gewicht bei 82,4 kg."],
  ["es", "A las 22:45 horas tu peso era de 82,4 kg."],
  ["ko", "오전 7시 45분 체중은 82.4 kg이에요."],
  ["zh-CN", "早上7点45分你的体重是 82.4 kg。"],
  ["tr", "Saat 22:45'te kilonuz 82,4 kg idi."],
  // Turkish writes the per cent sign in front of the figure.
  ["tr", "Bu ay uyumunuz %93 oldu."],
  ["tr", "Bu ay uyumunuz yüzde 93 oldu."],
  // A decimal written with the other language's separator is one number.
  ["de", "Dein Gewicht liegt bei 82.4 kg."],
  ["en", "Your weight is 82,4 kg."],
  ["ru", "Ваш вес 82.4 kg."],
  // A guideline figure named as one, in the reader's language.
  ["de", "Dein Blutdruck liegt unter dem Zielwert von 140/90 mmHg."],
  ["de", "Das Schrittziel sind 8.000 Schritte."],
  ["fr", "Votre tension reste sous le seuil de 140/90 mmHg."],
  ["es", "Tu tensión sigue por debajo del límite de 140/90 mmHg."],
  ["it", "La pressione resta sotto la soglia di 140/90 mmHg."],
  ["nl", "Je bloeddruk blijft onder de grens van 140/90 mmHg."],
  ["pl", "Ciśnienie jest poniżej progu 140/90 mmHg."],
  ["pt-BR", "Sua pressão está abaixo do limite de 140/90 mmHg."],
  ["ru", "Давление ниже порога 140/90 mmHg."],
  ["ko", "혈압은 기준치 140/90 mmHg보다 낮아요."],
  ["zh-CN", "你的血压低于目标值 140/90 mmHg。"],
  ["tr", "Tansiyonunuz 140/90 mmHg sınırının altında."],
  ["en", "A BMI of 24.9 kg/m² is the end of the reference band."],
  // Without a unit the measure the sentence names decides.
  ["en", "Your resting pulse stays inside the 60-100 reference window."],
  ["en", "As your weight falls, 126/84 nears the 120-129/70-79 target band."],
  ["de", "Bei deinem Gewicht liegt der BMI unter der Grenze von 25."],
  ["nl", "Je polsslag blijft onder de grens van 100."],
];

const INVENTED: Array<[Locale, string, string]> = [
  ["en", "Your weight dropped 6.4 kg this week.", "6.4"],
  ["de", "Dein Puls lag bei 72.", "72"],
  ["en", "You walked 12,345 steps yesterday.", "12,345"],
  ["de", "Du bist 12.345 Schritte gegangen.", "12.345"],
  ["en", "You slept 5.2 hours.", "5.2"],
  // A decimal written the English way closing a sentence is not a date.
  ["de", "Dein HbA1c lag bei 6.1.", "6.1"],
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
  ["tr", "Dün 1987 adım attınız.", "1987"],
  ["tr", "Bu ay uyumunuz %71 oldu.", "71"],
  ["tr", "7,1 kg verdiniz.", "7,1"],
  // "Aralık" is December and a range: a month only behind its day.
  ["tr", "Aralık 28 antrenman.", "28"],
  // The verb "may" is no month, and no day is 95 or the end of a decimal.
  ["en", "A resting pulse of 95 may reflect stress.", "95"],
  ["en", "A diastolic average of 97 may be worth a look.", "97"],
  ["en", "An HbA1c of 8.5 may be worth a look.", "8.5"],
  ["en", "A drop of 12 may be worth a look.", "12"],
  ["en", "In May 8.5 hours was your average.", "8.5"],
  ["en", "In May 5:12 hours was your average.", "5:12"],
  ["de", "Im Mai 12 kg abgenommen.", "12"],
  // The other language's decimal separator does not split a figure into two
  // small integers that count as structure.
  ["de", "Dein HbA1c lag bei 7.1 Prozent.", "7.1"],
  ["de", "Du hast 3,2 kg abgenommen.", "3,2"],
  ["en", "You lost 3,2 kg.", "3,2"],
  ...(
    ["de", "fr", "es", "it", "nl", "pl", "pt-BR", "ru", "tr"] as const
  ).flatMap((locale) =>
    ["7.1", "3.2", "2.3"].map((figure): [Locale, string, string] => [
      locale,
      `HbA1c ${figure} %, ${figure} kg.`,
      figure,
    ]),
  ),
  // A duration written like a clock time is a duration once a unit follows.
  ["en", "You slept only 5:12 hours.", "5:12"],
  ["en", "You slept 4:30 h.", "4:30"],
  ["de", "Du hast nur 5:12 Stunden geschlafen.", "5:12"],
  ["ko", "수면은 5:12시간이었어요.", "5:12"],
  ["en", "You worked out for 45:30 minutes.", "45:30"],
  // Hours and minutes are graded as the one duration they state: neither
  // part grounds itself on another night's hour or minute.
  ["en", "You slept 6 h 47 min.", "6 h 47 min"],
  ["fr", "Vous avez dormi 5 h 12.", "5 h 12"],
  ["ko", "수면은 5시간 12분이었어요.", "5시간 12분"],
  ["zh-CN", "你睡了5小时12分钟。", "5小时12分钟"],
  ["tr", "5 saat 12 dakika uyudunuz.", "5 saat 12 dakika"],
  ["ru", "Вы спали 5 ч 12 мин.", "5 ч 12 мин"],
  // A guideline figure stated as the person's own reading.
  ["en", "Your resting pulse averaged 100 bpm.", "100"],
  // 70 is the lower edge of the diastolic target, never a pulse.
  ["en", "Your pulse of 70 bpm is on target.", "70"],
  // The same without a unit: the sentence names the measure.
  ["en", "Your resting pulse was 70, right on target.", "70"],
  ["en", "Your weight hit 120, over your goal.", "120"],
  ["de", "Dein Ruhepuls lag mit 70 genau im Zielbereich.", "70"],
  ["fr", "Votre poids atteint 120, au-dessus de l'objectif.", "120"],
  ["ko", "맥박은 70으로 목표 범위예요.", "70"],
  ["en", "Your glucose was 100, right on target.", "100"],
  // A month and a count.
  ["en", "In May 28 workouts were logged.", "28"],
  ["fr", "En mars 28 séances.", "28"],
  ["en", "With limited data, your pulse averaged 100 bpm.", "100"],
  ["en", "Your weight is 100 kg.", "100"],
  ["en", "Your weight is 100 kg, outside your target range.", "100"],
  ["en", "You walked 8,000 steps yesterday.", "8,000"],
  ["en", "Your blood pressure averaged 140/90 mmHg this week.", "140"],
  ["de", "Dein Blutdruck lag im Mittel bei 140/90 mmHg.", "140"],
  ["de", "Du hast gestern 8.000 Schritte erzielt.", "8.000"],
  // A reading at exactly a target, set against it behind the comma.
  ["en", "Your blood pressure averaged 140/90, above target.", "140"],
  [
    "en",
    "Your blood pressure averaged 140/90, which is above your target.",
    "140",
  ],
  ["de", "Dein Blutdruck lag im Schnitt bei 140/90, über dem Zielwert.", "140"],
  [
    "fr",
    "Votre tension était en moyenne de 140/90, au-dessus de l'objectif.",
    "140",
  ],
  ["es", "Tu tensión promedió 140/90, por encima del objetivo.", "140"],
  ["it", "La pressione media era 140/90, sopra l'obiettivo.", "140"],
  ["nl", "Je bloeddruk was gemiddeld 140/90, boven je doel.", "140"],
  ["pl", "Ciśnienie średnio wynosiło 140/90, powyżej celu.", "140"],
  ["pt-BR", "Sua pressão média foi 140/90, acima da meta.", "140"],
  ["ru", "Давление в среднем 140/90, выше цели.", "140"],
  ["ko", "혈압은 평균 140/90으로, 목표보다 높습니다.", "140"],
  ["zh-CN", "你的血压平均为140/90，高于目标。", "140"],
  ["tr", "Tansiyonunuz ortalama 140/90, hedefin üzerinde.", "140"],
  ["en", "Your blood pressure averaged 140/90 (above target).", "140"],
  ["en", "Your blood pressure averaged 140/90: above target.", "140"],
  ["en", "Your blood pressure averaged 140/90 - above target.", "140"],
  ["de", "Dein Blutdruck lag bei 140/90 (Zielwert verfehlt).", "140"],
];

/** The target word stands in front of the number, commas or not. */
const NAMED_TARGET: Array<[Locale, string]> = [
  ["en", "The target, 140/90, is well above your reading."],
  ["en", "The reference range is wide, 60 to 100 bpm, and your pulse fits."],
  [
    "en",
    "Your target is a systolic value under 140, with a diastolic under 90.",
  ],
  ["de", "Dein Ziel ist klar: unter 140/90."],
  ["de", "Der Referenzbereich, 60 bis 100 bpm, passt zu dir."],
  ["en", "The blood pressure target is 120-129/70-79."],
  ["en", "For a pulse, 60 – 100 bpm is the usual range."],
];

describe("the briefing number check reads honest numbers as written", () => {
  it.each(NAMED_TARGET)("[%s] admits the target: %s", (locale, paragraph) => {
    expect(ungrounded(paragraph, locale)).toEqual([]);
  });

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
    ).toContain("6.1");
  });

  it("reads hours and minutes as the one duration they state", () => {
    const sleep = [{ metric: "sleep", latest: 467 }];
    const flagged = (prose: string, locale: Locale) =>
      findUnverifiedCoachNumbers(prose, sleep, locale).map((f) => f.source);
    expect(flagged("You slept 7 hours 47 minutes.", "en")).toEqual([]);
    expect(flagged("수면은 7시간 47분이었어요.", "ko")).toEqual([]);
    expect(flagged("You slept 5:12 hours.", "en")).toEqual(["5:12"]);
    // The model may have been shown the two parts as text, not as minutes.
    expect(
      findUnverifiedCoachNumbers(
        "You slept 6 h 12 min.",
        [{ sleep: "6 h 12 min" }],
        "en",
      ),
    ).toEqual([]);
  });

  it("does not read the verb 'may' as a month", () => {
    expect(
      findUnverifiedCoachNumbers(
        "A resting pulse of 95 may reflect stress.",
        payloads,
      ).map((f) => f.source),
    ).toEqual(["95"]);
  });

  it("leaves a running pace alone", () => {
    expect(
      findUnverifiedCoachNumbers("Your pace was 5:12 min/km.", payloads),
    ).toEqual([]);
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

it("reads both ends of a Turkish per cent range as per cent", () => {
  for (const text of [
    "Uyumunuz %70-80 arasında.",
    "Uyumunuz yüzde 70 ile 80.",
  ]) {
    expect(
      tokenizeMagnitudes(text, "tr").map((t) => [t.value, t.kind]),
      text,
    ).toEqual([
      [70, "percent"],
      [80, "percent"],
    ]);
  }
});

describe("the guideline section of the prompt", () => {
  const admitted = new Set<number>([
    // The age groups of the blood-pressure bands.
    ...BP_TARGET_BANDS.flatMap(({ fromAge }) => [fromAge, fromAge - 1]),
    ...GUIDELINE_TARGET_VALUES.map((t) => t.value),
    ...GUIDELINE_SOURCE_YEARS,
  ]);
  it.each([
    ["en", GUIDELINE_TARGETS_SECTION.en],
    ["de", GUIDELINE_TARGETS_SECTION.de],
  ] as const)("states only GUIDELINE_TARGETS figures (%s)", (locale, text) => {
    const stray = refusedProseNumbers(
      text,
      locale,
      ({ value }) => admitted.has(value) || value === 0,
    ).map((t) => t.raw);
    expect(stray).toEqual([]);
  });

  it("names every target it holds", () => {
    const stated = new Set<number>();
    // The whole prompt: the hypertension threshold stands in its schema.
    refusedProseNumbers(
      getStrictInsightsSystemPrompt("en"),
      "en",
      ({ value }) => {
        stated.add(value);
        return true;
      },
    );
    for (const { value } of GUIDELINE_TARGET_VALUES) {
      expect(stated.has(value)).toBe(true);
    }
  });
});
