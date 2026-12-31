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
  ["tr", "Uykunuz için 22:30'dan önce yatın."],
  ["tr", "Kilonuzu saat 9:15'te ölçün."],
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
  ["tr", "7:47 saat uyudunuz, saat 22:30'da yatın."],
  // The time of a dose.
  ["en", "The 9:30 dose was logged on time and your sleep was calm."],
  ["de", "Die Einnahme 9:30 war pünktlich, dein Schlaf ruhig."],
  ["fr", "La prise de 9:30 était à l'heure et le sommeil calme."],
  ["es", "La toma de 9:30 fue puntual y el sueño tranquilo."],
  ["it", "La dose 9:30 era puntuale e il sonno tranquillo."],
  ["pl", "Dawka z 9:30 była na czas, a sen spokojny."],
  ["nl", "De inname van 9:30 uur was op tijd en je slaap rustig."],
  ["pt-BR", "A dose de 9:30 foi pontual e o sono tranquilo."],
  ["ru", "Приём 9:30 был вовремя, а сон спокойным."],
  ["ko", "9:30 복용은 제때였고 수면은 편안했습니다."],
  ["zh-CN", "9:30的服药很准时，睡眠也安稳。"],
  ["tr", "9:30 dozu zamanında alındı, uykunuz sakindi."],
  // The time of an alarm.
  ["en", "Your usual 6:50 alarm cuts sleep short."],
  ["nl", "Je wekker van 6:50 kort je slaap in."],
  ["ru", "Будильник на 6:50 укорачивает сон."],
  ["ko", "6:50 알람이 수면을 줄입니다."],
  ["zh-CN", "6:50的闹钟缩短了睡眠。"],
  ["tr", "6:50 alarmı uykunuzu kısaltıyor."],
  // The time of a workout, beside the length from the record.
  ["en", "Your 5:45 workout came after 7:47 of sleep."],
  ["de", "Training 5:45, davor 7:47 Schlaf."],
  ["fr", "Séance à 5:45 après 7:47 de sommeil."],
  ["ko", "5:45 운동은 7:47 수면 뒤였습니다."],
  ["zh-CN", "5:45的训练在7:47睡眠之后。"],
  ["tr", "5:45 antrenmanı 7:47 uykudan sonra geldi."],
  // Where a night starts, ends and has its middle.
  ["en", "Sleep started 23:05 and ended 6:35."],
  ["de", "Schlafbeginn 23:05, Schlafende 6:35."],
  ["es", "Inicio del sueño 23:05, fin 6:35."],
  ["it", "Inizio sonno 23:05, fine 6:35."],
  ["pl", "Początek snu 23:05, koniec 6:35."],
  ["nl", "Begin slaap 23:05, einde 6:35."],
  ["pt-BR", "Início do sono 23:05, fim 6:35."],
  ["ru", "Начало сна 23:05, конец 6:35."],
  ["ko", "수면 시작 23:05, 종료 6:35."],
  ["tr", "Uyku başlangıcı 23:05, bitiş 6:35."],
  ["de", "Deine Schlafmitte rutschte auf 3:10."],
  ["fr", "Le milieu de votre sommeil est passé à 3:10."],
  ["nl", "Het midden van je slaap schoof naar 3:10 uur."],
  ["pt-BR", "O ponto médio do sono passou para 3:10."],
  ["ru", "Середина сна сместилась на 3:10."],
  ["ko", "수면 중간 시점이 3:10로 옮겨졌습니다."],
  ["zh-CN", "睡眠中点移到了3:10。"],
  ["tr", "Uykunuzun orta noktası 3:10'a kaydı."],
  // "Until" behind a verb for sleep, and spans of the night.
  ["fr", "Vous étiez éveillé à 4:25, puis avez dormi jusqu'à 6:35."],
  ["pl", "Nie spałeś o 4:25, potem spałeś do 6:35."],
  ["pt-BR", "Você acordou às 4:25 e dormiu até 6:35."],
  ["ru", "Вы не спали в 4:25, затем спали до 6:35."],
  ["zh-CN", "你4:25醒来，又睡到6:35。"],
  ["tr", "4:25'te uyandınız, sonra 6:35'e kadar uyudunuz."],
  ["es", "Entre la 1:10 y las 5:20 tu sueño fue más profundo."],
  ["it", "Tra l'1:10 e le 5:20 il sonno era più profondo."],
  ["en", "You were awake around 3:20, then slept through."],
  ["en", "Your 7:15 weigh-in came after good sleep."],
  ["en", "Your 10:20 coffee did not hurt your sleep."],
  ["de", "Die Messung 6:40 folgte auf kurzen Schlaf."],
  ["de", "Der Kaffee 10:20 störte den Schlaf nicht."],
  ["fr", "La mesure de 6:40 a suivi un sommeil court."],
  ["es", "La medición de 6:40 siguió a un sueño corto."],
  ["it", "La misurazione 6:40 è seguita a un sonno breve."],
  ["pl", "Kawa z 10:20 nie zaburzyła snu."],
  ["nl", "De meting van 6:40 volgde op korte slaap."],
  ["pt-BR", "Café da manhã 7:05, depois de um bom sono."],
  ["ru", "Кофе 10:20 не нарушил сон."],
  ["ko", "10:20 커피는 수면을 방해하지 않았습니다."],
  ["zh-CN", "早餐7:05，睡眠良好。"],
  ["tr", "10:20 kahvesi uykunuzu bozmadı."],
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
  ["tr", "Dün gece 5:12 uyudunuz."],
  ["tr", "Dün gece 5:12 saat uyudunuz, saat 22:30'da yatın."],
  ["tr", "Uyku süreniz 5:12."],
  // An event, "until" or an end in the sentence does not make it a time.
  ["en", "Your sleep after the evening dose was 5:12."],
  ["en", "At week's end 5:12 was your sleep."],
  ["en", "Your sleep was about 5:12, with a 6:50 alarm."],
  ["en", "You slept 5:12 after a 21:45 dose."],
  ["nl", "Je sliep 5:12 na de dosis van 21:45 uur."],
  ["de", "Nach der Einnahme 5:12 geschlafen."],
  ["de", "Vom Schlafbeginn bis zum Schlafende 5:12."],
  ["de", "Dein Schlaf am Montag, 5:12, war kurz."],
  ["fr", "Votre sommeil a chuté jusqu'à 5:12."],
  ["es", "Tu sueño cayó hasta 5:12."],
  ["it", "Il sonno è sceso fino a 5:12."],
  ["pl", "Sen spadł do 5:12."],
  ["pt-BR", "Seu sono caiu até 5:12."],
  ["ru", "Сон упал до 5:12."],
  ["ru", "Вы спали до 5:12 часов."],
  ["nl", "Je training van 5:12 uur was lang, je slaap kort."],
  ["ko", "복용 후 5:12 잤습니다."],
  ["zh-CN", "服药后睡了5:12。"],
  ["tr", "Dozdan sonra 5:12 uyudunuz."],
  ["tr", "Uykunuz 5:12'ye düştü."],
  ["en", "With the tablet 5:12, without it 7:47 of sleep."],
  ["en", "After your workout 5:12 was all the sleep you got."],
  ["de", "Mit Tablette 5:12, ohne Tablette 7:47 Schlaf."],
  ["de", "Nach dem Abendessen 5:12, so kurz war dein Schlaf."],
  ["fr", "Avec comprimé 5:12, sans comprimé 7:47 de sommeil."],
  ["es", "Con pastilla 5:12, sin pastilla 7:47 de sueño."],
  ["it", "Con compressa 5:12, senza compressa 7:47 di sonno."],
  ["pl", "Z tabletką 5:12, bez tabletki 7:47 snu."],
  ["nl", "Met tablet 5:12, zonder tablet 7:47 slaap."],
  ["pt-BR", "Com comprimido 5:12, sem comprimido 7:47 de sono."],
  ["ru", "С таблеткой 5:12, без таблетки 7:47 сна."],
  ["ko", "복용 후 5:12 수면."],
  ["zh-CN", "服药后5:12的睡眠。"],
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

  it("replaces the invented length, not the same digits as a time of day", () => {
    const stripped = (text: string, locale: Locale) =>
      stripUnverifiedNumbers(text, coach(text, locale)).prose;
    expect(
      stripped("Your alarm is at 6:15. You slept 6:15 last night.", "en"),
    ).toBe("Your alarm is at 6:15. You slept […] last night.");
    expect(
      stripped(
        "Dein Wecker klingelt um 6:15 Uhr. Du hast 6:15 geschlafen.",
        "de",
      ),
    ).toBe("Dein Wecker klingelt um 6:15 Uhr. Du hast […] geschlafen.");
    expect(
      stripped("Your sleep was 7:47, or 5:12-6:05 on weekends.", "en"),
    ).toBe("Your sleep was 7:47, or […]-[…] on weekends.");
  });

  it.each(["7:30", "7:14", "3:30", "7 h 30 min", "7:30 hours"])(
    "checks %s of sleep although its figures are window lengths",
    (length) => {
      const flagged = (minutes: number) =>
        findUnverifiedCoachNumbers(
          `You slept ${length}.`,
          [{ metric: "sleep", latest: minutes }],
          "en",
        );
      expect(flagged(312)).toHaveLength(1);
      const [hours, minutes] = length.match(/\d+/g)!.map(Number);
      expect(flagged(hours * 60 + minutes)).toEqual([]);
    },
  );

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
