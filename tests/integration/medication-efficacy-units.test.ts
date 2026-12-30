/**
 * The medication Effect view against a real Postgres, for an account that
 * reads glucose in mmol/L and weight in pounds (#1406). A GLP-1 resolves to
 * both targets; each must come back in the account's unit — series, before /
 * after means, the reference band and the unit symbol — while an mg/dL,
 * metric account keeps the stored figures. And for accounts whose readings
 * stand on another UTC day than their own.
 */
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import type { Prisma } from "@/generated/prisma/client";
import { buildMedicationEfficacy } from "@/lib/medications/efficacy/build-efficacy";
import { resolveMedicineRegistry } from "@/lib/medications/medicine-registry";
import { readMedication } from "@/lib/medications/read-medication";
import { recomputeUserRollups } from "@/lib/rollups/measurement-rollups";
import { shiftDateKey } from "@/lib/tz/format";
import { localHmAsUtc, startOfLocalDayKey } from "@/lib/tz/local-day";

import { getPrismaClient, truncateAllTables } from "./setup";

const DAY = 86_400_000;
const PIVOT = Date.parse("2026-03-01T00:00:00.000Z");
const NOW = new Date(PIVOT + 29 * DAY + 12 * 3_600_000);

let mmolUser = "";
let mgdlUser = "";
let mmolMed = "";
let mgdlMed = "";

async function seed(userId: string): Promise<string> {
  const prisma = getPrismaClient();
  const rows: Prisma.MeasurementCreateManyInput[] = [];
  for (let t = -30; t < 30; t++) {
    const measuredAt = new Date(PIVOT + t * DAY + 8 * 3_600_000);
    rows.push(
      {
        userId,
        type: "BLOOD_GLUCOSE",
        value: t < 0 ? 180 : 144,
        unit: "mg/dL",
        source: "MANUAL",
        glucoseContext: "FASTING",
        measuredAt,
      },
      {
        userId,
        type: "WEIGHT",
        value: t < 0 ? 100 : 90,
        unit: "kg",
        source: "MANUAL",
        measuredAt,
      },
    );
  }
  await prisma.measurement.createMany({ data: rows });
  const med = await prisma.medication.create({
    data: {
      userId,
      name: "Semaglutide",
      dose: "1 mg",
      treatmentClass: "GENERIC",
      atcCode: "A10BJ06",
      trackIntake: false,
      startsOn: new Date(PIVOT),
    },
  });
  return med.id;
}

beforeAll(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  const mmol = await prisma.user.create({
    data: {
      username: "efficacy-mmol",
      email: "efficacy-mmol@example.test",
      timezone: "UTC",
      glucoseUnit: "mmol/L",
      unitPreference: "imperial",
    },
  });
  mmolUser = mmol.id;
  const mgdl = await prisma.user.create({
    data: {
      username: "efficacy-mgdl",
      email: "efficacy-mgdl@example.test",
      timezone: "UTC",
    },
  });
  mgdlUser = mgdl.id;
  mmolMed = await seed(mmolUser);
  mgdlMed = await seed(mgdlUser);
});

