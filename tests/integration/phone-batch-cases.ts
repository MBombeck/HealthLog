/**
 * One case per route a phone sends batches to, for
 * `phone-batch-transient-failure.test.ts`. `phone-batch-cases-guard.test.ts`
 * holds this list to the routes that exist, so a new one cannot ship without
 * showing what it answers when the database is busy.
 */
import { POST as postHealthConnect } from "@/app/api/health-connect/batch/route";
import { POST as mintPairing } from "@/app/api/health-connect/pairing/route";
import { POST as pair } from "@/app/api/health-connect/pair/route";
import { POST as postCycle } from "@/app/api/cycle/day-logs/bulk/route";
import { POST as postEcg } from "@/app/api/insights/ecg/route";
import { POST as postLabs } from "@/app/api/labs/fhir-batch/route";
import { POST as postMeasurements } from "@/app/api/measurements/batch/route";
import { POST as postIntakes } from "@/app/api/medications/intake/bulk/route";
import { POST as postMood } from "@/app/api/mood-entries/bulk/route";
import { POST as postNutrients } from "@/app/api/nutrients/batch/route";
import { POST as postMeals } from "@/app/api/nutrition/meals/batch/route";
import { POST as postSymptoms } from "@/app/api/symptoms/events/batch/route";
import { POST as postWorkouts } from "@/app/api/workouts/batch/route";
import type { User } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

import { anonymous, callRoute, type RouteAuth } from "../kit/call-route";
import { makeMedication, makeSession } from "../kit/factories";

type Handler = Parameters<typeof callRoute>[0];

export interface EntryAnswer {
  index: number;
  status: string;
  reason?: string;
}

export interface PhoneBatchCase {
  name: string;
  route: string;
  handler: Handler;
  /** The table the entries land in; the test holds and watches it. */
  table: string;
  /** Entries a request holds. */
  entries: number;
  auth?: (user: User) => Promise<RouteAuth>;
  body: (user: User) => Promise<unknown> | unknown;
  /** True, in SQL on `NEW`, for the row of entry 1 alone. */
  isEntryOne: string;
  answers: (data: never) => EntryAnswer[];
  stored: (userId: string) => Promise<number>;
  /**
   * How the route says "send this again". `5xx`: the whole request fails.
   * Otherwise the entry's status (and reason) every shipped app sends again.
   */
  transient: "5xx" | { status: string; reason?: string };
  /** What a row the database refuses answers; absent for a single-item route. */
  refused?: { status: string; reason: string };
}

const uuid = (n: number) =>
  `0000000${n}-aaaa-4bbb-8ccc-00000000000${n}`.toUpperCase();
/** Entry `n`'s instant: an hour apart, days ago. */
const at = (n: number, plusMinutes = 0) =>
  new Date(Date.UTC(2026, 10, 2, 6 + n, plusMinutes)).toISOString();
const day = (n: number) => `2026-11-0${n + 1}`;
const range = (length: number) => Array.from({ length }, (_, n) => n);

async function pairedPhone(user: User): Promise<RouteAuth> {
  const minted = await callRoute<{ code: string }>(mintPairing, {
    method: "POST",
    route: "/api/health-connect/pairing",
    auth: await makeSession(user),
  });
  const paired = await callRoute<Record<"token", string>>(pair, {
    method: "POST",
    route: "/api/health-connect/pair",
    auth: anonymous,
    body: {
      code: minted.data.code,
      installId: "install-0123456789abcdef",
      deviceModel: "Pixel 8",
      appVersion: "0.1.0",
    },
  });
  const row = await prisma.apiToken.findFirstOrThrow({
    where: { userId: user.id, permissions: { has: "health-connect:write" } },
  });
  return {
    kind: "bearer",
    userId: user.id,
    tokenId: row.id,
    permissions: row.permissions,
    ...paired.data,
  };
}

const entriesOf = (data: { entries: EntryAnswer[] }) => data.entries;
const healthConnect = (part: {
  name: string;
  table: string;
  isEntryOne: string;
  kind: "record" | "aggregate";
  item: (n: number) => Record<string, unknown>;
  stored: PhoneBatchCase["stored"];
}): PhoneBatchCase => ({
  name: `health-connect/batch, ${part.name}`,
  route: "/api/health-connect/batch",
  handler: postHealthConnect,
  table: part.table,
  entries: 4,
  auth: pairedPhone,
  body: () => ({
    phase: "live",
    records: part.kind === "record" ? range(4).map(part.item) : [],
    aggregates: part.kind === "aggregate" ? range(4).map(part.item) : [],
    deletes: [],
  }),
  isEntryOne: part.isEntryOne,
  answers: (data: { results: EntryAnswer[] }) => data.results,
  stored: part.stored,
  transient: "5xx",
  refused: { status: "skipped", reason: "unwritable" },
});

