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

  it("sees the scatter of whole numbers that mostly read the same", () => {
    /** `n` days at `usual`, of which `rare` read `other`, spread evenly. */
    const steps = (n: number, usual: number, rare: number, other: number) =>
      Array.from({ length: n }, (_, i) =>
        Math.floor(((i + 1) * rare) / n) > Math.floor((i * rare) / n)
          ? other
          : usual,
      );
    expect(levelChange("MOOD", steps(30, 3, 2, 4), steps(30, 3, 8, 4))).toBe(
      "same",
    );
    expect(
      levelChange("metric:abc", steps(14, 0, 0, 1), steps(14, 0, 3, 1)),
    ).toBe("same");
    // A step every day took is a change all the same.
    expect(levelChange("MOOD", steps(30, 3, 2, 4), steps(30, 4, 2, 3))).toBe(
      "up",
    );
  });

  it("rarely invents a direction where nothing changed", () => {
    // A fixed sequence (mulberry32), so the share is the same on every run.
    let state = 20261231;
    const random = () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const mood = () => {
      const r = random();
      return r < 0.7 ? 3 : r < 0.85 ? 2 : 4;
    };
    const count = () => (random() < 0.3 ? 1 : 0);
    for (const [key, day] of [
      ["MOOD", mood],
      ["metric:abc", count],
    ] as const) {
      for (const n of [7, 14, 30]) {
        const side = () => Array.from({ length: n }, day);
        let named = 0;
        for (let i = 0; i < 2000; i++)
          if (levelChange(key, side(), side()) !== "same") named++;
        expect(named / 2000, `${key}, ${n} days`).toBeLessThan(0.08);
      }
    }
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
