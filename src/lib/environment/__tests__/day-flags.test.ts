/**
 * v1.42 (#615) — the notable-day flags the chips and the Coach summary share.
 * Null is "not covered" and never raises a flag; each mark is inclusive.
 *
 * #2138: a warm night is warm for its place: at or above 20 °C and
 * above the 90th percentile of the 30 stored nights before it at the same
 * place, with the absolute mark alone while fewer than 14 such nights exist.
 */
import { describe, expect, it } from "vitest";

import {
  highPollenKinds,
  hotNightDates,
  isHotNight,
  isVeryPoorAir,
  pollenMax,
} from "../day-flags";

const NONE = {
  alder: null,
  birch: null,
  grass: null,
  mugwort: null,
  olive: null,
  ragweed: null,
};

describe("day flags", () => {
  it("marks a tropical night at 20 °C and not below, and never for null", () => {
    expect(isHotNight(20, [])).toBe(true);
    expect(isHotNight(19.9, [])).toBe(false);
    expect(isHotNight(null, [])).toBe(false);
  });

  it("marks very poor air from the index's very-poor band", () => {
    expect(isVeryPoorAir(80)).toBe(true);
    expect(isVeryPoorAir(79)).toBe(false);
    expect(isVeryPoorAir(null)).toBe(false);
  });

  it("marks pollen per kind at its own high mark", () => {
    expect(highPollenKinds({ ...NONE, birch: 100, grass: 49 })).toEqual([
      "birch",
    ]);
    expect(highPollenKinds({ ...NONE, grass: 50, ragweed: 50 })).toEqual([
      "grass",
      "ragweed",
    ]);
    expect(highPollenKinds(NONE)).toEqual([]);
  });

  it("takes the pollen high over covered kinds only", () => {
    expect(pollenMax(NONE)).toBeNull();
    expect(pollenMax({ ...NONE, alder: 0 })).toBe(0);
    expect(pollenMax({ ...NONE, alder: 3, grass: 12 })).toBe(12);
  });
});

/** `count` consecutive dates from `start`, one night each. */
function series(
  start: string,
  place: string | null,
  mins: readonly number[],
): Array<{ date: string; place: string | null; tempMin: number | null }> {
  const first = Date.parse(`${start}T00:00:00Z`);
  return mins.map((tempMin, i) => ({
    date: new Date(first + i * 86_400_000).toISOString().slice(0, 10),
    place,
    tempMin,
  }));
}

/** A deterministic wobble around `base`, `amplitude` either side. */
function wobble(count: number, base: number, amplitude: number): number[] {
  return Array.from(
    { length: count },
    (_, i) =>
      Math.round(
        (base + amplitude * Math.sin(i * 0.9) * Math.cos(i * 0.37)) * 10,
      ) / 10,
  );
}

describe("warm night relative to the place (#2138)", () => {
  it("flags a tropical place rarely, not every night", () => {
    // San Juan-like: the minimum never falls below 22 °C.
    const mins = wobble(90, 23.5, 1.5);
    expect(Math.min(...mins)).toBeGreaterThanOrEqual(22);
    const hot = hotNightDates(series("2026-09-19", "18.5,-66.1", mins));
    // The first 14 nights have no history and keep the absolute mark.
    const judged = [...hot].filter((date) => date >= "2026-10-03");
    expect(judged.length).toBeGreaterThan(0);
    expect(judged.length).toBeLessThanOrEqual(76 * 0.15);
  });

  it("flags the one tropical night of a European summer", () => {
    const mins = [...wobble(40, 14, 3), 21];
    const nights = series("2026-06-01", "51.5,7.2", mins);
    const hot = hotNightDates(nights);
    expect([...hot]).toEqual([nights[40].date]);
  });

  it("keeps the absolute mark while fewer than 14 nights precede", () => {
    const nights = series("2026-07-01", "18.5,-66.1", Array(14).fill(24));
    const hot = hotNightDates(nights);
    // Nights 1 to 14 have 0 to 13 nights before them: every one is warm.
    expect(hot.size).toBe(14);
    expect(isHotNight(24, Array(13).fill(24))).toBe(true);
    expect(isHotNight(24, Array(14).fill(24))).toBe(false);
    expect(isHotNight(19, Array(5).fill(10))).toBe(false);
  });

  it("judges each night against its own place's history", () => {
    const home = series("2026-06-01", "51.5,7.2", wobble(40, 15, 2));
    const away = series("2026-07-11", "18.5,-66.1", wobble(30, 24, 1));
    const back = series("2026-08-10", "51.5,7.2", [21]);
    const hot = hotNightDates([...home, ...away, ...back]);
    // Back home, 21 °C is warm against home's nights, although the 30 stored
    // nights just before it (all away, all above 21) would say otherwise.
    expect(hot.has(back[0].date)).toBe(true);
    // Away, the first 14 nights have no history there and keep the mark;
    // after that the away nights are judged against the away nights only.
    const awayJudged = away.slice(14).filter((n) => hot.has(n.date));
    expect(awayJudged.length).toBeLessThanOrEqual(3);
    expect(away.slice(0, 14).every((n) => hot.has(n.date))).toBe(true);
  });

  it("judges a night of unknown place by the absolute mark alone", () => {
    const nights = [
      ...series("2026-06-01", "18.5,-66.1", Array(30).fill(25)),
      ...series("2026-07-01", null, [25]),
    ];
    expect(hotNightDates(nights).has("2026-07-01")).toBe(true);
  });

  it("looks back over the 30 preceding nights only", () => {
    // 30 hot nights long ago, then 30 cool ones: a 21 °C night is warm.
    const nights = series("2026-05-01", "51.5,7.2", [
      ...Array(30).fill(26),
      ...Array(30).fill(14),
      21,
    ]);
    expect(hotNightDates(nights).has(nights[60].date)).toBe(true);
  });
});
