/**
 * The after-meal view (#1116): heart rate, glucose and logged
 * symptoms in a window after a meal, against the 30 minutes before it.
 *
 * Read-only and computed here, no model involved. It states what was
 * measured next to a meal and nothing about why: the surfaces word it "after
 * the meal", never "because of".
 *
 * Glucose comes back in the reader's unit; it is read only while the glucose
 * module is on, symptoms only while the illness module (which carries them)
 * is on and the caller may read the illness section of the record.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import {
  convertGlucose,
  glucoseFractionDigits,
  resolveGlucoseUnit,
} from "@/lib/glucose";
import { isModuleEnabled } from "@/lib/modules/gate";
import {
  MEAL_BEFORE_MINUTES,
  type MealEntryDTO,
} from "@/lib/nutrition/meals/shared";
import { decryptSymptomText } from "@/lib/symptoms/server";

type AfterDb = Pick<PrismaClient, "measurement" | "symptomEvent">;

interface WindowStat {
  mean: number | null;
  max: number | null;
  count: number;
}

export interface MealSeries {
  unit: string;
  before: WindowStat;
  after: WindowStat;
  points: Array<{ t: string; v: number }>;
}

export interface MealAfterView {
  mealId: string;
  meal: MealEntryDTO;
  hours: number;
  window: {
    before: { from: string; to: string };
    after: { from: string; to: string };
  };
  heartRate: MealSeries | null;
  glucose: MealSeries | null;
  symptoms: Array<{
    id: string;
    name: string;
    at: string;
    severity: number | null;
  }>;
}

/** At most this many chart points per series; denser data is thinned evenly. */
const MAX_POINTS = 240;

function stat(values: readonly number[], digits: number): WindowStat {
  if (values.length === 0) return { mean: null, max: null, count: 0 };
  const round = (v: number) => Number(v.toFixed(digits));
  const sum = values.reduce((a, b) => a + b, 0);
  return {
    mean: round(sum / values.length),
    max: round(Math.max(...values)),
    count: values.length,
  };
}

function series(
  rows: ReadonlyArray<{ measuredAt: Date; value: number }>,
  mealAt: Date,
  unit: string,
  digits: number,
): MealSeries | null {
  if (rows.length === 0) return null;
  const before = rows.filter((r) => r.measuredAt < mealAt).map((r) => r.value);
  const after = rows.filter((r) => r.measuredAt >= mealAt).map((r) => r.value);
  if (after.length === 0) return null;
  const step = Math.max(1, Math.ceil(rows.length / MAX_POINTS));
  const points = rows
    .filter((_, i) => i % step === 0 || i === rows.length - 1)
    .map((r) => ({
      t: r.measuredAt.toISOString(),
      v: Number(r.value.toFixed(digits)),
    }));
  return {
    unit,
    before: stat(before, digits),
    after: stat(after, digits),
    points,
  };
}

export async function readMealAfterView(
  db: AfterDb,
  input: {
    userId: string;
    meal: MealEntryDTO;
    hours: number;
    glucoseUnitPreference: string | null;
    /** Whether the caller's grant opens the illness section. */
    symptomsVisible: boolean;
  },
): Promise<MealAfterView> {
  const { userId, hours } = input;
  const occurredAt = new Date(input.meal.occurredAt);
  const beforeFrom = new Date(
    occurredAt.getTime() - MEAL_BEFORE_MINUTES * 60_000,
  );
  const afterTo = new Date(occurredAt.getTime() + hours * 3_600_000);
  const [glucoseOn, symptomsOn] = await Promise.all([
    isModuleEnabled(userId, "glucose"),
    isModuleEnabled(userId, "illness"),
  ]);

  const read = (type: "PULSE" | "BLOOD_GLUCOSE") =>
    db.measurement.findMany({
      where: {
        userId,
        type,
        deletedAt: null,
        measuredAt: { gte: beforeFrom, lt: afterTo },
      },
      orderBy: { measuredAt: "asc" },
      select: { measuredAt: true, value: true },
      // dense-take: a window of at most 6.5 hours; 5000 readings is one every five seconds, beyond any watch's own rate.
      take: 5000,
    });

  const [pulse, glucose, symptoms] = await Promise.all([
    read("PULSE"),
    glucoseOn ? read("BLOOD_GLUCOSE") : Promise.resolve([]),
    symptomsOn && input.symptomsVisible
      ? db.symptomEvent.findMany({
          where: {
            userId,
            deletedAt: null,
            occurredAt: { gte: occurredAt, lt: afterTo },
          },
          orderBy: { occurredAt: "asc" },
          select: {
            id: true,
            occurredAt: true,
            intensity: true,
            definition: { select: { labelEncrypted: true } },
          },
          take: 50,
        })
      : Promise.resolve([]),
  ]);

  const glucoseUnit = resolveGlucoseUnit(input.glucoseUnitPreference);
  return {
    mealId: input.meal.id,
    meal: input.meal,
    hours,
    window: {
      before: { from: beforeFrom.toISOString(), to: occurredAt.toISOString() },
      after: { from: occurredAt.toISOString(), to: afterTo.toISOString() },
    },
    heartRate: series(pulse, occurredAt, "bpm", 0),
    glucose: series(
      glucose.map((g) => ({
        measuredAt: g.measuredAt,
        value: convertGlucose(g.value, glucoseUnit),
      })),
      occurredAt,
      glucoseUnit,
      glucoseFractionDigits(glucoseUnit),
    ),
    symptoms: symptoms.map((s) => ({
      id: s.id,
      name: decryptSymptomText(s.definition.labelEncrypted, "label") ?? "",
      at: s.occurredAt.toISOString(),
      severity: Number.isInteger(s.intensity) ? s.intensity : null,
    })),
  };
}