export const PHONE_BATCH_CASES: PhoneBatchCase[] = [
  {
    name: "medications/intake/bulk",
    route: "/api/medications/intake/bulk",
    handler: postIntakes,
    table: "medication_intake_events",
    entries: 4,
    body: async (user) => {
      const medication = await makeMedication(user, {}, []);
      return {
        entries: range(4).map((n) => ({
          medicationId: medication.id,
          takenAt: at(n),
          idempotencyKey: `dose-key-${uuid(n)}`,
        })),
      };
    },
    isEntryOne: `NEW.idempotency_key = 'dose-key-${uuid(1)}'`,
    answers: entriesOf,
    stored: (userId) =>
      prisma.medicationIntakeEvent.count({ where: { userId } }),
    transient: "5xx",
    refused: { status: "skipped", reason: "unwritable" },
  },
  {
    name: "mood-entries/bulk",
    route: "/api/mood-entries/bulk",
    handler: postMood,
    table: "mood_entries",
    entries: 4,
    body: () => ({
      entries: range(4).map((n) => ({
        mood: "GUT",
        moodLoggedAt: at(n),
        externalId: uuid(n),
      })),
    }),
    isEntryOne: `NEW.external_id = '${uuid(1)}'`,
    answers: entriesOf,
    stored: (userId) => prisma.moodEntry.count({ where: { userId } }),
    transient: "5xx",
    refused: { status: "skipped", reason: "unwritable" },
  },
  {
    name: "cycle/day-logs/bulk",
    route: "/api/cycle/day-logs/bulk",
    handler: postCycle,
    table: "cycle_day_logs",
    entries: 4,
    body: () => ({
      entries: range(4).map((n) => ({
        date: day(n),
        cervicalMucus: "CREAMY",
        source: "APPLE_HEALTH",
        externalId: uuid(n),
        loggedAt: at(n),
      })),
    }),
    isEntryOne: `NEW.external_id = '${uuid(1)}'`,
    answers: entriesOf,
    stored: (userId) => prisma.cycleDayLog.count({ where: { userId } }),
    transient: { status: "skipped", reason: "upsert_failed" },
    refused: { status: "skipped", reason: "constraint" },
  },
  {
    name: "measurements/batch",
    route: "/api/measurements/batch",
    handler: postMeasurements,
    table: "measurements",
    entries: 4,
    body: () => ({
      entries: range(4).map((n) => ({
        hkIdentifier: "HKQuantityTypeIdentifierBodyMass",
        value: 70 + n,
        unit: "kg",
        startDate: at(n),
        endDate: at(n),
        externalId: uuid(n),
      })),
    }),
    isEntryOne: `NEW.external_id = '${uuid(1)}'`,
    answers: entriesOf,
    stored: (userId) => prisma.measurement.count({ where: { userId } }),
    transient: { status: "failed" },
    refused: { status: "skipped", reason: "unwritable" },
  },
  {
    name: "measurements/batch, questionnaires",
    route: "/api/measurements/batch",
    handler: postMeasurements,
    table: "mental_health_assessments",
    entries: 4,
    body: () => ({
      entries: range(4).map((n) => ({
        hkIdentifier: "HKScoredAssessmentTypeIdentifierPHQ9",
        value: 5 + n,
        unit: "count",
        startDate: at(n),
        endDate: at(n),
        externalId: uuid(n),
      })),
    }),
    isEntryOne: `NEW.external_id = '${uuid(1)}'`,
    answers: entriesOf,
    stored: (userId) =>
      prisma.mentalHealthAssessment.count({ where: { userId } }),
    transient: { status: "failed" },
    refused: { status: "skipped", reason: "unwritable" },
  },
  {
    name: "nutrients/batch",
    route: "/api/nutrients/batch",
    handler: postNutrients,
    table: "nutrient_intake_days",
    entries: 4,
    body: () => ({
      entries: range(4).map((n) => ({
        day: day(n),
        nutrient: "magnesium",
        amount: 100 + n,
        unit: "mg",
      })),
    }),
    isEntryOne: `NEW.day = '${day(1)}'`,
    answers: entriesOf,
    stored: (userId) => prisma.nutrientIntakeDay.count({ where: { userId } }),
    transient: "5xx",
    refused: { status: "skipped", reason: "unwritable" },
  },
  {
    name: "nutrition/meals/batch",
    route: "/api/nutrition/meals/batch",
    handler: postMeals,
    table: "meal_entries",
    entries: 4,
    body: () => ({
      meals: range(4).map((n) => ({
        externalId: uuid(n),
        occurredAt: at(n),
        name: "Soup",
        mealType: "lunch",
        nutrients: {},
      })),
    }),
    isEntryOne: `NEW.external_id = '${uuid(1)}'`,
    answers: (data: { meals: EntryAnswer[] }) => data.meals,
    stored: (userId) => prisma.mealEntry.count({ where: { userId } }),
    transient: { status: "skipped", reason: "upsert_failed" },
  },
  {
    name: "symptoms/events/batch",
    route: "/api/symptoms/events/batch",
    handler: postSymptoms,
    table: "symptom_events",
    entries: 4,
    body: () => ({
      entries: range(4).map((n) => ({
        code: "HEADACHE",
        occurredAt: at(n),
        intensity: 2,
        externalId: uuid(n),
        source: "APPLE_HEALTH",
      })),
    }),
    isEntryOne: `NEW.external_id = '${uuid(1)}'`,
    answers: entriesOf,
    stored: (userId) => prisma.symptomEvent.count({ where: { userId } }),
    transient: { status: "failed" },
    refused: { status: "skipped", reason: "unwritable" },
  },
  {
    name: "labs/fhir-batch",
    route: "/api/labs/fhir-batch",
    handler: postLabs,
    table: "lab_results",
    entries: 4,
    body: () => ({
      records: range(4).map((n) => ({
        resource: {
          resourceType: "Observation",
          id: `obs-${n}`,
          status: "final",
          category: [{ coding: [{ code: "laboratory" }] }],
          code: { text: `Analyte ${n}` },
          effectiveDateTime: at(n),
          valueQuantity: { value: 5 + n, unit: "mmol/L" },
        },
        fhirVersion: "4.0.1",
        identifier: `obs-${n}`,
        sourceURL: "https://fhir.example-clinic.test/api/FHIR/R4",
        sourceName: "Example Clinic",
      })),
    }),
    isEntryOne: `NEW.analyte = 'Analyte 1'`,
    answers: (data: { results: EntryAnswer[] }) => data.results,
    stored: (userId) => prisma.labResult.count({ where: { userId } }),
    transient: { status: "failed", reason: "write_failed" },
    refused: { status: "failed", reason: "unwritable" },
  },
  {
    name: "workouts/batch",
    route: "/api/workouts/batch",
    handler: postWorkouts,
    table: "workouts",
    entries: 4,
    body: () => ({
      workouts: range(4).map((n) => ({
        sportType: "running",
        startedAt: at(2 * n),
        endedAt: at(2 * n, 30),
        source: "APPLE_HEALTH",
        externalId: uuid(n),
      })),
    }),
    isEntryOne: `NEW.external_id = '${uuid(1)}'`,
    answers: entriesOf,
    stored: (userId) => prisma.workout.count({ where: { userId } }),
    transient: "5xx",
    refused: { status: "skipped", reason: "unwritable" },
  },
  {
    name: "insights/ecg",
    route: "/api/insights/ecg",
    handler: postEcg,
    table: "ecg_recordings",
    entries: 1,
    body: () => ({
      externalRecordingId: uuid(1),
      recordedAt: at(1),
      samplingFrequency: 512,
      samples: [1, 2, 3, 4],
      source: "APPLE_HEALTH",
    }),
    isEntryOne: "true",
    answers: () => [],
    stored: (userId) => prisma.ecgRecording.count({ where: { userId } }),
    transient: "5xx",
  },
  healthConnect({
    name: "day totals",
    kind: "aggregate",
    table: "measurements",
    item: (n) => ({
      metric: "STEPS_COUNT_TOTAL",
      day: day(n),
      value: 4000 + n,
    }),
    isEntryOne: "NEW.value = 4001",
    stored: (userId) => prisma.measurement.count({ where: { userId } }),
  }),
  healthConnect({
    name: "period days",
    kind: "record",
    table: "cycle_day_logs",
    item: (n) => ({
      id: uuid(n).toLowerCase(),
      type: "MenstruationFlowRecord",
      time: `${day(n)}T12:00:00.000Z`,
      zoneOffsetSeconds: 0,
      flow: 2,
    }),
    isEntryOne: `NEW.date = '${day(1)}'`,
    stored: (userId) => prisma.cycleDayLog.count({ where: { userId } }),
  }),
  healthConnect({
    name: "cycle details",
    kind: "record",
    table: "cycle_day_logs",
    item: (n) => ({
      id: uuid(n).toLowerCase(),
      type: "OvulationTestRecord",
      time: `${day(n)}T12:00:00.000Z`,
      zoneOffsetSeconds: 0,
      result: 1,
    }),
    isEntryOne: `NEW.date = '${day(1)}'`,
    stored: (userId) => prisma.cycleDayLog.count({ where: { userId } }),
  }),
];
