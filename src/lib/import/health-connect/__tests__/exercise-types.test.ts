/**
 * Health Connect exercise types in both numberings: the Jetpack constants the
 * Android sync sends and the platform codes the export database stores.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import {
  decisiveHealthConnectCodes,
  decisiveHealthConnectScheme,
  legacyWrittenHealthConnectSport,
  mapHealthConnectSportType,
} from "../exercise-types";

describe("Jetpack ExerciseSessionRecord.EXERCISE_TYPE_* (the sync)", () => {
  it("maps the codes a synced walk, swim, run and hike arrive with", () => {
    expect(mapHealthConnectSportType(79, "androidx")).toBe("walking");
    expect(mapHealthConnectSportType(74, "androidx")).toBe("swimming");
    expect(mapHealthConnectSportType(56, "androidx")).toBe("running");
    expect(mapHealthConnectSportType(37, "androidx")).toBe("hiking");
  });

  it("maps every constant that has a canonical sport", () => {
    const expected: Record<number, string> = {
      0: "other", // OTHER_WORKOUT
      2: "badminton",
      5: "basketball",
      8: "cycling", // BIKING
      9: "cycling", // BIKING_STATIONARY
      10: "crossTraining", // BOOT_CAMP
      13: "strength", // CALISTHENICS
      16: "dance",
      25: "elliptical",
      26: "mixedCardio", // EXERCISE_CLASS
      32: "golf",
      33: "mindAndBody", // GUIDED_BREATHING
      36: "hiit",
      37: "hiking",
      48: "mindAndBody", // PILATES
      51: "climbing", // ROCK_CLIMBING
      53: "rowing",
      54: "rowing", // ROWING_MACHINE
      56: "running",
      57: "running", // RUNNING_TREADMILL
      64: "soccer",
      68: "stairClimber",
      69: "stairClimber", // STAIR_CLIMBING_MACHINE
      70: "strength", // STRENGTH_TRAINING
      71: "mindAndBody", // STRETCHING
      72: "surfing",
      73: "swimming", // SWIMMING_OPEN_WATER
      74: "swimming", // SWIMMING_POOL
      76: "tennis",
      79: "walking",
      81: "strength", // WEIGHTLIFTING
      83: "yoga",
    };
    for (const [code, sport] of Object.entries(expected)) {
      expect(mapHealthConnectSportType(Number(code), "androidx"), code).toBe(
        sport,
      );
    }
  });

  it("sends constants without a counterpart and unknown codes to other", () => {
    // Sailing, skiing, fencing, and numbers Jetpack does not define.
    for (const code of [58, 61, 27, 1, 3, 999, -1]) {
      expect(mapHealthConnectSportType(code, "androidx"), String(code)).toBe(
        "other",
      );
    }
    expect(mapHealthConnectSportType(null, "androidx")).toBe("other");
    expect(mapHealthConnectSportType("56", "androidx")).toBe("other");
    expect(mapHealthConnectSportType(56.5, "androidx")).toBe("other");
  });
});

describe("platform ExerciseSessionType (the export database)", () => {
  it("maps the export's codes for the same four sports", () => {
    expect(mapHealthConnectSportType(53, "platform")).toBe("walking");
    expect(mapHealthConnectSportType(49, "platform")).toBe("swimming");
    expect(mapHealthConnectSportType(33, "platform")).toBe("running");
    expect(mapHealthConnectSportType(21, "platform")).toBe("hiking");
  });

  it("resolves every platform code to its Jetpack twin's sport", () => {
    // The table the export import used, which was keyed on platform codes,
    // plus the sports it used to leave on "other" that every other source
    // buckets (paddling, racket sports, climbing, snowshoeing, surfing, water polo).
    const exportTable: Record<number, string> = {
      1: "badminton",
      3: "basketball",
      4: "cycling",
      5: "cycling",
      6: "crossTraining",
      8: "strength",
      10: "dance",
      11: "mixedCardio",
      16: "golf",
      17: "mindAndBody",
      20: "hiit",
      21: "hiking",
      25: "rowing", // PADDLING
      27: "mindAndBody",
      28: "tennis", // RACQUETBALL
      29: "climbing", // ROCK_CLIMBING
      31: "rowing",
      33: "running",
      34: "running",
      40: "hiking", // SNOWSHOEING
      41: "soccer",
      43: "tennis", // SQUASH
      44: "stairClimber",
      45: "strength",
      46: "mindAndBody",
      47: "surfing", // SURFING
      48: "swimming",
      49: "swimming",
      50: "tennis", // TABLE_TENNIS
      51: "tennis",
      53: "walking",
      54: "swimming", // WATER_POLO
      55: "strength",
      57: "yoga",
      58: "other",
      59: "stairClimber",
      60: "elliptical",
      61: "rowing",
    };
    for (let code = -1; code <= 120; code++) {
      expect(mapHealthConnectSportType(code, "platform"), String(code)).toBe(
        exportTable[code] ?? "other",
      );
    }
  });
});

describe("what the old table wrote (unstamped rows)", () => {
  it("stays the table that read every code as a platform one", () => {
    // Rows stored before the numbering was recorded hold these values. The
    // current table files some of these codes differently (platform 25
    // paddling is rowing now), so a repair asking whether a row still holds
    // "what the old table wrote" must ask this frozen copy.
    const written: Record<number, string> = {
      1: "badminton",
      3: "basketball",
      4: "cycling",
      5: "cycling",
      6: "crossTraining",
      8: "strength",
      10: "dance",
      11: "mixedCardio",
      16: "golf",
      17: "mindAndBody",
      20: "hiit",
      21: "hiking",
      27: "mindAndBody",
      31: "rowing",
      33: "running",
      34: "running",
      41: "soccer",
      44: "stairClimber",
      45: "strength",
      46: "mindAndBody",
      48: "swimming",
      49: "swimming",
      51: "tennis",
      53: "walking",
      55: "strength",
      57: "yoga",
      58: "other",
      59: "stairClimber",
      60: "elliptical",
      61: "rowing",
    };
    for (let code = -1; code <= 120; code++) {
      expect(legacyWrittenHealthConnectSport(code), String(code)).toBe(
        written[code] ?? "other",
      );
    }
    // A synced elliptical (25), racquetball (50) and rowing machine (54) were
    // written as "other"; the current platform table answers something else.
    for (const code of [25, 50, 54]) {
      expect(legacyWrittenHealthConnectSport(code)).toBe("other");
      expect(mapHealthConnectSportType(code, "platform")).not.toBe("other");
    }
  });

  it("is the only reference for it: no source fixes the numbering by hand", () => {
    // A call with a literal numbering is how "what was stored before" gets
    // read from the current table, whose buckets move. Every live caller
    // passes the numbering the code arrived in.
    const root = join(__dirname, "..", "..", "..", "..");
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "__tests__" || entry.name === "generated")
            continue;
          walk(path);
        } else if (
          /\.tsx?$/.test(entry.name) &&
          !/\.test\.tsx?$/.test(entry.name)
        ) {
          files.push(path);
        }
      }
    };
    walk(root);
    const callers = files.filter((f) =>
      /mapHealthConnectSportType\s*\(/.test(readFileSync(f, "utf8")),
    );
    expect(callers.length).toBeGreaterThan(1);
    const literal =
      /mapHealthConnectSportType\s*\([^()]*,\s*["'`](?:platform|androidx)["'`]\s*\)/;
    const offenders = callers
      .filter((f) => literal.test(readFileSync(f, "utf8")))
      .map((f) => relative(root, f));
    expect(offenders).toEqual([]);
  });
});

describe("the numbering a stored code decides on its own", () => {
  // Every `const val EXERCISE_TYPE_*` in androidx-main
  // `connect-client/.../records/ExerciseSessionRecord.kt`.
  const JETPACK = [
    0, 2, 4, 5, 8, 9, 10, 11, 13, 14, 16, 25, 26, 27, 28, 29, 31, 32, 33, 34,
    35, 36, 37, 38, 39, 44, 46, 47, 48, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59,
    60, 61, 62, 63, 64, 65, 66, 68, 69, 70, 71, 72, 73, 74, 75, 76, 78, 79, 80,
    81, 82, 83,
  ];
  // AOSP `ExerciseSessionType.EXERCISE_SESSION_TYPE_*`: 0 to 61, no gaps.
  const PLATFORM = Array.from({ length: 62 }, (_, i) => i);

  it("decides exactly the codes one numbering defines and the other does not", () => {
    for (let code = -1; code <= 120; code++) {
      const jetpack = JETPACK.includes(code);
      const platform = PLATFORM.includes(code);
      const expected =
        jetpack && !platform
          ? "androidx"
          : platform && !jetpack
            ? "platform"
            : null;
      expect(decisiveHealthConnectScheme(code), String(code)).toBe(expected);
    }
  });

  it("decides the reported walk and swim but not the run and hike", () => {
    expect(decisiveHealthConnectScheme(79)).toBe("androidx");
    expect(decisiveHealthConnectScheme(74)).toBe("androidx");
    // Platform 56 is wheelchair and 37 skating: both numberings define them.
    expect(decisiveHealthConnectScheme(56)).toBeNull();
    expect(decisiveHealthConnectScheme(37)).toBeNull();
  });

  it("lists every decided code once, ascending", () => {
    const codes = decisiveHealthConnectCodes();
    expect(codes).toEqual([...new Set(codes)].sort((a, b) => a - b));
    expect(
      codes.filter((c) => decisiveHealthConnectScheme(c) === "androidx"),
    ).toEqual([
      62, 63, 64, 65, 66, 68, 69, 70, 71, 72, 73, 74, 75, 76, 78, 79, 80, 81,
      82, 83,
    ]);
    expect(
      codes.filter((c) => decisiveHealthConnectScheme(c) === "platform"),
    ).toEqual([
      1, 3, 6, 7, 12, 15, 17, 18, 19, 20, 21, 22, 23, 24, 30, 40, 41, 42, 43,
      45, 49,
    ]);
  });
});
