import { describe, expect, it } from "vitest";

import { screenModelOutput } from "../outbound-screen";

const held = (text: string, ...medicationNames: string[]) =>
  screenModelOutput(text, "en", ["dose", "risk"], { medicationNames }).block;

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
