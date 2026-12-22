/**
 * One supply runway for every reader. The wire `runwayDays` (card, iOS),
 * the low-stock reminder and the GLP-1 read must agree for the same pool,
 * or a "running low" push arrives without its card line. The table walks
 * the cadences and the fractional remainder that once split them (a
 * weekly 0.5 dose with 1.4 units left: the wire said 19 days, the job 14).
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/modules/gate", () => ({ isModuleEnabled: vi.fn() }));

import { evaluateMedicationRunway } from "@/lib/jobs/medication-low-stock";
import {
  estimateUnitsRunwayDays,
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
      ).runwayDays;
      expect(wire).toBe(c.expected);
      expect(job).toBe(wire);
    });
  }
});

/** Every non-test source file under a root. */
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__" || name === "generated") continue;
      out.push(...sourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

describe("supply runway: one formula", () => {
  it("divides by a consumption rate only inside supply-runway.ts", () => {
    const root = join(process.cwd(), "src");
    // A units or doses pool divided by a per-day or per-week rate is a
    // second runway formula; it belongs in `runwayDaysFromDoses`.
    const pattern =
      /(?<![/*])\/\s*\(?\s*(?:(?:perDay|perDayUnits|dosesPerDay|dosesPerWeek|unitsPerDay)\b|estimateDailyDoseCount\(|estimateDailyUnitsCount\()/;
    const offenders = sourceFiles(root)
      .filter((file) => !file.endsWith("supply-runway.ts"))
      .filter((file) => pattern.test(readFileSync(file, "utf8")))
      .map((file) => relative(root, file));
    expect(offenders).toEqual([]);
  });
});
