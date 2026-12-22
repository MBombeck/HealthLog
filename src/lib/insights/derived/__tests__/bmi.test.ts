import { describe, it, expect, vi, beforeEach } from "vitest";

// The weight card's own reads: its headline (`readLatestCanonical`) and its
// daily means (`readDayMeanSeries`). A database without the cycle model reads
// as no pregnancy.
const readLatestCanonical = vi.fn();
const readDayMeanSeries = vi.fn();
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/measurements/latest-canonical", () => ({
  readLatestCanonical: (...a: unknown[]) => readLatestCanonical(...a),
}));
vi.mock("@/lib/rollups/measurement-read", () => ({
  loadUserSourcePriority: async () => null,
}));
vi.mock("@/lib/rollups/measurement-coverage", () => ({
  probeRollupCoverage: async () => new Map(),
}));
vi.mock("../baseline", () => ({
  readDayMeanSeries: (...a: unknown[]) => readDayMeanSeries(...a),
}));

/** The weight card's headline and its daily means, in kg. */
function weightCard(latest: number | null, dayMeans: number[] = []) {
  readLatestCanonical.mockResolvedValueOnce(
    latest === null
      ? []
      : [{ type: "WEIGHT", value: latest, measured_at: NOW }],
  );
  readDayMeanSeries.mockResolvedValueOnce({
    points: dayMeans.map((mean, i) => ({ day: `2026-05-${10 + i}`, mean })),
    source: "DAY",
  });
}

import { computeBmi, classifyBmi } from "../bmi";

const NOW = new Date("2026-06-02T07:00:00Z");

beforeEach(() => vi.clearAllMocks());

describe("classifyBmi (WHO)", () => {
  it("underweight < 18.5 (yellow)", () => {
    expect(classifyBmi(17)).toEqual({
      category: "underweight",
      band: "yellow",
    });
  });
  it("normal 18.5–24.9 (green)", () => {
    expect(classifyBmi(22)).toEqual({ category: "normal", band: "green" });
  });
  it("overweight 25–29.9 (yellow)", () => {
    expect(classifyBmi(27)).toEqual({ category: "overweight", band: "yellow" });
  });
  it("obese ≥ 30 (red)", () => {
    expect(classifyBmi(31)).toEqual({ category: "obese", band: "red" });
  });
  it("puts each WHO cut-off in the upper category, every obesity grade obese", () => {
    expect(classifyBmi(18.5).category).toBe("normal");
    expect(classifyBmi(25).category).toBe("overweight");
    expect(classifyBmi(30).category).toBe("obese");
    expect(classifyBmi(45)).toEqual({ category: "obese", band: "red" });
  });
});

describe("computeBmi", () => {
  it("insufficient with no height on profile (never reads weight)", async () => {
    const r = await computeBmi(
      "u1",
      { ageYears: 40, sex: "MALE", heightCm: null },
      { now: NOW },
    );
    expect(r.status).toBe("insufficient");
    if (r.status === "insufficient")
      expect(r.reason).toBe("no_height_on_profile");
    expect(readLatestCanonical).not.toHaveBeenCalled();
  });

  it("insufficient when height present but no recent weight", async () => {
    weightCard(null);
    const r = await computeBmi(
      "u1",
      { ageYears: 40, sex: "MALE", heightCm: 180 },
      { now: NOW },
    );
    expect(r.status).toBe("insufficient");
    if (r.status === "insufficient")
      expect(r.reason).toBe("no_weight_in_window");
  });

  it("ok exact BMI from weight + height", async () => {
    weightCard(80, [80]);
    const r = await computeBmi(
      "u1",
      { ageYears: 40, sex: "MALE", heightCm: 180 },
      { now: NOW },
    );
    expect(r.status).toBe("ok");
    if (r.status === "ok") {
      // 80 / 1.8^2 = 24.69 → rounded to 24.7
      expect(r.value.bmi).toBe(24.7);
      expect(r.value.category).toBe("normal");
      expect(r.value.band).toBe("green");
      expect(r.value.weightKg).toBe(80);
      expect(r.value.heightCm).toBe(180);
      expect(r.confidence.score).toBeGreaterThan(0);
    }
  });

  it("follows the weight card: its headline and its daily means", async () => {
    // Two sources wrote the same day: the card's headline is the ladder's
    // pick (80), not the newest single row, and the series is the card's
    // daily means rather than single readings.
    weightCard(80, [82, 81, 80]);
    const r = await computeBmi(
      "u1",
      { ageYears: 40, sex: "MALE", heightCm: 180 },
      { now: NOW },
    );
    expect(r.status).toBe("ok");
    if (r.status === "ok") {
      expect(r.value.bmi).toBe(24.7);
      // 82, 81, 80 kg / 1.8², oldest → newest.
      expect(r.value.series).toEqual([25.3, 25, 24.7]);
    }
    expect(readLatestCanonical).toHaveBeenCalledWith(
      "u1",
      null,
      expect.any(Date),
      ["WEIGHT"],
    );
  });

  it("keeps a child's BMI but names no adult category", async () => {
    // 21 kg at 118 cm is BMI 15.1: an ordinary eight-year-old, and
    // "underweight" on the adult WHO ladder.
    weightCard(21, [21]);
    const r = await computeBmi(
      "u1",
      { ageYears: 8, sex: "FEMALE", heightCm: 118 },
      { now: NOW },
    );
    expect(r.status).toBe("ok");
    if (r.status === "ok") {
      expect(r.value.bmi).toBe(15.1);
      expect(r.value.category).toBeNull();
      expect(r.value.band).toBeNull();
    }
  });

  it("names no category on a managed record without a date of birth", async () => {
    weightCard(21, [21]);
    const r = await computeBmi(
      "u1",
      { ageYears: null, sex: null, heightCm: 118, managedProfile: true },
      { now: NOW },
    );
    expect(r.status === "ok" && r.value.category).toBeNull();
  });
});
