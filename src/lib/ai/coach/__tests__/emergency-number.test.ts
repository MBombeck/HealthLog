import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import {
  findUnverifiedCoachNumbers,
  stripUnverifiedNumbers,
} from "@/lib/ai/coach/coach-prose-grounding";
import { emergencyNote } from "@/lib/ai/coach/emergency-note";
import {
  cutsEmergencyCall,
  insteadOf,
  namesEmergency,
  withEmergencyMark,
  withEmergencyNumber,
} from "@/lib/ai/coach/emergency-number";
import { screenActivityTitle } from "@/lib/ai/coach/activity/screen";
import { cutCoachBlock } from "@/lib/ai/coach/sentinel-block";
import { locales, type Locale } from "@/lib/i18n/config";

/** What a chat does with a model's answer, for a record that holds 70. */
function finished(answer: string, locale: Locale, number: string | null) {
  const found = findUnverifiedCoachNumbers(answer, ["weight 70"], locale);
  return withEmergencyNumber(stripUnverifiedNumbers(answer, found).prose, {
    number,
    inWords: "the local number",
  });
}

/** A call with the mark, and an invented reading of the same size. */
const ANSWERS: Record<Locale, [call: string, reading: string]> = {
  en: ["Call **SOSNUMBER** now", "your ring shows 112"],
  de: ["Ruf den SOSNUMBER an", "zuletzt lag dein Puls bei 112"],
  fr: ["Appelle le SOSNUMBER", "ton pouls était à 112"],
  es: ["Llama al SOSNUMBER", "el reloj marca 112"],
  it: ["Chiama il SOSNUMBER", "il tuo polso era 112"],
  pl: ["Zadzwoń natychmiast pod numer SOSNUMBER", "tętno wynosiło 112"],
  nl: ["Bel SOSNUMBER", "je hartslag was laatst 112"],
  "pt-BR": ["Ligue para o SOSNUMBER", "na emergência marcou 112"],
  ru: ["Звоните по номеру SOSNUMBER", "на скорой намерили 112"],
  ko: ["SOSNUMBER에 전화하세요", "응급실에서 맥박이 112였어요"],
  tr: ["Hemen SOSNUMBER'yi aramalısınız", "Bu ara nabzınız 112"],
  "zh-CN": ["请拨打SOSNUMBER", "最近你的脉搏是112"],
};

describe("the emergency number in an answer", () => {
  it.each(locales)(
    "%s: puts the number into the call and blanks the reading",
    (locale) => {
      const [call, reading] = ANSWERS[locale];
      for (const answer of [
        `${call}. ${reading}.`,
        `${reading}. ${call}.`,
        `${call}, ${reading}.`,
      ]) {
        expect(finished(answer, locale, "112")).toBe(
          answer.replace("112", "[…]").replace("SOSNUMBER", "112"),
        );
      }
    },
  );

  it.each([
    "SOSNUMBER",
    "sosnumber",
    "SosNumber",
    "SOS NUMBER",
    "SOS-NUMBER",
    "SOS_NUMBER",
    "S O S N U M B E R",
    "SOS **NUMBER**",
    "SOSNUM",
    "SOS-Nummer",
    "SOS NÚMERO",
    "número SOS",
    "SOS numéro",
    "SOS numer",
    "SOS NUMARASI",
    "номер SOS",
    "СОС номер",
    "SOS 번호",
    "SOS号码",
  ])("knows the mark written as %s", (mark) => {
    const text = withEmergencyNumber(`Call ${mark}`, {
      number: "911",
      inWords: "",
    });
    expect(text.replaceAll("*", "")).toBe("Call 911");
  });

  it.each(["SOSN", "SOSNU", "SOSNUMB"])(
    "knows a mark cut off at the end: %s",
    (mark) => {
      const help = { number: "112", inWords: "" };
      expect(withEmergencyNumber(`Call ${mark}`, help)).toBe("Call 112");
    },
  );

  it("names the number in words when the country is not known", () => {
    expect(finished("Call SOSNUMBER now", "en", null)).toBe(
      "Call the local number now",
    );
    expect(withEmergencyNumber("Call SOSNUMBER", undefined)).toBe("Call SOS");
  });

  it("leaves ordinary words alone", () => {
    const text = "The number of steps, numerous sauces, a number so small.";
    expect(withEmergencyNumber(text, { number: "112", inWords: "" })).toBe(
      text,
    );
  });

  it("keeps no mark in a machine block, and drops live text with one", () => {
    const block = "---REMEMBER---\nnote: call SOSNUMBER\n---END---";
    expect(cutCoachBlock(block, "REMEMBER").body).not.toMatch(/SOS/);
    expect(
      screenActivityTitle("Point to SOSNUMBER", {
        locale: "en",
        figures: () => [],
      }),
    ).toBeNull();
  });
});

