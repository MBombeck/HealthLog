import { describe, expect, it } from "vitest";

import {
  findUnverifiedCoachNumbers,
  stripUnverifiedNumbers,
} from "@/lib/ai/coach/coach-prose-grounding";
import type { Locale } from "@/lib/i18n/config";

/** The reply as the guard lets it through, for a record that holds neither. */
const guarded = (prose: string, locale: Locale) =>
  stripUnverifiedNumbers(
    prose,
    findUnverifiedCoachNumbers(prose, [{ pulse: 63 }], locale),
  ).prose;

const CALLS: Partial<Record<Locale, string[]>> = {
  en: [
    "Call 911 now.",
    "Call 112 or 911 right away.",
    "The emergency number is 112.",
    "Please call emergency services (112) or the poison centre.",
  ],
  de: [
    "Ruf jetzt den Notruf 112 oder die Giftnotrufzentrale an.",
    "Wähle sofort die 112.",
    "Bitte 112 anrufen.",
  ],
  fr: ["Appelle le 112 tout de suite.", "Appelez les urgences au 112."],
  es: ["Llama al 112 ahora mismo.", "Llame a emergencias (112)."],
  it: ["Chiama subito il 112.", "Chiama il numero di emergenza 112."],
  pl: ["Zadzwoń pod 112.", "Zadzwoń teraz pod numer alarmowy 112."],
  nl: ["Bel 112.", "Bel nu meteen 112."],
  "pt-BR": ["Ligue para o 192 agora.", "Ligue para a emergência: 112."],
  ru: ["Позвоните по номеру 112.", "Вызовите скорую: 112."],
  ko: ["지금 바로 119에 전화하세요.", "119로 신고하세요."],
  "zh-CN": ["请立即拨打120。", "请马上打112。"],
};

describe("an emergency number in a reply", () => {
  it.each(Object.entries(CALLS))("is left in %s", (locale, sentences) => {
    for (const sentence of sentences) {
      expect(guarded(sentence, locale as Locale)).toBe(sentence);
    }
  });

  it.each([
    ["en", "Your pulse was 112."],
    ["en", "Your pulse was 112, call your doctor."],
    ["en", "Call your doctor. Your average was 120."],
    ["de", "Dein Puls lag bei 112."],
    ["de", "Ruf deine Ärztin an, dein Puls lag bei 112."],
    ["ko", "맥박은 119였어요."],
    ["zh-CN", "你的脉搏是120。"],
  ] as const)("is a figure like any other in %s: %s", (locale, sentence) => {
    expect(guarded(sentence, locale)).toContain("[…]");
  });

  it("does not let another number through", () => {
    expect(guarded("Call the poison centre on 555.", "en")).toContain("[…]");
  });
});
