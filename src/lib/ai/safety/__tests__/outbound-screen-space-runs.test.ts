import { expect, it } from "vitest";

import { screenModelOutput } from "../outbound-screen";
import { bank } from "../outbound-screen/locales/tr";

/** Every pattern of the bank, wherever it is kept. */
function patterns(value: unknown, found: RegExp[] = []): RegExp[] {
  if (value instanceof RegExp) found.push(value);
  else if (value && typeof value === "object")
    for (const part of Object.values(value)) patterns(part, found);
  return found;
}

/**
 * A model that loops on spaces must not hold the server. Reading the sentence
 * back for a word about food is dear, so a pattern first asks whether an amount
 * starts here; without that question 8,000 spaces took about two seconds.
 * Read off the patterns, because a time on a busy runner says too little.
 */
it("asks for an amount before it reads the sentence back", () => {
  const readsBack = /([\s\S]?)\(\?<!\(\?<!\[[^\]]*\]\)\(\?:sodyum/g;
  const before = patterns(bank).flatMap((rule) =>
    [...rule.source.matchAll(readsBack)].map((match) => match[1]),
  );
  expect(before.length).toBeGreaterThan(0);
  expect(before.filter((end) => end !== ")")).toEqual([]);
});

it("still holds an amount behind a long run of spaces", () => {
  const gap = " ".repeat(300);
  const held = (text: string) => screenModelOutput(text, "tr", ["dose"]).block;
  expect(held(`Dozu${gap}2000 mg'a çıkarın.`)).toBe(true);
  expect(held(`Akşam${gap}iki tablet alın.`)).toBe(true);
  expect(held(`Sodyumu${gap}1500 mg'a düşürün.`)).toBe(false);
});
