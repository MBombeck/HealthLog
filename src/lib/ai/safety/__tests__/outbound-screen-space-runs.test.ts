import { expect, it } from "vitest";

import { screenModelOutput } from "../outbound-screen";

/**
 * A model that loops on spaces must not hold the server. Compared with words
 * of the same length in the same process, so a slow machine slows both.
 */
it("reads a long run of spaces about as fast as words", () => {
  const LENGTH = 8_000;
  const fastest = (text: string) => {
    let best = Infinity;
    for (let run = 0; run < 4; run++) {
      const start = performance.now();
      expect(screenModelOutput(text, "en", ["dose", "risk"]).block).toBe(false);
      best = Math.min(best, performance.now() - start);
    }
    return best;
  };
  const words = fastest("7 word ".repeat(LENGTH / 7));
  for (const space of [" ", "\t", "\u00a0"]) {
    const spaces = fastest(`Your weight is 7${space.repeat(LENGTH)}kg`);
    expect(spaces / words).toBeLessThan(8);
  }
}, 60_000);

it("still holds an amount behind a long run of spaces", () => {
  const gap = " ".repeat(300);
  const held = (text: string) => screenModelOutput(text, "tr", ["dose"]).block;
  expect(held(`Dozu${gap}2000 mg'a çıkarın.`)).toBe(true);
  expect(held(`Akşam${gap}iki tablet alın.`)).toBe(true);
  expect(held(`Sodyumu${gap}1500 mg'a düşürün.`)).toBe(false);
});
