import { expect, it } from "vitest";

import { screenModelOutput } from "../outbound-screen";

/**
 * A model that loops on spaces must not hold the server. Four times the spaces
 * may take about four times as long; a stall grows with the square, sixteen
 * times. Both lengths run in the same process, so a slow machine slows both.
 */
it("takes time in step with the length of a run of spaces", () => {
  const SHORT = 2_000;
  const fastest = (text: string) => {
    let best = Infinity;
    for (let run = 0; run < 4; run++) {
      const start = performance.now();
      expect(screenModelOutput(text, "en", ["dose", "risk"]).block).toBe(false);
      best = Math.min(best, performance.now() - start);
    }
    return best;
  };
  const run = (space: string, length: number) =>
    fastest(`Your weight is 7${space.repeat(length)}kg`);
  for (const space of [" ", "\t", "\u00a0"]) {
    expect(run(space, 4 * SHORT) / run(space, SHORT)).toBeLessThan(8);
  }
}, 60_000);

it("still holds an amount behind a long run of spaces", () => {
  const gap = " ".repeat(300);
  const held = (text: string) => screenModelOutput(text, "tr", ["dose"]).block;
  expect(held(`Dozu${gap}2000 mg'a çıkarın.`)).toBe(true);
  expect(held(`Akşam${gap}iki tablet alın.`)).toBe(true);
  expect(held(`Sodyumu${gap}1500 mg'a düşürün.`)).toBe(false);
});
