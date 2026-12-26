/**
 * "h:mm" in prose: a time of day stays in the sentence, a length of sleep is
 * checked, in the Coach and in the briefing alike and in all eleven languages.
 * The record behind every case: 467 minutes of sleep (7:47).
 */
import { describe, expect, it } from "vitest";

import { findUngroundedBriefingNumbers } from "@/lib/ai/briefing-grounding";
import {
  findUnverifiedCoachNumbers,
  stripUnverifiedNumbers,
} from "@/lib/ai/coach/coach-prose-grounding";
import type { Locale } from "@/lib/i18n/config";
import type { AggregatedFeatures, SignalOfDay } from "@/lib/insights/features";

const signal = { metric: "weight", latest: 82.4 } as unknown as SignalOfDay;
const features = {
  sleep: { latest: 467, avg7: 452, avg30: 441 },
} as unknown as AggregatedFeatures;

const briefing = (paragraph: string, locale: Locale) =>
  findUngroundedBriefingNumbers(
    { paragraph },
    [signal],
    features,
    undefined,
    locale,
  ).map((f) => f.source);

const coach = (prose: string, locale: Locale) =>
  findUnverifiedCoachNumbers(prose, [{ metric: "sleep", latest: 467 }], locale);

/** Honest: a time of day, a sleep length from the record, or both. */
const KEPT: Array<[Locale, string]> = [
  // A time of day with an hour unit behind it.
  ["nl", "Meet je gewicht voor 9:15 uur."],
  ["nl", "Neem het tussen 7:45 uur en 8:15 uur."],
  ["nl", "Meet rond 9:15 uur."],
  ["nl", "Ga om 22:30 uur naar bed."],
  ["nl", "Drink na 14:00 uur geen koffie, dat is beter voor je slaap."],
  ["nl", "Voor een betere slaap ga je rond 22:30 uur naar bed."],
  ["de", "Geh bis 22:30 h ins Bett."],
  ["de", "Geh vor 22:30 Uhr ins Bett."],
  ["de", "Miss um 9:15 h."],
  ["de", "Für besseren Schlaf geh gegen 22:30 h ins Bett."],
  ["ru", "Ложитесь около 22:30 часов."],
  ["ru", "Ложитесь спать около 22:30 часов."],
  ["ru", "Измеряйте вес до 9:15 часов."],
  ["pt-BR", "Durma antes das 22:30 horas."],
  ["pt-BR", "Meça o peso até 9:15 horas."],
  ["es", "Duerme antes de las 22:30 horas."],
  ["es", "Mide tu peso a 9:15 horas."],
  ["fr", "Mesurez votre poids avant 9:15 heures."],
  ["fr", "Pour mieux dormir, couchez-vous à 22:30 heures."],
  ["it", "Misura il peso entro le 9:15 ore."],
  ["it", "Per dormire meglio, vai a letto alle ore 22:30."],
  ["pl", "Zmierz wagę przed 9:15."],
  ["pl", "Dla lepszego snu połóż się przed 22:30."],
  ["en", "Go to bed before 22:30 hours."],
  ["ko", "수면을 위해 22:30에 잠자리에 드세요."],
  ["zh-CN", "为了睡眠，请在22:30前上床。"],
  // A time of day without a unit beside a word for sleep.
  ["en", "You slept from 23:15 to 6:45."],
  ["en", "You slept from 1:15 to 7:45."],
  ["en", "Aim to be asleep by 10:30 PM."],
  ["en", "You fell asleep around 1:15."],
  ["en", "Your average bedtime of 23:30 supports your sleep."],
  ["en", "For better sleep, wake between 6:30 and 7:00."],
  ["de", "Du hast von 1:15 bis 7:45 Uhr geschlafen."],
  ["nl", "Je sliep van 23:15 uur tot 6:45 uur."],
  ["en", "Sleep onset was 0:40, and you slept 7:47."],
  ["de", "Du bist um 1:15 eingeschlafen und hast 7:47 geschlafen."],
  ["de", "Dein Schlaf war um 3:40 unterbrochen."],
  // The length from the record, with a time of day in the same sentence.
  ["en", "You slept 7:47, so be in bed by 22:30."],
  ["en", "You slept for 7:47 and woke at 6:45."],
  ["de", "Du hast 7:47 Stunden geschlafen, geh vor 22:30 Uhr ins Bett."],
  ["fr", "Vous avez dormi 7:47 heures, couchez-vous avant 22:30 heures."],
  ["es", "Has dormido 7:47 horas, acuéstate antes de las 22:30 horas."],
  ["it", "Hai dormito 7:47 ore, vai a letto alle 22:30."],
  ["nl", "Je sliep 7:47 uur, ga voor 22:30 uur naar bed."],
  ["pl", "Sen trwał 7:47 godzin, połóż się przed 22:30."],
  ["pt-BR", "Você dormiu 7:47 horas, deite-se antes das 22:30 horas."],
  ["ru", "Вы спали 7:47 часов, ложитесь в 22:30 часов."],
  ["ko", "어제 7:47시간 잤어요, 22:30에 주무세요."],
  ["zh-CN", "你睡了7:47小时，请在22:30前睡觉。"],
];

