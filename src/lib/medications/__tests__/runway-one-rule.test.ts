/**
 * One supply runway for every reader. The wire `runwayDays` (card, iOS),
 * the low-stock reminder and the GLP-1 read must agree for the same pool,
 * or a "running low" push arrives without its card line. The table walks
 * the cadences and the fractional remainder that once split them (a
 * weekly 0.5 dose with 1.4 units left: the wire said 19 days, the job 14).
 */
import { describe, expect, it, vi } from "vitest";
import { readSource, readSourceFolder } from "@/__tests__/helpers/source-files";

vi.mock("@/lib/modules/gate", () => ({ isModuleEnabled: vi.fn() }));

import { evaluateMedicationRunway } from "@/lib/jobs/medication-low-stock";
import {
  estimateUnitsRunwayDays,
  penSupply,
  type RunwaySchedule,
} from "@/lib/medications/supply-runway";

const base: RunwaySchedule = {
  windowStart: "08:00",
  daysOfWeek: null,
  timesOfDay: ["08:00"],
  rrule: null,
  rollingIntervalDays: null,
};

const cases: Array<{
  name: string;
  units: number;
  unitsPerDose: number;
  schedules: RunwaySchedule[];
  expected: number | null;
}> = [
  {
    name: "daily",
    units: 10,
    unitsPerDose: 1,
    schedules: [base],
    expected: 10,
  },
  {
    name: "weekly with a fractional remainder",
    units: 1.4,
    unitsPerDose: 0.5,
    schedules: [{ ...base, daysOfWeek: "1" }],
    expected: 14,
  },
  {
    name: "rolling every 10 days",
    units: 3.9,
    unitsPerDose: 1,
    schedules: [{ ...base, rollingIntervalDays: 10 }],
    expected: 30,
  },
  {
    name: "per-slot units",
    units: 5,
    unitsPerDose: 1,
    schedules: [
      { ...base, unitsPerDose: 1 },
      { ...base, windowStart: "20:00", timesOfDay: ["20:00"], unitsPerDose: 2 },
    ],
    expected: 1,
  },
  {
    name: "exhausted",
    units: 0,
    unitsPerDose: 1,
    schedules: [base],
    expected: 0,
  },
  {
    name: "less than one dose left",
    units: 0.4,
    unitsPerDose: 0.5,
    schedules: [{ ...base, daysOfWeek: "1" }],
    expected: 0,
  },
  {
    name: "no consuming schedule",
    units: 5,
    unitsPerDose: 1,
    schedules: [],
    expected: null,
  },
];

describe("supply runway: wire and low-stock reminder agree", () => {
  for (const c of cases) {
    it(c.name, () => {
      const wire = estimateUnitsRunwayDays(
        c.units,
        c.schedules,
        c.unitsPerDose,
      );
      const job = evaluateMedicationRunway(
        [{ state: "ACTIVE", unitsTotal: 30, unitsRemaining: c.units }],
        c.unitsPerDose,
        c.schedules,
        false,
      ).runwayDays;
      expect(wire).toBe(c.expected);
      expect(job).toBe(wire);
    });
  }
});

describe("supply runway: one formula", () => {
  it("divides by a consumption rate only inside supply-runway.ts", () => {
    const files = readSourceFolder("src", {
      floor: 4000,
      include: (rel) =>
        /\.tsx?$/.test(rel) &&
        !/\.test\.tsx?$/.test(rel) &&
        !rel.includes("__tests__/") &&
        !rel.startsWith("generated/") &&
        rel !== "lib/medications/supply-runway.ts",
    });
    // A units or doses pool divided by a per-day or per-week rate is a
    // second runway formula; it belongs in `runwayDaysFromDoses`.
    const pattern =
      /(?<![/*])\/\s*\(?\s*(?:(?:perDay|perDayUnits|dosesPerDay|dosesPerWeek|unitsPerDay)\b|estimateDailyDoseCount\(|estimateDailyUnitsCount\()/;
    const offenders = files
      .filter(([, text]) => pattern.test(text))
      .map(([rel]) => rel);
    expect(offenders).toEqual([]);
  });
});

describe("pen supply: the GLP-1 read and the Coach count one way", () => {
  const pen = (units: number, unitsPerDose: number) => ({
    inventoryItems: [
      { state: "ACTIVE", unitsTotal: 100, unitsRemaining: units },
    ],
    inventoryEvents: [],
    dosesPerUnit: null,
    unitsPerDose,
  });

  for (const c of cases) {
    it(`${c.name}: the pen runway is the wire runway`, () => {
      expect(
        penSupply(pen(c.units, c.unitsPerDose), c.schedules)?.runwayDays,
      ).toBe(c.expected);
    });
  }

  it("counts whole doses over the per-slot units", () => {
    // 1 unit at 08:00 and 2 at 20:00: 1.5 units a dose, so 5 units are 3
    // doses, not the 5 the medication-level unit gave.
    const schedules = cases.find((c) => c.name === "per-slot units")!.schedules;
    expect(penSupply(pen(5, 1), schedules)?.dosesRemaining).toBe(3);
  });

  it("counts nothing while the contents of an open pack are unknown", () => {
    const open = { state: "IN_USE", unitsTotal: 0, unitsRemaining: 0 };
    const known = pen(5, 1);
    expect(
      penSupply(
        { ...known, inventoryItems: [...known.inventoryItems, open] },
        cases[0]!.schedules,
      ),
    ).toBeNull();
  });

  it("is the only pen count", () => {
    for (const rel of [
      "src/app/api/medications/[id]/glp1/route.ts",
      "src/lib/ai/coach/glp1-snapshot.ts",
    ]) {
      const text = readSource(rel, "penSupply(");
      expect(text).not.toMatch(/inventoryItems\.filter\(|unitsRemaining\)/);
    }
  });
});
