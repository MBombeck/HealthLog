import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ prisma: { user: { findUnique } } }));

import {
  bmiSeriesFor,
  storedSeriesFor,
  storedTypesFor,
} from "@/lib/measurements/bmi-read";

describe("which series answers for BMI", () => {
  beforeEach(() => findUnique.mockReset());

  it("is the weight over the squared height with a height in the profile", () => {
    const { type, factor } = bmiSeriesFor(180);
    expect(type).toBe("WEIGHT");
    expect(81 * factor).toBeCloseTo(25, 10);
  });

  it.each([null, undefined, 0, -3, Number.NaN])(
    "is the scale's own value for a height of %s",
    (heightCm) => {
      expect(bmiSeriesFor(heightCm)).toEqual({
        type: "BODY_MASS_INDEX",
        factor: 1,
      });
    },
  );

  it("leaves every other type alone, without a read", async () => {
    expect(await storedSeriesFor("u", "BODY_FAT")).toEqual({
      type: "BODY_FAT",
      factor: 1,
    });
    expect((await storedTypesFor("u", ["PULSE"])).bmi).toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("asks for the weight once when both were asked for", async () => {
    findUnique.mockResolvedValue({ heightCm: 180 });
    const { types, bmi } = await storedTypesFor("u", [
      "WEIGHT",
      "BODY_MASS_INDEX",
      "BODY_FAT",
    ]);
    expect(types).toEqual(["WEIGHT", "BODY_FAT"]);
    expect(bmi?.type).toBe("WEIGHT");
  });
});