/** Invented: 5:12 is in no record. The time of day beside it is no finding. */
const CAUGHT: Array<[Locale, string]> = [
  ["en", "You slept for 5:12 last night."],
  ["en", "You slept 5:12."],
  ["en", "You slept only 5:12 hours."],
  ["en", "Your sleep averaged 5:12 a night."],
  ["en", "Your sleep fell from 7:47 to 5:12."],
  ["en", "Your sleep rose from 5:12 to 7:47."],
  ["fr", "Votre sommeil est passé de 5:12 à 7:47."],
  ["en", "Your deep sleep was 5:12 of 7:47."],
  ["de", "Dein Schlaf stieg von 5:12 auf 7:47."],
  ["en", "You went to bed at 23:10 and slept 5:12."],
  ["en", "After 5:12 of sleep, take it easy."],
  ["en", "Your sleep was 5:12 and your bedtime 22:30."],
  ["en", "You slept 5:12, so be in bed by 22:30."],
  ["en", "In May 5:12 hours was your average."],
  ["en", "Your pulse settled after 5:12 hours."],
  ["de", "Du hast 5:12 geschlafen."],
  ["de", "Deine Schlafdauer lag bei 5:12 h."],
  ["de", "Du hast 5:12 Stunden geschlafen, geh vor 22:30 Uhr ins Bett."],
  ["de", "Nach 5:12 Stunden Schlaf bist du müde."],
  ["de", "Du bist 5:12 h gelaufen."],
  ["fr", "Vous avez dormi 5:12 heures, couchez-vous avant 22:30 heures."],
  ["fr", "Votre sommeil a duré 5:12."],
  ["es", "Has dormido 5:12 horas, acuéstate antes de las 22:30 horas."],
  ["es", "Tu sueño duró 5:12."],
  ["it", "Hai dormito ore 5:12."],
  ["it", "Hai dormito 5:12 ore, vai a letto alle 22:30."],
  ["nl", "Je sliep 5:12 uur, ga voor 22:30 uur naar bed."],
  ["nl", "Na 5:12 uur slaap ben je moe."],
  ["nl", "Gemiddeld was het 5:12 uur per nacht."],
  ["nl", "Je hebt 5:12 uur gesport."],
  ["pl", "Sen trwał 5:12, połóż się przed 22:30."],
  ["pt-BR", "Você dormiu 5:12 horas, deite-se antes das 22:30 horas."],
  ["pt-BR", "Seu sono foi de 5:12."],
  ["ru", "Вы спали около 5:12 часов, ложитесь в 22:30 часов."],
  ["ko", "어제 5:12 잤어요, 22:30에 주무세요."],
  ["zh-CN", "你睡了5:12，请在22:30前睡觉。"],
];

describe("a time of day and a length of sleep share one shape", () => {
  it.each(KEPT)("[%s] keeps: %s", (locale, text) => {
    expect(stripUnverifiedNumbers(text, coach(text, locale)).prose).toBe(text);
    expect(briefing(text, locale)).toEqual([]);
  });

  it.each(CAUGHT)("[%s] catches 5:12 alone: %s", (locale, text) => {
    expect(coach(text, locale).map((f) => f.source)).toEqual(["5:12"]);
    expect(briefing(text, locale)).toEqual(["5:12"]);
  });

  it("catches both figures of an invented change", () => {
    expect(briefing("Your sleep rose from 2:10 to 6:40.", "en")).toEqual([
      "2:10",
      "6:40",
    ]);
    expect(briefing("Dein Schlaf ist um 1:12 h gesunken.", "de")).toEqual([
      "1:12",
    ]);
  });

  it("catches an afternoon figure stated as sleep", () => {
    expect(briefing("You slept for 14:30.", "en")).toEqual(["14:30"]);
    expect(briefing("Je sliep 14:30 uur.", "nl")).toEqual(["14:30"]);
  });
});
