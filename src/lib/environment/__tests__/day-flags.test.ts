/**
 * v1.42 (#615) — the notable-day flags the chips and the Coach summary share.
 * Null is "not covered" and never raises a flag; each mark is inclusive.
 *
 * #2138: a warm night is warm for its place: at or above 20 °C and above the
 * 90th percentile of the place's stored nights 31 to 365 days earlier, with
 * the absolute mark alone while fewer than 14 such nights exist. The recent
 * month stays out of the reference, so a heat wave never raises its own bar.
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
  it("keeps counting every night of a heat wave", () => {
    // A year from January, then a 14-night heat wave in mid July.
    const year = series("2025-07-01", BOCHUM, temperateYear(380));
    const wave = series(
      "2026-07-16",
      BOCHUM,
      [21, 23, 23, 23, 23, 23, 23, 23, 23, 23, 22.5, 22, 21.5, 21],
    );
    const hot = hotNightDates([...year, ...wave]);
    expect(wave.filter((n) => hot.has(n.date))).toHaveLength(14);
    // A constant wave too, as long as it lasts.
    const flat = series("2026-07-16", BOCHUM, Array(10).fill(21));
    const hotFlat = hotNightDates([...year, ...flat]);
    expect(flat.filter((n) => hotFlat.has(n.date))).toHaveLength(10);
  });

  it("flags a tropical place rarely, not every night", () => {
    // San Juan-like: the minimum never falls below 22 °C.
    const mins = wobble(500, 23.5, 1.5);
    expect(Math.min(...mins)).toBeGreaterThanOrEqual(22);
    const nights = series("2025-01-01", SAN_JUAN, mins);
    const hot = hotNightDates(nights);
    // From day 45 on, at least 14 nights lie 31 or more days back.
    const judged = nights.slice(45);
    const flagged = judged.filter((n) => hot.has(n.date)).length;
    expect(flagged).toBeGreaterThan(0);
    expect(flagged).toBeLessThanOrEqual(judged.length * 0.15);
  });

  it("flags the one tropical night of a European summer", () => {
    const year = series("2025-07-01", BOCHUM, temperateYear(380));
    const night = series("2026-07-16", BOCHUM, [21]);
    expect([...hotNightDates([...year, ...night])]).toEqual([night[0].date]);
  });

  it("keeps the absolute mark while fewer than 14 reference nights exist", () => {
    // 44 nights: the last one has 14 nights 31 or more days back.
    const nights = series("2026-07-01", SAN_JUAN, Array(45).fill(24));
    const hot = hotNightDates(nights);
    expect(nights.slice(0, 44).every((n) => hot.has(n.date))).toBe(true);
    expect(hot.has(nights[44].date)).toBe(false);
    expect(isHotNight(24, Array(13).fill(24))).toBe(true);
    expect(isHotNight(24, Array(14).fill(24))).toBe(false);
    expect(isHotNight(19, Array(5).fill(10))).toBe(false);
  });

  it("judges each night against its own place's history", () => {
    const home = series("2025-06-01", BOCHUM, temperateYear(400));
    const away = series("2026-07-06", SAN_JUAN, wobble(60, 24, 1));
    const back = series("2026-09-04", BOCHUM, [21]);
    const hot = hotNightDates([...home, ...away, ...back]);
    // Back home, 21 °C is warm against home's nights, although every night of
    // the last two months (all away, all above 22) would say otherwise.
    expect(hot.has(back[0].date)).toBe(true);
    // Away, the first 44 nights have no reference there and keep the mark;
    // after that the away nights are judged against the away nights only.
    expect(away.slice(0, 44).every((n) => hot.has(n.date))).toBe(true);
    const awayJudged = away.slice(44).filter((n) => hot.has(n.date));
    expect(awayJudged.length).toBeLessThanOrEqual(3);
  });

  it("compares with the last year, not with nights older than that", () => {
    const nights = series("2025-01-01", BOCHUM, [
      ...Array(60).fill(26),
      ...Array(340).fill(14),
      21,
    ]);
    expect(hotNightDates(nights).has(nights[400].date)).toBe(true);
  });

  it("judges a night of unknown place by the absolute mark alone", () => {
    const nights = [
      ...series("2026-01-01", SAN_JUAN, Array(100).fill(25)),
      ...series("2026-04-11", null, [25]),
    ];
    expect(hotNightDates(nights).has("2026-04-11")).toBe(true);
  });
});
