import { describe, expect, it } from "vitest";

import { numberPair } from "../number-pair";

const fixed = (value: number, digits: number) => value.toFixed(digits);

describe("numberPair", () => {
  it("gives both numbers and the difference the same decimals", () => {
    expect(numberPair(84.52, 83.01, 1, fixed, "kg")).toEqual({
      from: "84.5",
      to: "83.0",
      unit: "kg",
      difference: "\u22121.5 kg",
    });
    // A whole difference between two broken numbers keeps the decimal.
    expect(numberPair(82.5, 84.5, 1, fixed, "kg").difference).toBe("+2.0 kg");
  });

  it("shows no decimals where neither number has any", () => {
    expect(numberPair(85.01, 83.02, 1, fixed)).toMatchObject({
      from: "85",
      to: "83",
      difference: "\u22122",
    });
  });

  it("takes the difference of the numbers as they read", () => {
    // 121.6 reads 122, 120.4 reads 120: two, not the 1.2 behind them.
    expect(numberPair(121.6, 120.4, 0, fixed).difference).toBe("\u22122");
    expect(numberPair(80.04, 79.96, 1, fixed).difference).toBeNull();
  });
});
