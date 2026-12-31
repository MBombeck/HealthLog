import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import {
  findUnverifiedCoachNumbers,
  stripUnverifiedNumbers,
} from "@/lib/ai/coach/coach-prose-grounding";
import {
  cutsEmergencyCall,
  emergencyNote,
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

  it("does not see a figure, or a call that lost nothing", () => {
    expect(cuts("Your weight is 112. Call your doctor.")).toBe(false);
    expect(cuts("Call SOSNUMBER. Your weight is 95.")).toBe(false);
    expect(cuts("Call your doctor at 95.")).toBe(false);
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
