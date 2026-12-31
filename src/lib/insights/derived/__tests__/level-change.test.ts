import { describe, expect, it } from "vitest";

import { levelChange } from "../level-change";

/** `n` days around `level`, swinging by `swing` either way. */
const days = (level: number, n: number, swing = 0) =>
  Array.from({ length: n }, (_, i) => level + (i % 2 === 0 ? swing : -swing));

describe("levelChange", () => {
  it("names a change past the limit of its value, both ways", () => {
    const sys = (to: number) =>
      levelChange("BLOOD_PRESSURE_SYS", days(135, 20, 3), days(to, 20, 3));
    expect(sys(128)).toBe("down");
    expect(sys(142)).toBe("up");
    expect(sys(132)).toBe("same");
  });

  it("counts a difference of exactly the limit", () => {
    expect(levelChange("WEIGHT", days(80, 14), days(79, 14))).toBe("down");
    expect(levelChange("WEIGHT", days(80, 14), days(79.1, 14))).toBe("same");
  });

  it("asks more of a value that scatters", () => {
    // Six apart clears the limit of five, but not days that swing by twelve.
    expect(
      levelChange("BLOOD_PRESSURE_SYS", days(136, 14, 12), days(130, 14, 12)),
    ).toBe("same");
    expect(
      levelChange("BLOOD_PRESSURE_SYS", days(136, 14, 2), days(130, 14, 2)),
    ).toBe("down");
  });

  it("takes no direction from one wild day", () => {
    const after = [...days(80, 13, 0.1), 110];
    expect(levelChange("WEIGHT", days(80, 14, 0.1), after)).toBe("same");
    // A real change is not hidden by a wild day the other way.
    expect(levelChange("WEIGHT", days(84, 14, 0.1), days(80, 14, 0.1))).toBe(
      "down",
    );
  });

  it("takes five percent of the level where a value has no limit", () => {
    expect(levelChange("ACTIVITY_STEPS", days(8000, 14), days(8300, 14))).toBe(
      "same",
    );
    expect(levelChange("ACTIVITY_STEPS", days(8000, 14), days(8500, 14))).toBe(
      "up",
    );
    expect(levelChange("metric:abc", days(10, 14), days(10.4, 14))).toBe(
      "same",
    );
    expect(levelChange("symptom:abc", days(4, 14), days(3, 14))).toBe("down");
  });

  it("measures a temperature by its own wobble, not by percent", () => {
    expect(
      levelChange("BODY_TEMPERATURE", days(36.6, 14), days(37.1, 14)),
    ).toBe("up");
  });

  it("says nothing for an empty side or no difference", () => {
    expect(levelChange("WEIGHT", [], days(80, 14))).toBe("same");
    expect(levelChange("metric:abc", days(0, 14), days(0, 14))).toBe("same");
  });
});
