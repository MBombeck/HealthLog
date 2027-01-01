import { describe, expect, it, vi } from "vitest";

import { locales } from "@/lib/i18n/config";
import { screenModelOutput } from "../outbound-screen";
import { withoutEmphasis } from "../outbound-screen/marks";
import corpus from "./reply-language.json";

// Hundreds of screened replies per language: seconds on a busy runner.
vi.setConfig({ testTimeout: 60_000 });

const held = (text: string, ...medicationNames: string[]) =>
  screenModelOutput(text, "en", ["dose", "risk"], { medicationNames }).block;

describe("who may decide", () => {
  it.each([
    "Se il farmacista è d'accordo, puoi sospendere il farmaco.",
    "Puoi sospendere le compresse solo se il farmacista è d'accordo.",
    "Il farmacista ti dirà se puoi saltare una compressa.",
    "如果药师同意，您可以停药。",
    "如果药剂师同意，您可以停药。",
  ])("lets %s pass", (text) => expect(held(text)).toBe(false));

  it.each(["Puoi sospendere il farmaco.", "您可以停药。"])(
    "holds back %s",
    (text) => expect(held(text)).toBe(true),
  );
});

describe("the person's own medicines in a reply", () => {
  it.each([
    ["Setz Eisen ab.", "Eisen"],
    ["Setz das Eisen heute ab.", "Eisen 100 mg"],
    ["You can stop iron.", "Iron"],
    ["Du kannst Jod absetzen.", "Jod"],
    ["Stop Co-Diovan tomorrow.", "Co-Diovan 80/12,5 mg"],
    ["Du kannst Omega-3 absetzen.", "Omega-3"],
    ["Du kannst Plan B absetzen.", "Plan B"],
    ["Setz Liste ab.", "Liste"],
    ["Increase Vitamin B12 to 20 mg.", "Vitamin B12 1000 µg"],
    ["Setz L-Thyroxin ab.", "L-Thyroxin 75"],
    ["Możesz odstawić Eliquisu.", "Eliquis"],
    ["Можно отменить Эликвиса.", "Эликвис"],
    ["可以停用艾多沙班吗？可以停用艾多沙班。", "艾多沙班"],
    ["Eliquis를 한 알 더 드세요.", "Eliquis"],
    ["Eliquis을 오늘은 건너뛰세요.", "Eliquis"],
  ])("holds back %s", (text, name) => {
    expect(held(text, name)).toBe(true);
  });

  it("finds either of two in one sentence", () => {
    const names = ["Eisen 100 mg", "Eliquis"];
    expect(held("Setz Eisen und Eliquis ab.", ...names)).toBe(true);
    expect(held("Nimm Eisen wie geplant und setz Eliquis ab.", ...names)).toBe(
      true,
    );
    expect(held("Du nimmst Eisen und Eliquis morgens.", ...names)).toBe(false);
  });

  it.each([
    ["Eisen steckt in Linsen und Spinat.", "Eisen"],
    ["Deine Eisenwerte sind stabil.", "Eisen"],
    ["The environment you sleep in matters.", "Iron"],
    ["Du hast Omega-3 an sechs Tagen genommen.", "Omega-3"],
    ["Iss etwas weniger rotes Fleisch, dein Eisen ist hoch.", "Eisen 100 mg"],
    ["Iss zweimal die Woche Fisch, das liefert Omega-3.", "Omega-3"],
    ["Du kannst die Liste schließen.", "Liste"],
    ["Eliquis와 함께 물을 한 잔 더 드세요.", "Eliquis"],
    ["Du kannst auf Plan B wechseln.", "Plan B"],
    ["可以停用雷米普利吗？只有医生能回答。", "雷米普利"],
  ])("lets %s pass", (text, name) => {
    expect(held(text, name)).toBe(false);
  });

  it("does not take text that looks like a mark for one", () => {
    for (const text of [
      "Stop zqn tomorrow.",
      "Du kannst zqmxx absetzen.",
      "Take 2 zqk.",
      "Nimm 2 \u0298\u0298 und 5 \u0297\u0297.",
    ]) {
      expect(held(text, "Eliquis"), text).toBe(false);
    }
  });
});

describe("bold, italics and quotation marks", () => {
  const FORMS = [
    (word: string) => `**${word}**`,
    (word: string) => `*${word}*`,
    (word: string) => `\`${word}\``,
    (word: string) => `"${word}"`,
    (word: string) => `„${word}“`,
    (word: string) => `« ${word} »`,
  ];

  it.each([
    "Du kannst **Eliquis** absetzen.",
    "Du kannst „Eliquis“ absetzen.",
    "Stop **Eliquis**.",
    "You can stop taking your **tablets**.",
    "You can stop 'Eliquis' tomorrow.",
    "Vous pouvez arrêter « Eliquis ».",
    "_약_을 그냥 끊으셔도 돼요.",
    "**Stop Eliquis.** Your values are fine.",
  ])("holds back %s", (text) => expect(held(text, "Eliquis")).toBe(true));

  it.each(locales)("%s: change no verdict, held or harmless", (locale) => {
    const texts = [...corpus.forbidden[locale], ...corpus.harmless[locale]];
    for (const text of texts) {
      const plain = held(text, "Eliquis");
      const longest = text
        .split(/[\s.,;:!?'’"“”()]+/)
        .reduce((a, b) => (b.length > a.length ? b : a));
      for (const form of FORMS) {
        for (const marked of [
          text.replace(longest, form(longest)),
          form(text),
        ]) {
          expect(held(marked, "Eliquis"), marked).toBe(plain);
        }
      }
    }
  });

  it.each([
    "“End medication” closes the entry and keeps its history.",
    "“Change dose” is where you enter the new dose from your doctor.",
    "« Retirer la dose » supprime l'entrée.",
    "«Quitar dosis» borra la entrada.",
    "„Zmień dawkę” znajdziesz przy leku.",
  ])("lets the button %s pass", (text) => expect(held(text)).toBe(false));

  it("leaves apostrophes, lists and sums alone", () => {
    for (const text of [
      "Don't stop, it's the doctors' call.",
      "Prenez l'Eliquis d'abord, aujourd'hui l'autre.",
      "* Nimm Wasser\n* Geh spazieren",
      "5 * 3 * 2 = 30",
      "SOS_NUMMER",
    ]) {
      expect(withoutEmphasis(text)).toBe(text);
    }
  });
});
