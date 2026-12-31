import { describe, expect, it } from "vitest";

import { sameReadings, sameShownValue } from "../same-reading";

const at = (seconds: number) => new Date(1_780_000_000_000 + seconds * 1000);
const weight = (value: number, s = 0) => ({
  type: "WEIGHT" as const,
  value,
  measuredAt: at(s),
});
const sys = (value: number, s = 0) => ({
  type: "BLOOD_PRESSURE_SYS" as const,
  value,
  measuredAt: at(s),
});
const dia = (value: number, s = 0) => ({
  type: "BLOOD_PRESSURE_DIA" as const,
  value,
  measuredAt: at(s),
});

describe("sameReadings", () => {
  it("needs the same type, two seconds and the same number", () => {
    const rows = [weight(74.2), weight(74.2, 60), weight(74.3)];
    const twin = weight(74.2, 2);
    expect([...sameReadings(rows, [twin])]).toEqual([[0, twin]]);
    expect(sameReadings([weight(74.2)], [weight(74.2, 3)]).size).toBe(0);
    expect(sameReadings([weight(74.2)], [weight(74.200001)]).size).toBe(0);
  });

  it("takes both halves of a blood pressure or neither", () => {
    const pair = [sys(121), dia(79)];
    expect(sameReadings(pair, [sys(121, 1), dia(79, 1)]).size).toBe(2);
    expect(sameReadings(pair, [sys(121, 1), dia(85, 1)]).size).toBe(0);
    expect(sameReadings(pair, [sys(121, 1)]).size).toBe(0);
    expect(sameReadings([sys(121)], [sys(121, 1), dia(79, 1)]).size).toBe(0);
  });
});

describe("sameReadings with a wider span", () => {
  const hour = ({ measuredAt }: { measuredAt: Date }) => ({
    from: new Date(measuredAt.getTime() - 3_600_000),
    to: new Date(measuredAt.getTime() + 3_600_000),
  });
  const same = (
    rows: Parameters<typeof sameReadings>[0],
    others: Parameters<typeof sameReadings>[1],
  ) => sameReadings(rows, others, sameShownValue, hour).size;

  it("finds a twin inside it, not beside it", () => {
    expect(same([weight(74.2)], [weight(74.2, 3_600)])).toBe(1);
    expect(same([weight(74.2)], [weight(74.2, 3_601)])).toBe(0);
  });

  it("takes both halves from one reading, never from two", () => {
    const pair = [sys(121), dia(79)];
    expect(same(pair, [sys(121, 900), dia(79, 900)])).toBe(2);
    expect(
      same(pair, [sys(121, 900), dia(90, 900), sys(140, 1800), dia(79, 1800)]),
    ).toBe(0);
  });
});

describe("sameShownValue", () => {
  it("forgives what no one can see, and no more", () => {
    expect(sameShownValue("WEIGHT", 74.2, 74.2000004)).toBe(true);
    expect(sameShownValue("BODY_FAT", 21.4, 21.449)).toBe(true);
    expect(sameShownValue("WEIGHT", 74.2, 74.3)).toBe(false);
    expect(sameShownValue("VISCERAL_FAT", 7, 7.4)).toBe(true);
    expect(sameShownValue("VISCERAL_FAT", 7, 8)).toBe(false);
  });
});
