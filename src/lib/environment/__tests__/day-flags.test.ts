/**
 * v1.42 (#615) — the notable-day flags the chips and the Coach summary share.
 * Null is "not covered" and never raises a flag; each mark is inclusive.
 *
 * #2138: a warm night is warm for its place: at or above 20 °C and above the
 * 90th percentile of the place's nights in the same season of the two years
 * before (the date ±15 days). Without 14 such nights, the place's cooler
 * nights of the past year stand in (nights at 20 °C and up left out); with
 * fewer than 14 of those, no night is flagged.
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
    const cool = Array(14).fill(12);
    expect(isHotNight(20, cool)).toBe(true);
    expect(isHotNight(19.9, cool)).toBe(false);
    expect(isHotNight(null, cool)).toBe(false);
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

/** One night a day from `start`, all at `place`. */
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

/** A year of Bochum-like nights: about 2 °C in winter, 16 °C in summer. */
function temperateYear(count: number): number[] {
  return Array.from(
    { length: count },
    (_, i) =>
      Math.round(
        (9 - 7 * Math.cos((2 * Math.PI * i) / 365) + Math.sin(i * 0.9)) * 10,
      ) / 10,
  );
}

const BOCHUM = "51.5,7.2";
const SAN_JUAN = "18.5,-66.1";

describe("warm night relative to the place (#2138)", () => {
  it("keeps counting every night of a heat wave, however long", () => {
    const history = series("2025-01-01", BOCHUM, temperateYear(560));
    // 45 nights from mid July, and a 90-night season of them.
    const wave = series("2026-07-15", BOCHUM, Array(45).fill(23));
    const hot = hotNightDates([...history, ...wave]);
    expect(wave.filter((n) => hot.has(n.date))).toHaveLength(45);
    const long = series("2026-07-15", BOCHUM, wobble(90, 22.5, 1));
    const hotLong = hotNightDates([...history, ...long]);
    expect(long.filter((n) => hotLong.has(n.date))).toHaveLength(90);
  });

  it("flags a tropical place rarely, not every night", () => {
    // San Juan-like: the minimum never falls below 22 °C.
    const mins = wobble(800, 23.5, 1.5);
    expect(Math.min(...mins)).toBeGreaterThanOrEqual(22);
    const nights = series("2024-11-01", SAN_JUAN, mins);
    const hot = hotNightDates(nights);
    // The first year has no season and no cool night to compare with:
    // nothing is flagged. After it, against the season a year before: rare.
    expect(nights.slice(0, 365).filter((n) => hot.has(n.date))).toHaveLength(0);
    const judged = nights.slice(400);
    const flagged = judged.filter((n) => hot.has(n.date)).length;
    expect(flagged).toBeGreaterThan(0);
    expect(flagged).toBeLessThanOrEqual(judged.length * 0.15);
    // Twenty nights at a new tropical place: none.
    const fresh = series("2026-07-01", "10.5,-66.9", wobble(20, 25, 1.5));
    expect(hotNightDates(fresh).size).toBe(0);
  });

  it("flags the one tropical night of a European summer", () => {
    const year = series("2025-07-01", BOCHUM, temperateYear(380));
    const night = series("2026-07-16", BOCHUM, [21]);
    expect([...hotNightDates([...year, ...night])]).toEqual([night[0].date]);
  });

  it("compares a summer with the summers before, not with the year", () => {
    // Last summer was tropical at the place: 22 °C this summer is ordinary.
    const lastYear = series("2025-06-01", BOCHUM, [
      ...Array(92).fill(23),
      ...Array(273).fill(12),
    ]);
    const now = series("2026-06-01", BOCHUM, Array(30).fill(22));
    const hot = hotNightDates([...lastYear, ...now]);
    expect(now.filter((n) => hot.has(n.date))).toHaveLength(0);
  });

  it("stands in with the place's cooler nights in the first year", () => {
    // Under a year at the place: no season a year back.
    const spring = series("2026-04-01", BOCHUM, Array(100).fill(12));
    const night = series("2026-07-10", BOCHUM, [21]);
    expect(hotNightDates([...spring, ...night]).has(night[0].date)).toBe(true);
  });

  it("keeps counting a heat wave in the first year", () => {
    const spring = series("2026-04-01", BOCHUM, Array(100).fill(12));
    const wave = series("2026-07-10", BOCHUM, Array(45).fill(23));
    const hot = hotNightDates([...spring, ...wave]);
    expect(wave.filter((n) => hot.has(n.date))).toHaveLength(45);
  });

  it("flags nothing until 14 nights can compare", () => {
    const nights = series("2026-07-01", BOCHUM, [12, 13, 25, 26, 25]);
    expect(hotNightDates(nights).size).toBe(0);
    expect(isHotNight(24, Array(13).fill(12))).toBe(false);
    expect(isHotNight(24, Array(14).fill(12))).toBe(true);
    expect(isHotNight(24, Array(14).fill(24))).toBe(false);
    expect(isHotNight(19, Array(14).fill(10))).toBe(false);
  });

  it("judges each night against its own place's history", () => {
    const home = series("2025-06-01", BOCHUM, temperateYear(400));
    const away = series("2026-07-06", SAN_JUAN, wobble(60, 24, 1));
    const back = series("2026-09-04", BOCHUM, [21]);
    const hot = hotNightDates([...home, ...away, ...back]);
    // Back home, 21 °C is warm against home's nights, although every night of
    // the last two months (all away, all above 22) would say otherwise.
    expect(hot.has(back[0].date)).toBe(true);
    // Away, the tropical nights have no cooler night there to compare with,
    // so none is flagged; home's cool nights do not count for them.
    expect(away.filter((n) => hot.has(n.date))).toHaveLength(0);
  });

  it("looks back two years, not further", () => {
    // A tropical summer three years ago, cool summers since: 21 °C is warm.
    const nights = series("2023-06-01", BOCHUM, [
      ...Array(92).fill(26),
      ...Array(1004).fill(14),
      21,
    ]);
    expect(hotNightDates(nights).has(nights[1096].date)).toBe(true);
  });

  it("flags no night of unknown place", () => {
    const nights = [
      ...series("2026-01-01", SAN_JUAN, Array(100).fill(25)),
      ...series("2026-04-11", null, [25]),
    ];
    expect(hotNightDates(nights).has("2026-04-11")).toBe(false);
  });
});