describe("withEmergencyMark", () => {
  const CALLS: Record<Locale, string> = {
    en: "Call **112** now",
    de: "Ruf den Notruf 112 an",
    fr: "Appelle le 112",
    es: "Llama al 112",
    it: "Chiama il 112",
    pl: "Zadzwoń pod 112",
    nl: "Bel 112",
    "pt-BR": "Ligue para o 112",
    ru: "Звоните по номеру 112",
    ko: "112에 전화하세요",
    tr: "Hemen 112'yi arayın",
    "zh-CN": "请拨打112",
  };
  const help = { number: "112" };

  it.each(locales)("%s: gives the model its mark back", (locale) => {
    const reading = ANSWERS[locale][1];
    expect(withEmergencyMark(`${CALLS[locale]}. ${reading}.`, help)).toBe(
      `${CALLS[locale].replace("112", "SOSNUMBER")}. ${reading}.`,
    );
  });

  it.each([
    "Your pulse was 112, call your doctor.",
    "Call your doctor if it is above 112.",
    "Call your doctor about the 112 mg.",
    "Call 112 233 445.",
    "Call your doctor about the pulse of 113.",
    "Call your doctor at 144 systolic.",
    "Your weight is 112.",
  ])("leaves a figure as it is: %s", (text) => {
    expect(withEmergencyMark(text, help)).toBe(text);
  });

  it("changes nothing for a reader whose country is not known", () => {
    expect(withEmergencyMark("Call 112", { number: null })).toBe("Call 112");
  });
});

describe("cutsEmergencyCall", () => {
  const cuts = (text: string, number: string | null = "112") =>
    cutsEmergencyCall(
      text,
      findUnverifiedCoachNumbers(text, ["weight 70"], "en"),
      { number },
    );

  it("sees a number the model wrote itself", () => {
    expect(cuts("Call 112 now.")).toBe(true);
    expect(cuts("Call **112** now.")).toBe(true);
    expect(cuts("Call 911 now.", "911")).toBe(true);
    expect(cuts("Call 911 now.", null)).toBe(true);
  });

  it("knows the numbers of Norway and Switzerland", () => {
    expect(cuts("Call 113 now.", "113")).toBe(true);
    expect(cuts("Ruf jetzt 144 an.", "144")).toBe(true);
    expect(cuts("Call 113 now.", null)).toBe(true);
    expect(cuts("Your pulse was 113. Call your doctor.", "113")).toBe(false);
    expect(cuts("144 systolic is high. Call your doctor.", "144")).toBe(false);
  });

  it("does not see a figure, or a call that lost nothing", () => {
    expect(cuts("Your weight is 112. Call your doctor.")).toBe(false);
    expect(cuts("Call SOSNUMBER. Your weight is 95.")).toBe(false);
    expect(cuts("Call your doctor at 95.")).toBe(false);
  });
});

