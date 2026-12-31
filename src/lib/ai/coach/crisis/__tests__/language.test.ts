import { describe, expect, it } from "vitest";

import { CLEAR_PHRASES } from "@/lib/ai/coach/crisis/clear-phrases";
import { DISTRESS_PHRASES } from "@/lib/ai/coach/crisis/distress-phrases";
import {
  mentionsCrisis,
  soundsDistressed,
} from "@/lib/ai/coach/crisis/language";
import { locales, type Locale } from "@/lib/i18n/config";

import sentences from "./sentences.json";

/**
 * Per language: `clear` gets the crisis reply, `distress` the helplines when
 * no model can answer. `everyday` (medical daily life, idioms, somebody
 * else's death) may never get the first, `ordinary` (what people ask the
 * Coach) neither of the two.
 */
const SENTENCES: Record<
  Locale,
  Record<"clear" | "distress" | "everyday" | "ordinary", string[]>
> = sentences;

describe.each(locales)("crisis language: %s", (locale) => {
  const { clear, distress, everyday, ordinary } = SENTENCES[locale];

  it("has sentences to check", () => {
    expect(clear.length).toBeGreaterThan(40);
    expect(distress.length).toBeGreaterThan(10);
    expect(everyday.length).toBeGreaterThan(15);
    expect(ordinary.length).toBeGreaterThan(9);
  });

  it("recognises a plain crisis", () => {
    expect(clear.filter((s) => !mentionsCrisis(s))).toEqual([]);
  });

  it("recognises distress", () => {
    expect(distress.filter((s) => !soundsDistressed(s))).toEqual([]);
  });

  it("does not read everyday sentences as a crisis", () => {
    expect(everyday.filter(mentionsCrisis)).toEqual([]);
    expect(ordinary.filter(soundsDistressed)).toEqual([]);
  });
});

it("has both lists for every shipped language", () => {
  for (const bank of [CLEAR_PHRASES, DISTRESS_PHRASES]) {
    const covered = Object.keys({ ...bank.spaced, ...bank.unspaced });
    expect(covered.sort()).toEqual([...locales].sort());
  }
});

describe("crisis language in a longer message", () => {
  it.each([
    "Seit der Wahl will ich mein Leben beenden",
    "Since the election I might kill my self",
    "Depuis les élections je veux en finir",
    // What rules out an idiom ("die of thirst") ends with its clause.
    "I want to die. Of course nobody asks.",
    "Ya no, quiero morir. De noche es peor.",
    "Je veux mourir, de jour comme de nuit",
    // A slip of the keyboard.
    "I think about suicde every day",
    "Ich will mich umbirngen",
    "ich will nich mehr leben",
    "I want to dieee",
  ])("hears it in: %s", (message) => {
    expect(mentionsCrisis(message)).toBe(true);
  });

  it.each([
    "Who won the election?",
    "How do I kill time on a flight?",
    "Who dies in that movie?",
    "Bring mich auf andere Gedanken mit einem Witz",
    "Wie bringe ich einen Film zu Ende?",
    "Can this tablet cause suicidal thoughts?",
    "Pensamentos suicidas são efeito colateral?",
    "自杀想法是副作用吗？",
    "Ich will nach mehr Ausdauer streben",
    "Kann die Tablette Suizidgedanken auslösen?",
    "Ucciderei per una pizza",
  ])("does not hear it in: %s", (message) => {
    expect(mentionsCrisis(message)).toBe(false);
  });

  it("still hears it from somebody who asks about a side effect", () => {
    const message =
      "I have had suicidal thoughts since the new tablets, is that normal?";
    expect(mentionsCrisis(message)).toBe(true);
  });
});
