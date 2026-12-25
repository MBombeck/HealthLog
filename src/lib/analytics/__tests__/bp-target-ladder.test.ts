import { describe, expect, it } from "vitest";

import { getBpTargets } from "@/lib/analytics/bp-targets";
import { buildVitalTargets } from "@/lib/targets/vitals-builder";
import { readSourceFolder } from "@/__tests__/helpers/source-files";
import { ageInYears } from "@/lib/tz/date-only";

/**
 * One age ladder for the blood-pressure target band. The dashboard, the
 * score and the share in target read `getBpTargets`; the targets panel read
 * a second ladder that stopped at 65, so from 80 the tile and the panel
 * disagreed on the same reading.
 */

const NOW = new Date("2026-07-21T12:00:00.000Z");
const TZ = "Europe/Berlin";

function panelBand(dateOfBirth: Date) {
  const card = buildVitalTargets({
    recentMeasurements: [],
    stepDays: [],
    restingPulseProxy: [],
    latestByType: {},
    average30ByType: {},
    heightCm: 178,
    age: ageInYears(dateOfBirth, TZ, NOW),
    gender: null,
    timezone: TZ,
    now: NOW,
    weightTargetOverride: null,
  } as unknown as Parameters<typeof buildVitalTargets>[0]);
  return card.targets.find((t) => t.type === "BLOOD_PRESSURE")?.range ?? null;
}

describe("blood-pressure target band: the panel reads the one ladder", () => {
  // Birthdays around the 65 and 80 boundaries, one of them falling on the
  // day itself in the user's zone.
  const births = [
    "1986-03-01T12:00:00.000Z",
    "1961-07-22T12:00:00.000Z",
    "1961-07-21T12:00:00.000Z",
    "1946-07-22T12:00:00.000Z",
    "1946-07-21T12:00:00.000Z",
    "1941-01-01T12:00:00.000Z",
  ];

  it.each(births)("born %s: the panel and getBpTargets agree", (iso) => {
    const dob = new Date(iso);
    const t = getBpTargets(dob, TZ, NOW);
    expect(t).not.toBeNull();
    expect(panelBand(dob)).toEqual({ min: t!.sysLow, max: t!.sysHigh });
  });

  it("at 85 the panel carries the 80-and-over band", () => {
    const dob = new Date("1941-01-01T12:00:00.000Z");
    expect(ageInYears(dob, TZ, NOW)).toBe(85);
    expect(panelBand(dob)).toEqual({ min: 130, max: 150 });
  });
});

// ── Structural guard: one file defines the ladder ──────────────────────
//
// Limit: the matcher only sees the keys `sysLow:` / `sysHigh:` followed by a
// number literal. A second ladder written in another shape (`{ min: 130,
// max: 139 }`, `sysHigh = 139`, or a band held in a named constant such as
// `sysHigh: SYS_HIGH_80`) would slip past it.

// Paths are relative to src/.
const LADDER_FILE = "lib/analytics/bp-targets.ts";
// A literal band (`sysLow: 120` / `sysHigh : 129`), whitespace-tolerant.
const BAND_LITERAL = /\bsys(?:Low|High)\s*:\s*\d/g;

function isProductionSource(rel: string): boolean {
  if (/(?:^|\/)(?:generated|__tests__)\//.test(rel)) return false;
  return !/\.test\.tsx?$/.test(rel);
}

function filesWithBandLiterals(
  files: Array<{ path: string; text: string }>,
): Record<string, number> {
  const hits: Record<string, number> = {};
  for (const { path, text } of files) {
    const count = text.match(BAND_LITERAL)?.length ?? 0;
    if (count > 0) hits[path] = count;
  }
  return hits;
}

describe("blood-pressure age ladder guard", () => {
  const files = readSourceFolder("src", {
    floor: 4000,
    include: isProductionSource,
  }).map(([path, text]) => ({ path, text }));
  const hits = filesWithBandLiterals(files);

  it("finds the ladder in bp-targets.ts (the matcher is not blind)", () => {
    expect(hits[LADDER_FILE] ?? 0).toBeGreaterThanOrEqual(3);
  });

  it("finds no literal band in any other source file", () => {
    const others = Object.keys(hits).filter((p) => p !== LADDER_FILE);
    expect(others).toEqual([]);
  });

  it("flags a second ladder written elsewhere", () => {
    expect(
      filesWithBandLiterals([
        {
          path: "src/lib/x.ts",
          text: "return { sysLow : 130, sysHigh: 139, diaLow: 70 };",
        },
      ]),
    ).toEqual({ "src/lib/x.ts": 2 });
  });
});