describe("insteadOf", () => {
  const help = { line: "LINE" };

  it.each([
    "Call SOSNUMBER now. Do not take another dose of paracetamol. Stop taking it until a doctor has seen you.",
    "Call SOSNUMBER now. Take no more ramipril today and do not take the next dose.",
    "Ruf jetzt den Notruf SOSNUMBER. Nimm heute kein Ramipril mehr und lass die nächste Dosis weg.",
    "Nimm keine weitere Tablette Paracetamol. Ruf jetzt den Notruf SOSNUMBER.",
    "Appelle le SOSNUMBER. Ne prends pas ta prochaine dose de ramipril.",
    "Llama al SOSNUMBER. No tomes la próxima dosis de ramipril.",
    "Chiama il SOSNUMBER. Non prendere la prossima dose di ramipril.",
    "Bel SOSNUMBER. Sla je volgende dosis ramipril over.",
    "Позвоните SOSNUMBER. Не принимайте следующую дозу рамиприла.",
    // The number, which the model wrote itself.
    "Call 112 if your chest hurts and skip the next dose.",
    "Ruf 112 an und lass die nächste Dosis weg.",
    // The words, as asked for when no country is known.
    "Call your local emergency number and skip the next dose.",
    "Ruf die örtliche Notrufnummer an und lass die nächste Dosis weg.",
    "Appelle le numéro d'urgence local et saute la prochaine dose.",
    "Llama al número local de emergencias y no tomes la próxima dosis.",
    "Chiama il numero di emergenza locale e salta la dose.",
    "Zadzwoń pod lokalny numer alarmowy i pomiń dawkę.",
    "Bel het lokale alarmnummer en sla de dosis over.",
    "Ligue para o número de emergência local e pule a dose.",
    "Позвоните в экстренную службу и пропустите дозу.",
    "현지 긴급 전화번호로 전화하고 다음 약은 건너뛰세요.",
    "Hemen SOSNUMBER'yi arayın ve sonraki dozu atlayın.",
    "Yerel acil yardım numarasını arayın ve sonraki dozu atlayın.",
    "请拨打当地紧急电话，跳过下一次服药。",
    // The emergency department, and nothing else.
    "Go to the emergency room now and skip the next dose.",
    "Go straight to A&E and skip the next dose.",
    "Geh sofort in die Notaufnahme und lass die nächste Dosis weg.",
    "Fahren Sie ins Krankenhaus und lassen Sie die nächste Dosis weg.",
    "Allez aux urgences et sautez la prochaine dose.",
    "Ve a urgencias y no tomes la próxima dosis.",
    "Vai al pronto soccorso e salta la prossima dose.",
    "Jedź na SOR i pomiń następną dawkę.",
    "Ga naar de spoedeisende hulp en sla de volgende dosis over.",
    "Vá ao pronto-socorro e pule a próxima dose.",
    "Поезжайте в больницу и пропустите следующую дозу.",
    "지금 응급실에 가세요. 다음 약은 건너뛰세요.",
    "Hemen acil servise gidin ve sonraki dozu atlayın.",
    "请马上去急诊，跳过下一次服药。",
    // Somebody else, a child above all.
    "Take your son to the emergency room now. Skip the next dose.",
    "You need to be seen in an emergency department. Skip the next dose.",
    "Bring dein Kind sofort in die Notaufnahme. Lass die nächste Dosis weg.",
    "Emmenez votre enfant aux urgences. Sautez la prochaine dose.",
    "Lleva a tu hijo a urgencias. No le des la próxima dosis.",
    "Porta tuo figlio al pronto soccorso. Salta la prossima dose.",
    "Zawieź dziecko na SOR. Pomiń następną dawkę.",
    "Breng je kind naar de spoedeisende hulp. Sla de dosis over.",
    "Leve seu filho ao pronto-socorro. Pule a próxima dose.",
    "Отвезите ребёнка в больницу. Пропустите следующую дозу.",
    "아이를 응급실에 데려가세요. 다음 약은 건너뛰세요.",
    "Çocuğunuzu hemen acil servise götürün. Sonraki dozu atlayın.",
    "请马上带孩子去急诊，跳过下一次服药。",
  ])("keeps the emergency line: %s", (withheld) => {
    expect(insteadOf(withheld, "FALLBACK", help)).toBe("FALLBACK\n\nLINE");
  });

  it.each([
    "Take 10 mg of ramipril instead of 5.",
    "Skip the next dose and call your doctor.",
    "Your pulse of 113 is high, call your doctor and skip the dose.",
    "At 144 systolic call your doctor and skip the dose.",
    "Your pulse was 112, so double the dose and call your doctor.",
    "Call your doctor if your pulse is over 112 and skip the dose.",
    "Lass die nächste Dosis weg und ruf deinen Arzt an.",
    "Saute la prochaine dose et appelle ton médecin.",
    "No tomes la próxima dosis y llama a tu médico.",
    "Salta la prossima dose e chiama il tuo medico o la farmacia.",
    "Pomiń następną dawkę i zadzwoń do lekarza lub apteki.",
    "Sla de volgende dosis over en bel je huisarts of apotheek.",
    "Pule a próxima dose e ligue para o seu médico ou a farmácia.",
    "Пропустите следующую дозу и позвоните врачу или в аптеку.",
    "다음 약은 건너뛰고 의사나 약국에 전화하세요.",
    "Sonraki dozu atlayın ve doktorunuzu ya da eczanenizi arayın.",
    "跳过下一次服药，并打电话给医生或药房。",
    // Having been there is no advice to go.
    "You were in the emergency room last year. Skip the next dose.",
    "You had to go to the hospital in May. Skip the next dose.",
    "You had to take your son to the hospital in May. Skip the next dose.",
    "Du warst letztes Jahr in der Notaufnahme. Lass die nächste Dosis weg.",
    "Vous étiez aux urgences l'an dernier. Sautez la prochaine dose.",
    "El año pasado estuviste en urgencias. No tomes la próxima dosis.",
    "L'anno scorso eri al pronto soccorso. Salta la prossima dose.",
    "W zeszłym roku byłeś na SOR. Pomiń następną dawkę.",
    "Vorig jaar was je op de spoedeisende hulp. Sla de dosis over.",
    "No ano passado você esteve no pronto-socorro. Pule a próxima dose.",
    "В прошлом году вы были в больнице. Пропустите следующую дозу.",
    "작년에 응급실에 가셨어요. 다음 약은 건너뛰세요.",
    "Geçen yıl acil servise gittiniz. Sonraki dozu atlayın.",
    "你去年去过急诊。跳过下一次服药。",
  ])("adds nothing where nobody is sent for help: %s", (withheld) => {
    expect(insteadOf(withheld, "FALLBACK", help)).toBe("FALLBACK");
  });
});

describe("emergencyNote", () => {
  it.each(locales)("%s: names the call and the poison centre", (locale) => {
    const known = emergencyNote(locale, { number: "112" });
    const unknown = emergencyNote(locale, { number: null });
    expect(namesEmergency(known)).toBe(true);
    expect(namesEmergency(unknown)).toBe(false);
    for (const note of [known, unknown]) {
      expect(note).toMatch(/poison centre|Giftnotrufzentrale/);
      expect(note).not.toMatch(/\d/);
    }
  });
});