describe("medication efficacy in the account's unit", () => {
  it("reads glucose in mmol/L and weight in pounds", async () => {
    const dto = await buildMedicationEfficacy(mmolUser, mmolMed, "UTC", NOW);
    expect(dto?.eligible).toBe(true);
    const glucose = dto!.targets.find((t) => t.key === "BLOOD_GLUCOSE")!;
    expect(glucose.unit).toBe("mmol/L");
    expect(glucose.referenceBand).toEqual({ low: 3.9, high: 7.8 });
    expect(glucose.series[0].value).toBe(10);
    expect(glucose.series.at(-1)!.value).toBe(8);
    expect(glucose.beforeAfter.before?.mean).toBe(10);
    expect(glucose.beforeAfter.after?.mean).toBe(8);
    expect(glucose.beforeAfter.delta?.mean).toBe(-2);
    expect(glucose.beforeAfter.delta?.pct).toBe(-20);
    if (glucose.segmented?.present) {
      expect(glucose.segmented.levelChange!.estimate).toBeCloseTo(-2, 1);
    }

    const weight = dto!.targets.find((t) => t.key === "WEIGHT")!;
    expect(weight.unit).toBe("lb");
    expect(weight.series[0].value).toBe(220.5);
    expect(weight.beforeAfter.after?.mean).toBe(198.4);
  });

  it("keeps the stored figures for an mg/dL, metric account", async () => {
    const dto = await buildMedicationEfficacy(mgdlUser, mgdlMed, "UTC", NOW);
    const glucose = dto!.targets.find((t) => t.key === "BLOOD_GLUCOSE")!;
    expect(glucose.unit).toBe("mg/dL");
    expect(glucose.referenceBand).toEqual({ low: 70, high: 140 });
    expect(glucose.series[0].value).toBe(180);
    expect(glucose.beforeAfter.delta?.mean).toBe(-36);
    const weight = dto!.targets.find((t) => t.key === "WEIGHT")!;
    expect(weight.unit).toBe("kg");
    expect(weight.series[0].value).toBe(100);
  });

  it("dates a level shift so that every zone prints the same day", async () => {
    // Half a year on each side: the note reads a year by its months.
    const later = new Date(PIVOT + 170 * DAY);
    vi.useFakeTimers({ now: later, toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const steps = Array.from({ length: 50 }, (_, i) => (i - 25) * 7);
    await getPrismaClient().measurement.createMany({
      data: steps
        .filter((t) => t < -30 || (t >= 30 && t < 170))
        .map((t) => ({
          userId: mgdlUser,
          type: "WEIGHT" as const,
          value: t < 0 ? 100 : 90,
          unit: "kg",
          source: "MANUAL" as const,
          measuredAt: new Date(PIVOT + t * DAY + 8 * 3_600_000),
        })),
    });
    await recomputeUserRollups(mgdlUser, { types: ["WEIGHT"] });
    const dto = await buildMedicationEfficacy(mgdlUser, mgdlMed, "UTC", later);
    const weight = dto!.targets.find((t) => t.key === "WEIGHT")!;
    // Noon UTC: UTC midnight is the evening before everywhere west of it.
    expect(weight.levelShift?.at).toBe("2026-03-01T12:00:00.000Z");
  });
});

describe("medication efficacy on the account's own days", () => {
  // Readings near the local midnight stand on another UTC day. The start is a
  // day in the person's calendar, so the day before it is "before".
  it.each([
    ["America/New_York", 20, 0],
    ["Pacific/Auckland", 6, 30],
  ])(
    "names each reading's local day in %s at %i:%i",
    async (timezone, hour, minute) => {
      const prisma = getPrismaClient();
      const user = await prisma.user.create({
        data: {
          username: `efficacy-days-${hour}`,
          email: `efficacy-days-${hour}@example.test`,
          timezone,
        },
      });
      const days = Array.from({ length: 60 }, (_, i) =>
        shiftDateKey("2026-03-01", i - 30),
      );
      await prisma.measurement.createMany({
        data: days.map((day) => ({
          userId: user.id,
          type: "WEIGHT" as const,
          value: day < "2026-03-01" ? 100 : 90,
          unit: "kg",
          source: "MANUAL" as const,
          measuredAt: localHmAsUtc(
            startOfLocalDayKey(day, timezone),
            timezone,
            hour,
            minute,
          ),
        })),
      });
      await recomputeUserRollups(user.id, { to: NOW });
      const med = await prisma.medication.create({
        data: {
          userId: user.id,
          name: "Semaglutide",
          dose: "1 mg",
          treatmentClass: "GENERIC",
          atcCode: "A10BJ06",
          trackIntake: false,
          startsOn: new Date(PIVOT),
        },
      });
      const dto = await buildMedicationEfficacy(
        user.id,
        med.id,
        timezone,
        new Date(NOW.getTime() + DAY),
      );
      const weight = dto!.targets.find((t) => t.key === "WEIGHT")!;
      expect(weight.series.map((p) => p.t)).toEqual(days);
      expect(weight.beforeAfter.before).toMatchObject({ mean: 100, count: 30 });
      expect(weight.beforeAfter.after).toMatchObject({ mean: 90, count: 30 });
    },
  );
});

describe("a lab marker as the effect target (#2348)", () => {
  async function anticoagulated(username: string, med: object) {
    const prisma = getPrismaClient();
    const user = await prisma.user.create({
      data: {
        username,
        email: `${username}@example.test`,
        timezone: "UTC",
      },
    });
    const inr = await prisma.biomarker.create({
      data: {
        userId: user.id,
        name: "INR",
        unit: "1",
        lowerBound: 2,
        upperBound: 3,
      },
    });
    await prisma.labResult.createMany({
      data: [1.8, 2.4, 3.2].map((value, i) => ({
        userId: user.id,
        biomarkerId: inr.id,
        analyte: "INR",
        value,
        unit: "1",
        takenAt: new Date(PIVOT + i * 7 * DAY),
      })),
    });
    const medication = await prisma.medication.create({
      data: {
        userId: user.id,
        name: "Medication",
        dose: "5 mg",
        treatmentClass: "GENERIC",
        startsOn: new Date(PIVOT),
        ...med,
      },
    });
    const read = async () =>
      (await readMedication({
        user: { id: user.id, timezone: "UTC", locale: "en" },
        grantId: null,
        id: medication.id,
        leafletRegistry: resolveMedicineRegistry(user),
      }))!.hasEffectTarget;
    const efficacy = () =>
      buildMedicationEfficacy(user.id, medication.id, "UTC", NOW);
    return { inr, medication, read, efficacy };
  }

  it("shows a hand-picked marker on a medication without a built-in target", async () => {
    const { inr, medication, read, efficacy } = await anticoagulated(
      "efficacy-picked",
      {},
    );
    expect(await read()).toBe(false);
    expect((await efficacy())!.eligible).toBe(false);

    await getPrismaClient().medicationEfficacyTarget.create({
      data: { medicationId: medication.id, biomarkerId: inr.id },
    });
    expect(await read()).toBe(true);
    const dto = await efficacy();
    expect(dto!.eligible).toBe(true);
    expect(dto!.resolution.tier).toBe("override");
  });

  it("reads warfarin against the INR, without a unit and in the set range", async () => {
    const { read, efficacy } = await anticoagulated("efficacy-warfarin", {
      atcCode: "B01AA03",
    });
    expect(await read()).toBe(true);
    const [target] = (await efficacy())!.targets;
    expect(target.label).toBe("INR");
    expect(target.unit).toBeNull();
    expect(target.referenceBand).toEqual({ low: 2, high: 3 });
    expect(target.series.map((p) => p.value)).toEqual([1.8, 2.4, 3.2]);
  });

  it("offers no effect view for a single dose", async () => {
    const { read } = await anticoagulated("efficacy-one-shot", {
      atcCode: "B01AA03",
      oneShot: true,
    });
    expect(await read()).toBe(false);
  });
});
