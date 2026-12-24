import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { writeFileSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

vi.mock("@/lib/arrivals/measurement-emit", () => ({
  emitInsertedMeasurementArrivals: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/daily/morning-refresh-trigger", () => ({
  maybeEnqueueMorningRefresh: vi.fn().mockResolvedValue(undefined),
}));

// The spot flush writes through one raw `INSERT … ON CONFLICT DO NOTHING
// RETURNING` statement. These fakes model the table in memory, so route that
// statement to the fake's own skip-duplicates insert; the SQL itself is pinned
// against a real Postgres in tests/integration/measurement-bulk-insert.test.ts.
vi.mock("@/lib/export/measurement-bulk-insert", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/export/measurement-bulk-insert")
  >()),
  insertNewMeasurementRows: vi.fn(
    (
      db: { measurement: { createManyAndReturn: (args: unknown) => unknown } },
      rows: unknown[],
    ) =>
      db.measurement.createManyAndReturn({
        data: rows,
        skipDuplicates: true,
        select: { id: true, type: true, measuredAt: true, externalId: true },
      }),
  ),
}));

vi.mock("@/lib/arrivals/emit-shared", () => ({
  emitDataArrival: vi.fn().mockResolvedValue(undefined),
}));

// The cycle-fold gate — mutable so the module-off drop accounting can be
// exercised without a DB. Default OFF, matching every pre-existing fixture
// (none carries reproductive records, so the value was never read before).
const cycleGate = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/lib/cycle/gate", () => ({
  isCycleAvailableForUser: vi.fn(async () => cycleGate.enabled),
}));

import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { workoutExternalId } from "../apple-health-export-workouts";
import {
  hashSampleKey,
  parseRecordValue,
  streamParseExportXml,
  SLEEP_STAGE_NAME_TO_CODEPOINT,
  APPLE_HEALTH_SLEEP_STAGE_MAP,
  type ImportJobProgress,
} from "../import-apple-health-export";
import { emitInsertedMeasurementArrivals } from "@/lib/arrivals/measurement-emit";
import { maybeEnqueueMorningRefresh } from "@/lib/daily/morning-refresh-trigger";
import { emitDataArrival } from "@/lib/arrivals/emit-shared";
import { insertNewMeasurementRows } from "@/lib/export/measurement-bulk-insert";
import { withoutExcludedReadings } from "@/lib/sync-exclusions/filter";
import {
  APPLE_HEALTH_TYPE_MAP,
  CUMULATIVE_HK_TYPES,
} from "../apple-health-mapping";
import { SCREEN_TIME_FIGURES } from "@/lib/screen-time/day-rule";

beforeEach(() => {
  vi.clearAllMocks();
});

/**
 * Build a minimal hand-authored `export.xml` covering the surface area
 * the parser must handle end-to-end: spot quantity (weight), cumulative
 * quantity (steps), sleep stage, audio-exposure event, workout,
 * deferred identifier, unknown identifier, clinical record.
 */
function tinyExportXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE HealthData [<!ELEMENT HealthData (Record|Workout|ClinicalRecord)*>]>
<HealthData locale="en_US">
  <ExportDate value="2026-05-15 14:32:01 +0200"/>
  <Me HKCharacteristicTypeIdentifierDateOfBirth="1985-06-12"/>

  <Record type="HKQuantityTypeIdentifierBodyMass"
          unit="kg"
          startDate="2026-05-14 08:13:00 +0200"
          endDate="2026-05-14 08:14:00 +0200"
          value="78.4"
          sourceName="Withings Scale"
          sourceVersion="2.4.1"/>

  <Record type="HKQuantityTypeIdentifierStepCount"
          unit="count"
          startDate="2026-05-14 08:00:00 +0200"
          endDate="2026-05-14 08:30:00 +0200"
          value="1500"
          sourceName="Test iPhone"
          sourceVersion="17.4.1"/>

  <Record type="HKQuantityTypeIdentifierStepCount"
          unit="count"
          startDate="2026-05-14 12:00:00 +0200"
          endDate="2026-05-14 12:30:00 +0200"
          value="3500"
          sourceName="Test iPhone"
          sourceVersion="17.4.1"/>

  <Record type="HKCategoryTypeIdentifierSleepAnalysis"
          unit=""
          startDate="2026-05-14 23:00:00 +0200"
          endDate="2026-05-15 06:30:00 +0200"
          value="HKCategoryValueSleepAnalysisAsleepDeep"
          sourceName="Apple Watch"
          sourceVersion="11.2"/>

  <Workout workoutActivityType="HKWorkoutActivityTypeRunning"
           duration="42.0"
           durationUnit="min"
           totalDistance="6.5"
           totalDistanceUnit="km"
           totalEnergyBurned="412"
           totalEnergyBurnedUnit="kcal"
           startDate="2026-05-14 18:00:00 +0200"
           endDate="2026-05-14 18:42:00 +0200"
           sourceName="Apple Watch"/>

  <Record type="HKQuantityTypeIdentifierDietaryWater"
          unit="L"
          startDate="2026-05-14 10:00:00 +0200"
          endDate="2026-05-14 10:00:00 +0200"
          value="0.5"
          sourceName="Health app"/>

  <Record type="HKQuantityTypeIdentifierFutureTypeXYZ"
          unit="??"
          startDate="2026-05-14 10:00:00 +0200"
          endDate="2026-05-14 10:00:00 +0200"
          value="1"/>

  <ClinicalRecord type="HKClinicalTypeIdentifierLabResultRecord"
                  identifier="lab-1"
                  fhirResource="{}"/>
</HealthData>`;
}

/**
 * In-memory Prisma stand-in. The parser calls only the `measurement`
 * and `workout` model methods documented on `StreamParseInput.prisma`;
 * we mimic just those.
 */
function makeFakePrisma(
  options: {
    measurementRaceExternalIds?: string[];
    workoutRaceExternalIds?: string[];
    /** Sync exclusions of the account, as `sync_exclusions` rows. */
    exclusions?: Array<{
      source: string;
      type: string;
      from_at: Date | null;
      to_at: Date | null;
    }>;
  } = {},
) {
  type Row = Record<string, unknown>;
  const measurements: Row[] = [];
  const workouts: Row[] = [];
  const measurementRaceExternalIds = new Set(
    options.measurementRaceExternalIds ?? [],
  );
  const workoutRaceExternalIds = new Set(options.workoutRaceExternalIds ?? []);
  const injectedMeasurementRaces = new Set<string>();
  const injectedWorkoutRaces = new Set<string>();
  let nextId = 1;

  // The real `measurements` table carries a SECOND full unique index — the
  // natural key `(userId, type, measuredAt, source, sleepStage)` (migration
  // 0055, NULLS NOT DISTINCT) — on top of the `(userId, type, source,
  // externalId)` one the upsert keys on. Model BOTH so a create that would
  // collide on the natural key raises the exact P2002 the production DB does,
  // which is what the natural-key rescue must catch. `measuredAt` compares by
  // epoch; NULL `sleepStage` collides with NULL (NULLS NOT DISTINCT).
  const sameMeasuredAt = (a: unknown, b: unknown): boolean =>
    a instanceof Date && b instanceof Date
      ? a.getTime() === b.getTime()
      : a === b;
  const sameStage = (a: unknown, b: unknown): boolean =>
    (a ?? null) === (b ?? null);
  const naturalKeyMatch = (m: Row, r: Row): boolean =>
    m.userId === r.userId &&
    m.type === r.type &&
    m.source === r.source &&
    sameMeasuredAt(m.measuredAt, r.measuredAt) &&
    sameStage(m.sleepStage, r.sleepStage);

  const injectMeasurementRace = (create: Row): void => {
    const externalId = String(create.externalId);
    if (
      !measurementRaceExternalIds.has(externalId) ||
      injectedMeasurementRaces.has(externalId)
    ) {
      return;
    }
    injectedMeasurementRaces.add(externalId);
    measurements.push({ id: `m${nextId++}`, ...create });
  };

  const injectWorkoutRace = (create: Row): void => {
    const externalId = String(create.externalId);
    if (
      !workoutRaceExternalIds.has(externalId) ||
      injectedWorkoutRaces.has(externalId)
    ) {
      return;
    }
    injectedWorkoutRaces.add(externalId);
    workouts.push({ id: `w${nextId++}`, ...create });
  };

  const fake = {
    _measurements: measurements,
    _workouts: workouts,
    $queryRaw: async () => [],
    $queryRawUnsafe: async (sql: string, ids?: unknown) =>
      /FROM "sync_exclusions"/.test(sql) && Array.isArray(ids)
        ? ids.flatMap((user_id) =>
            (options.exclusions ?? []).map((rule) => ({ user_id, ...rule })),
          )
        : [],
    $executeRawUnsafe: async () => 0,
    $transaction: async (
      callback: (tx: unknown) => Promise<unknown>,
    ): Promise<unknown> => callback(fake),
    measurement: {
      create: async ({ data }: { data: Row }) => {
        injectMeasurementRace(data);
        if (
          measurements.some(
            (measurement) =>
              (measurement.userId === data.userId &&
                measurement.type === data.type &&
                measurement.source === data.source &&
                measurement.externalId === data.externalId) ||
              naturalKeyMatch(measurement, data),
          )
        ) {
          throw new Prisma.PrismaClientKnownRequestError(
            "Unique constraint failed",
            { code: "P2002", clientVersion: "test" },
          );
        }
        const created: Row = {
          id: `m${nextId++}`,
          syncVersion: 1,
          deletedAt: null,
          sleepStage: null,
          ...data,
        };
        measurements.push(created);
        return created;
      },
      createManyAndReturn: async ({ data }: { data: Row[] }) => {
        const returned: Row[] = [];
        for (const create of data) {
          injectMeasurementRace(create);
          const externalKeyTaken = measurements.some(
            (m) =>
              m.userId === create.userId &&
              m.type === create.type &&
              m.source === create.source &&
              m.externalId === create.externalId,
          );
          if (
            externalKeyTaken ||
            measurements.some((m) => naturalKeyMatch(m, create))
          ) {
            continue;
          }
          const row: Row = { id: `m${nextId++}`, ...create };
          measurements.push(row);
          returned.push({
            id: row.id,
            type: row.type,
            measuredAt: row.measuredAt,
            externalId: row.externalId,
          });
        }
        return returned;
      },
      // The import reads once which types hold MANUAL rows.
      groupBy: async ({
        where,
      }: {
        where: { userId: string; source: string };
      }) =>
        [
          ...new Set(
            measurements
              .filter(
                (m) => m.userId === where.userId && m.source === where.source,
              )
              .map((m) => m.type),
          ),
        ].map((type) => ({ type })),
      findMany: async ({
        where,
      }: {
        where: {
          userId: string;
          source?: unknown;
          OR?: Array<Record<string, unknown>>;
        };
      }) => {
        const externalClause = where.OR?.find(
          (clause) => typeof clause.externalId === "string",
        );
        const externalId =
          typeof externalClause?.externalId === "string"
            ? externalClause.externalId
            : null;
        if (
          externalId?.startsWith("stats:") &&
          measurementRaceExternalIds.has(externalId) &&
          !injectedMeasurementRaces.has(externalId)
        ) {
          const naturalClause = where.OR?.find(
            (clause) => clause.measuredAt instanceof Date,
          );
          injectedMeasurementRaces.add(externalId);
          measurements.push({
            id: `m${nextId++}`,
            userId: where.userId,
            type: externalClause?.type,
            source: externalClause?.source,
            externalId,
            measuredAt: naturalClause?.measuredAt,
            sleepStage: naturalClause?.sleepStage ?? null,
            deletedAt: null,
            syncVersion: 1,
            aggregationProvenance: "HEALTHKIT_STATISTICS",
          });
        }
        return measurements.filter((measurement) => {
          if (measurement.userId !== where.userId) return false;
          if (
            where.source !== undefined &&
            measurement.source !== where.source
          ) {
            return false;
          }
          if (!where.OR) return true;
          return where.OR.some(
            (clause) =>
              (clause.type === undefined || measurement.type === clause.type) &&
              (clause.source === undefined ||
                measurement.source === clause.source) &&
              (clause.externalId === undefined ||
                measurement.externalId === clause.externalId) &&
              (clause.measuredAt === undefined ||
                sameMeasuredAt(measurement.measuredAt, clause.measuredAt)) &&
              (clause.sleepStage === undefined ||
                sameStage(measurement.sleepStage, clause.sleepStage)),
          );
        });
      },
      findUnique: async ({
        where,
      }: {
        where: { userId_type_source_externalId: Record<string, unknown> };
      }) => {
        const key = where.userId_type_source_externalId;
        return (
          measurements.find(
            (m) =>
              m.userId === key.userId &&
              m.type === key.type &&
              m.source === key.source &&
              m.externalId === key.externalId,
          ) ?? null
        );
      },
      // Natural-key probe used by the rescue path. Tombstone-inclusive: no
      // `deletedAt` filter is applied here or by the caller.
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        const excludedId =
          typeof where.id === "object" && where.id !== null && "not" in where.id
            ? where.id.not
            : undefined;
        const match = measurements.find(
          (measurement) =>
            measurement.id !== excludedId &&
            naturalKeyMatch(measurement, where),
        );
        return match ? { id: match.id } : null;
      },
      update: async ({
        where,
        data,
      }: {
        where: {
          id?: unknown;
          userId_type_source_externalId?: Record<string, unknown>;
        };
        data: Row;
      }) => {
        const idx =
          where.id !== undefined
            ? measurements.findIndex((m) => m.id === where.id)
            : measurements.findIndex((m) => {
                const key = where.userId_type_source_externalId;
                return (
                  key !== undefined &&
                  m.userId === key.userId &&
                  m.type === key.type &&
                  m.source === key.source &&
                  m.externalId === key.externalId
                );
              });
        if (idx < 0) {
          throw new Prisma.PrismaClientKnownRequestError(
            "Record to update not found",
            { code: "P2025", clientVersion: "test" },
          );
        }
        const syncVersion =
          typeof data.syncVersion === "object" &&
          data.syncVersion !== null &&
          "increment" in data.syncVersion &&
          typeof data.syncVersion.increment === "number"
            ? Number(measurements[idx].syncVersion ?? 1) +
              data.syncVersion.increment
            : data.syncVersion;
        measurements[idx] = {
          ...measurements[idx],
          ...data,
          ...(syncVersion === undefined ? {} : { syncVersion }),
        };
        return measurements[idx];
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { userId_type_source_externalId: Record<string, unknown> };
        create: Row;
        update: Row;
      }) => {
        const key = where.userId_type_source_externalId;
        injectMeasurementRace(create);
        const idx = measurements.findIndex(
          (m) =>
            m.userId === key.userId &&
            m.type === key.type &&
            m.source === key.source &&
            m.externalId === key.externalId,
        );
        if (idx >= 0) {
          measurements[idx] = { ...measurements[idx], ...update };
          return measurements[idx];
        }
        // The externalId leg missed → this is a create. Enforce the natural-key
        // unique before inserting, exactly as Postgres would.
        if (measurements.some((m) => naturalKeyMatch(m, create))) {
          throw new Prisma.PrismaClientKnownRequestError(
            "Unique constraint failed on the fields: (`user_id`,`type`,`measured_at`,`source`,`sleep_stage`)",
            { code: "P2002", clientVersion: "test" },
          );
        }
        const row = { id: `m${nextId++}`, ...create };
        measurements.push(row);
        return row;
      },
    },
    workoutTombstone: {
      findMany: async () => [],
      deleteMany: async () => ({ count: 0 }),
    },
    workout: {
      createManyAndReturn: async ({ data }: { data: Row[] }) => {
        const returned: Row[] = [];
        for (const create of data) {
          injectWorkoutRace(create);
          if (
            workouts.some(
              (w) =>
                w.userId === create.userId &&
                w.source === create.source &&
                w.externalId === create.externalId,
            )
          ) {
            continue;
          }
          const row: Row = { id: `w${nextId++}`, ...create };
          workouts.push(row);
          returned.push({
            id: row.id,
            startedAt: row.startedAt,
            externalId: row.externalId,
          });
        }
        return returned;
      },
      update: async ({
        where,
        data,
      }: {
        where: { userId_source_externalId: Record<string, unknown> };
        data: Row;
      }) => {
        const key = where.userId_source_externalId;
        const idx = workouts.findIndex(
          (w) =>
            w.userId === key.userId &&
            w.source === key.source &&
            w.externalId === key.externalId,
        );
        if (idx < 0) throw new Error("workout row not found");
        workouts[idx] = { ...workouts[idx], ...data };
        return workouts[idx];
      },
      findMany: async ({
        where,
      }: {
        where: {
          userId: string;
          source: string;
          externalId?: { in: string[] };
          startedAt?: { in: Date[] };
        };
      }) => {
        // By key (the stored totals, the legacy keys) or by start (the
        // HealthKit-row probe, #1414).
        const starts = where.startedAt?.in.map((d) => d.getTime());
        return workouts
          .filter(
            (w) =>
              w.userId === where.userId &&
              w.source === where.source &&
              (where.externalId
                ? where.externalId.in.includes(w.externalId as string)
                : w.startedAt instanceof Date &&
                  starts!.includes(w.startedAt.getTime())),
          )
          .map((w) => ({ route: null, samples: null, insight: null, ...w }));
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { userId_source_externalId: Record<string, unknown> };
        create: Row;
        update: Row;
      }) => {
        const key = where.userId_source_externalId;
        injectWorkoutRace(create);
        const idx = workouts.findIndex(
          (w) =>
            w.userId === key.userId &&
            w.source === key.source &&
            w.externalId === key.externalId,
        );
        if (idx >= 0) {
          workouts[idx] = { ...workouts[idx], ...update };
          return workouts[idx];
        }
        const row = { id: `w${nextId++}`, ...create };
        workouts.push(row);
        return row;
      },
    },
  };
  return fake;
}

describe("parseRecordValue", () => {
  it("parses a quantity-record float value", () => {
    expect(
      parseRecordValue(
        "HKQuantityTypeIdentifierBodyMass",
        "78.4",
        "2026-05-14 08:13:00 +0200",
        "2026-05-14 08:14:00 +0200",
      ),
    ).toEqual({ value: 78.4 });
  });

  it("maps a sleep-stage symbolic name to its integer codepoint", () => {
    const result = parseRecordValue(
      "HKCategoryTypeIdentifierSleepAnalysis",
      "HKCategoryValueSleepAnalysisAsleepDeep",
      "2026-05-14 23:00:00 +0200",
      "2026-05-15 06:30:00 +0200",
    );
    expect(result?.sleepStage).toBe(4);
    // duration should be (6:30 + 1 day - 23:00) = 7h30m = 450 minutes
    expect(result?.value).toBeGreaterThan(449);
    expect(result?.value).toBeLessThan(451);
  });

  it("returns null for an unparseable quantity", () => {
    expect(
      parseRecordValue(
        "HKQuantityTypeIdentifierBodyMass",
        "not-a-number",
        "2026-05-14 08:13:00 +0200",
        "2026-05-14 08:14:00 +0200",
      ),
    ).toBeNull();
  });

  it("treats audio-exposure events as 1-count categoricals", () => {
    const result = parseRecordValue(
      "HKCategoryTypeIdentifierEnvironmentalAudioExposureEvent",
      "",
      "2026-05-14 12:00:00 +0200",
      "2026-05-14 12:00:00 +0200",
    );
    expect(result).toEqual({ value: 1 });
  });
});

describe("SLEEP_STAGE_NAME_TO_CODEPOINT", () => {
  it("round-trips with APPLE_HEALTH_SLEEP_STAGE_MAP", () => {
    // Every value in the name map must resolve via the canonical
    // codepoint map back to a SleepStage.
    for (const [name, codepoint] of Object.entries(
      SLEEP_STAGE_NAME_TO_CODEPOINT,
    )) {
      const stage = APPLE_HEALTH_SLEEP_STAGE_MAP[codepoint];
      expect(stage, `${name} → ${codepoint}`).toBeDefined();
    }
  });
});

describe("hashSampleKey", () => {
  it("returns a stable short hash for the same inputs", () => {
    const a = hashSampleKey(
      "HKQuantityTypeIdentifierBodyMass",
      "78.4",
      "2026-05-14 08:13:00 +0200",
      "2026-05-14 08:14:00 +0200",
    );
    const b = hashSampleKey(
      "HKQuantityTypeIdentifierBodyMass",
      "78.4",
      "2026-05-14 08:13:00 +0200",
      "2026-05-14 08:14:00 +0200",
    );
    expect(a).toBe(b);
    expect(a).toMatch(/^sample:[0-9a-f]{28}$/);
  });

  it("differs when any input differs", () => {
    const a = hashSampleKey(
      "HKQuantityTypeIdentifierBodyMass",
      "78.4",
      "2026-05-14 08:13:00 +0200",
      "2026-05-14 08:14:00 +0200",
    );
    const b = hashSampleKey(
      "HKQuantityTypeIdentifierBodyMass",
      "78.5",
      "2026-05-14 08:13:00 +0200",
      "2026-05-14 08:14:00 +0200",
    );
    expect(a).not.toBe(b);
  });
});
const allCumulativeMappings = Object.values(APPLE_HEALTH_TYPE_MAP).filter(
  (mapping) => CUMULATIVE_HK_TYPES.has(mapping.measurementType),
);
/**
 * The cumulative quantities, whose `<Record>` carries its reading in
 * `value`. The two cumulative category types (stand hours, mindful
 * sessions) read theirs from a symbolic value or the dates and have their
 * own cases below.
 */
const cumulativeMappings = allCumulativeMappings.filter((mapping) =>
  mapping.hkIdentifier.startsWith("HKQuantityTypeIdentifier"),
);

function cumulativeExportXml(
  hkIdentifier: string,
  hkUnit: string,
  rows: Array<{ value: number; sourceName: string; hour: number }>,
): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="en_US">
${rows
  .map(
    ({ value, sourceName, hour }) => `  <Record type="${hkIdentifier}"
          unit="${hkUnit}"
          startDate="2026-05-14 ${String(hour).padStart(2, "0")}:00:00 +0200"
          endDate="2026-05-14 ${String(hour).padStart(2, "0")}:30:00 +0200"
          value="${value}"
          sourceName="${sourceName}"
          sourceVersion="1.0"/>`,
  )
  .join("\n")}
</HealthData>`;
}

async function importCumulativeFixture(xml: string) {
  const tmp = mkdtempSync(join(tmpdir(), "healthlog-parser-cumulative-test-"));
  const xmlPath = join(tmp, "export.xml");
  writeFileSync(xmlPath, xml);
  const prisma = makeFakePrisma();
  const result = await streamParseExportXml({
    xmlPath,
    userId: "user-cumulative",
    userTimezone: "Europe/Berlin",
    // The fake implements the importer-facing subset of PrismaClient.
    prisma: prisma as unknown as PrismaClient,
  });
  return { prisma, result };
}

describe("streamParseExportXml — cumulative source-day estimates", () => {
  it("covers exactly the fifteen cumulative HealthKit measurement types", () => {
    // Beside them only the day figures an Android phone sends, which no
    // HealthKit type does: every type the Health Connect day-total write
    // takes reads as a day total.
    const mapped = new Set<string>(
      allCumulativeMappings.map((mapping) => mapping.measurementType),
    );
    expect(mapped.size).toBe(15);
    expect([...CUMULATIVE_HK_TYPES].filter((t) => !mapped.has(t))).toEqual([
      ...SCREEN_TIME_FIGURES,
    ]);
    expect(CUMULATIVE_HK_TYPES.size).toBe(18);
    expect(allCumulativeMappings.length - cumulativeMappings.length).toBe(2);
  });

  it("counts stood hours and never stores an idle one", async () => {
    const hour = (
      h: number,
      value: string,
    ) => `  <Record type="HKCategoryTypeIdentifierAppleStandHour"
          startDate="2026-05-14 ${String(h).padStart(2, "0")}:00:00 +0200"
          endDate="2026-05-14 ${String(h).padStart(2, "0")}:59:59 +0200"
          value="${value}" sourceName="Watch" sourceVersion="1.0"/>`;
    const { prisma, result } =
      await importCumulativeFixture(`<?xml version="1.0"?>
<HealthData locale="en_US">
${hour(8, "HKCategoryValueAppleStandHourStood")}
${hour(9, "HKCategoryValueAppleStandHourIdle")}
${hour(10, "HKCategoryValueAppleStandHourStood")}
${hour(11, "HKCategoryValueAppleStandHourStood")}
</HealthData>`);
    expect(prisma._measurements).toHaveLength(1);
    expect(prisma._measurements[0]).toMatchObject({
      type: "STAND_HOURS",
      value: 3,
      unit: "hours",
    });
    expect(
      result.deferred["HKCategoryTypeIdentifierAppleStandHour::idle"],
    ).toBe(1);
    expect(
      result.unknown["HKCategoryTypeIdentifierAppleStandHour::unparseable"],
    ).toBeUndefined();
  });

  it("takes mindful minutes from the session's own dates", async () => {
    const { prisma } = await importCumulativeFixture(`<?xml version="1.0"?>
<HealthData locale="en_US">
  <Record type="HKCategoryTypeIdentifierMindfulSession"
          startDate="2026-05-14 07:00:00 +0200" endDate="2026-05-14 07:10:00 +0200"
          sourceName="Breathe" sourceVersion="1.0"/>
  <Record type="HKCategoryTypeIdentifierMindfulSession"
          startDate="2026-05-14 21:00:00 +0200" endDate="2026-05-14 21:15:00 +0200"
          value="HKCategoryValueNotApplicable" sourceName="Breathe" sourceVersion="1.0"/>
</HealthData>`);
    expect(prisma._measurements).toHaveLength(1);
    expect(prisma._measurements[0]).toMatchObject({
      type: "MINDFUL_MINUTES",
      value: 25,
      unit: "minutes",
    });
  });

  it("stores 8,526 rather than source-blind 15,608 for overlapping iPhone and Zepp steps", async () => {
    const { prisma, result } = await importCumulativeFixture(
      cumulativeExportXml("HKQuantityTypeIdentifierStepCount", "count", [
        { value: 8_526, sourceName: "iPhone", hour: 8 },
        { value: 7_082, sourceName: "Zepp", hour: 9 },
      ]),
    );

    expect(prisma._measurements).toHaveLength(1);
    expect(prisma._measurements[0]).toMatchObject({
      value: 8_526,
      aggregationProvenance: "EXPORT_XML_SOURCE_MAX",
    });
    expect(result.cumulativeEstimates).toEqual({ days: 1, rows: 1 });
  });

  it.each(cumulativeMappings)(
    "selects the largest source-day subtotal for $measurementType",
    async (mapping) => {
      const { prisma } = await importCumulativeFixture(
        cumulativeExportXml(mapping.hkIdentifier, mapping.hkUnit, [
          { value: 30, sourceName: "Source A", hour: 8 },
          { value: 20, sourceName: "Source B", hour: 9 },
        ]),
      );

      expect(prisma._measurements).toHaveLength(1);
      expect(prisma._measurements[0]).toMatchObject({
        type: mapping.measurementType,
        value: 30,
        aggregationProvenance: "EXPORT_XML_SOURCE_MAX",
      });
    },
  );

  it.each(cumulativeMappings)(
    "sums non-overlapping $measurementType rows from the same source",
    async (mapping) => {
      const { prisma } = await importCumulativeFixture(
        cumulativeExportXml(mapping.hkIdentifier, mapping.hkUnit, [
          { value: 30, sourceName: "Source A", hour: 8 },
          { value: 20, sourceName: "Source A", hour: 9 },
        ]),
      );

      expect(prisma._measurements).toHaveLength(1);
      expect(prisma._measurements[0]).toMatchObject({
        type: mapping.measurementType,
        value: 50,
      });
    },
  );
  it("counts a device's whole day across an OS update", async () => {
    // The phone updated mid-morning: its records carry two sourceVersion
    // values and two software fields. They are still one source, so the day
    // is 6,000 + 3,000, not the larger half.
    const { prisma } = await importCumulativeFixture(`<?xml version="1.0"?>
<HealthData locale="en_US">
  <Record type="HKQuantityTypeIdentifierStepCount" unit="count"
          startDate="2026-05-14 08:00:00 +0200"
          endDate="2026-05-14 08:30:00 +0200" value="6000"
          sourceName="iPhone" sourceVersion="17.4.1"
          device="&lt;&lt;HKDevice: 0x283a08640&gt;, name:iPhone, hardware:iPhone14,2, software:17.4.1&gt;"/>
  <Record type="HKQuantityTypeIdentifierStepCount" unit="count"
          startDate="2026-05-14 15:00:00 +0200"
          endDate="2026-05-14 15:30:00 +0200" value="3000"
          sourceName="iPhone" sourceVersion="17.5"
          device="&lt;&lt;HKDevice: 0x283a09999&gt;, name:iPhone, hardware:iPhone14,2, software:17.5&gt;"/>
  <Record type="HKQuantityTypeIdentifierStepCount" unit="count"
          startDate="2026-05-14 09:00:00 +0200"
          endDate="2026-05-14 09:30:00 +0200" value="7000"
          sourceName="Zepp" sourceVersion="1.0"/>
</HealthData>`);

    expect(prisma._measurements).toHaveLength(1);
    expect(prisma._measurements[0]).toMatchObject({ value: 9_000 });
  });

  it("folds unattributed cumulative records into one bounded source bucket", async () => {
    const { prisma } = await importCumulativeFixture(`<?xml version="1.0"?>
<HealthData locale="en_US">
  <Record type="HKQuantityTypeIdentifierStepCount" unit="count"
          startDate="2026-05-14 08:00:00 +0200"
          endDate="2026-05-14 08:30:00 +0200" value="60"/>
  <Record type="HKQuantityTypeIdentifierStepCount" unit="count"
          startDate="2026-05-14 09:00:00 +0200"
          endDate="2026-05-14 09:30:00 +0200" value="40"/>
</HealthData>`);

    expect(prisma._measurements).toHaveLength(1);
    expect(prisma._measurements[0]).toMatchObject({
      value: 100,
    });
  });

  it("rejects a source-day subtotal outside the aggregate range", async () => {
    const { prisma, result } = await importCumulativeFixture(
      cumulativeExportXml("HKQuantityTypeIdentifierStepCount", "count", [
        { value: 200_000, sourceName: "Source A", hour: 8 },
        { value: 200_000, sourceName: "Source A", hour: 9 },
      ]),
    );

    expect(prisma._measurements).toHaveLength(0);
    expect(result.unknown["ACTIVITY_STEPS::aggregate_out_of_range"]).toBe(1);
    expect(result.cumulativeEstimates).toEqual({ days: 0, rows: 0 });
  });
});

describe("streamParseExportXml — spot-row writer", () => {
  it("writes spot rows through the bounded bulk insert, never createManyAndReturn", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "healthlog-parser-test-"));
    const xmlPath = join(tmp, "export.xml");
    writeFileSync(xmlPath, tinyExportXml());
    const prisma = makeFakePrisma();
    const direct = vi.spyOn(prisma.measurement, "createManyAndReturn");
    const helper = vi.mocked(insertNewMeasurementRows);
    helper.mockClear();

    await streamParseExportXml({
      xmlPath,
      userId: "user-1",
      userTimezone: "Europe/Berlin",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: prisma as any,
      spotBatchSize: 2,
      workoutBatchSize: 1,
    });

    expect(helper).toHaveBeenCalled();
    // Every createManyAndReturn the fake saw came through the helper's
    // stand-in above; none came from the import itself.
    expect(direct).toHaveBeenCalledTimes(helper.mock.calls.length);
    const written = helper.mock.calls.flatMap(([, rows]) => [...rows]);
    expect(written.map((r) => r.type)).toEqual(
      expect.arrayContaining(["WEIGHT", "SLEEP_DURATION"]),
    );
    expect(new Set(written.map((r) => r.source))).toEqual(
      new Set(["APPLE_HEALTH"]),
    );
  });
});

describe("streamParseExportXml — end-to-end", () => {
  it("ingests the tiny fixture into per-type / workout / deferred / unknown buckets", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "healthlog-parser-test-"));
    const xmlPath = join(tmp, "export.xml");
    writeFileSync(xmlPath, tinyExportXml());

    const prisma = makeFakePrisma();
    const progressSnapshots: ImportJobProgress[] = [];

    const result = await streamParseExportXml({
      xmlPath,
      userId: "user-1",
      userTimezone: "Europe/Berlin",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: prisma as any,
      onProgress: (snap) => {
        progressSnapshots.push(snap);
      },
      spotBatchSize: 2,
      workoutBatchSize: 1,
    });

    // Spot row — weight upsert landed
    expect(result.perType.WEIGHT?.inserted).toBe(1);
    expect(result.perType.WEIGHT?.updated).toBe(0);

    // Cumulative — both step records collapsed into one daily bucket
    expect(result.perType.ACTIVITY_STEPS?.inserted).toBe(1);
    expect(result.perType.ACTIVITY_STEPS?.read).toBe(2);
    // The flushed daily-stats row should sum the two records:
    const stepsRow = prisma._measurements.find(
      (m) => m.type === "ACTIVITY_STEPS",
    );
    expect(stepsRow?.value).toBe(5000);
    expect(stepsRow?.externalId).toMatch(
      /^stats:HKQuantityTypeIdentifierStepCount:\d{4}-\d{2}-\d{2}$/,
    );

    // Sleep — translated through the sleep-stage table
    expect(result.perType.SLEEP_DURATION?.inserted).toBe(1);

    // Workout — single running entry
    expect(result.workouts.read).toBe(1);
    expect(result.workouts.inserted).toBe(1);
    expect(result.workouts.unknownActivityType).toBe(0);
    const workoutRow = prisma._workouts[0];
    expect(workoutRow?.sportType).toBe("running");
    // 6.5 km → 6500 m
    expect(workoutRow?.totalDistanceM).toBe(6500);

    // Deferred identifier — DietaryWater landed in deferred, not unknown
    expect(result.deferred.HKQuantityTypeIdentifierDietaryWater).toBe(1);
    expect(result.unknown.HKQuantityTypeIdentifierDietaryWater).toBeUndefined();

    // Unknown identifier — surfaced under unknown
    expect(result.unknown.HKQuantityTypeIdentifierFutureTypeXYZ).toBe(1);

    // Clinical record — skipped
    expect(result.clinical.skipped).toBe(1);

    // Progress hook fired at least once
    expect(progressSnapshots.length).toBeGreaterThan(0);
    // Totals consistent
    expect(result.totals.recordsRead).toBeGreaterThanOrEqual(7);
  });

  it("hands lab-result clinical records to the callback and skips the rest", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "healthlog-parser-test-"));
    const xmlPath = join(tmp, "export.xml");
    writeFileSync(
      xmlPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="en_US">
  <ClinicalRecord type="HKClinicalTypeIdentifierLabResultRecord"
    identifier="obs-1" sourceName="Example Clinic"
    sourceURL="https://fhir.example-clinic.test/R4" fhirVersion="4.0.1"
    receivedDate="2025-03-05 10:00:00 +0100"
    resourceFilePath="/clinical-records/Observation-obs-1.json"/>
  <ClinicalRecord type="HKClinicalTypeIdentifierConditionRecord"
    identifier="cond-1" sourceName="Example Clinic" fhirVersion="4.0.1"
    resourceFilePath="/clinical-records/Condition-cond-1.json"/>
</HealthData>`,
    );
    const refs: unknown[] = [];
    const result = await streamParseExportXml({
      xmlPath,
      userId: "user-1",
      userTimezone: "Europe/Berlin",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: makeFakePrisma() as any,
      onClinicalLabRecord: (ref) => void refs.push(ref),
    });
    expect(refs).toEqual([
      {
        path: "/clinical-records/Observation-obs-1.json",
        identifier: "obs-1",
        sourceURL: "https://fhir.example-clinic.test/R4",
        sourceName: "Example Clinic",
        fhirVersion: "4.0.1",
        labTyped: true,
      },
    ]);
    expect(result.clinical.skipped).toBe(1);
  });

  it("hands on Observations when the type attribute holds the FHIR resource type", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "healthlog-parser-test-"));
    const xmlPath = join(tmp, "export.xml");
    writeFileSync(
      xmlPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="en_US">
  <ClinicalRecord type="Observation" identifier="obs-r4"
    sourceName="Example Clinic" fhirVersion="4.0.1"
    receivedDate="2026-11-18 10:00:00 +0100"
    resourceFilePath="/clinical-records/Observation-obs-r4.json"/>
  <ClinicalRecord type="Observation" identifier="obs-dstu2"
    sourceName="Example Clinic" fhirVersion="1.0.2"
    resourceFilePath="/clinical-records/Observation-obs-dstu2.json"/>
  <ClinicalRecord type="DiagnosticReport" identifier="dr-1" fhirVersion="4.0.1"
    resourceFilePath="/clinical-records/DiagnosticReport-dr-1.json"/>
  <ClinicalRecord type="MedicationRequest" identifier="mr-1" fhirVersion="4.0.1"
    resourceFilePath="/clinical-records/MedicationRequest-mr-1.json"/>
  <ClinicalRecord type="Patient" identifier="pt-1" fhirVersion="1.0.2"
    resourceFilePath="/clinical-records/Patient-pt-1.json"/>
</HealthData>`,
    );
    const refs: Array<{
      identifier: string | null;
      fhirVersion: string | null;
    }> = [];
    const result = await streamParseExportXml({
      xmlPath,
      userId: "user-1",
      userTimezone: "Europe/Berlin",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: makeFakePrisma() as any,
      onClinicalLabRecord: (ref) => void refs.push(ref),
    });
    expect(refs.map((r) => [r.identifier, r.fhirVersion])).toEqual([
      ["obs-r4", "4.0.1"],
      ["obs-dstu2", "1.0.2"],
    ]);
    expect(result.clinical.skipped).toBe(3);
  });

  it("re-importing the same export reports 0 inserts and N updates", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "healthlog-parser-test-"));
    const xmlPath = join(tmp, "export.xml");
    writeFileSync(xmlPath, tinyExportXml());
    const prisma = makeFakePrisma();

    await streamParseExportXml({
      xmlPath,
      userId: "user-1",
      userTimezone: "Europe/Berlin",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: prisma as any,
    });

    const secondRun = await streamParseExportXml({
      xmlPath,
      userId: "user-1",
      userTimezone: "Europe/Berlin",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: prisma as any,
    });

    // Second run — every row that landed the first time should
    // update rather than insert. The daily estimate is the same total the
    // row already holds, so the reconciler leaves it alone.
    expect(secondRun.perType.WEIGHT?.inserted).toBe(0);
    expect(secondRun.perType.WEIGHT?.updated).toBe(1);
    expect(secondRun.perType.ACTIVITY_STEPS?.inserted).toBe(0);
    expect(secondRun.perType.ACTIVITY_STEPS?.updated).toBe(0);
    expect(secondRun.workouts.inserted).toBe(0);
    expect(secondRun.workouts.updated).toBe(1);
  });
});
describe("streamParseExportXml: sync exclusions", () => {
  // The setup file lets every row through; these cases read the rules.
  beforeEach(async () => {
    const actual = await vi.importActual<
      typeof import("@/lib/sync-exclusions/filter")
    >("@/lib/sync-exclusions/filter");
    vi.mocked(withoutExcludedReadings).mockImplementation(
      actual.withoutExcludedReadings,
    );
  });
  afterEach(() => {
    vi.mocked(withoutExcludedReadings).mockImplementation(
      async (_db, rows) => ({ kept: [...rows], excluded: new Set<number>() }),
    );
  });

  async function importTwice(
    between: (prisma: ReturnType<typeof makeFakePrisma>) => void,
  ) {
    const tmp = mkdtempSync(join(tmpdir(), "healthlog-parser-test-"));
    const xmlPath = join(tmp, "export.xml");
    writeFileSync(xmlPath, tinyExportXml());
    const prisma = makeFakePrisma();
    const run = () =>
      streamParseExportXml({
        xmlPath,
        userId: "user-1",
        userTimezone: "Europe/Berlin",
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        prisma: prisma as any,
      });
    await run();
    between(prisma);
    return { prisma, second: await run() };
  }

  const weightOff = {
    source: "APPLE_HEALTH",
    type: "WEIGHT",
    from_at: null,
    to_at: null,
  };

  it("leaves a reading the range rule deleted deleted", async () => {
    const { prisma, second } = await importTwice((prisma) => {
      const row = prisma._measurements.find((m) => m.type === "WEIGHT")!;
      row.deletedAt = new Date("2026-06-01T00:00:00Z");
      row.deletedByPersonAt = row.deletedAt;
      const at = (row.measuredAt as Date).getTime();
      prisma.$queryRawUnsafe = makeFakePrisma({
        exclusions: [
          {
            ...weightOff,
            from_at: new Date(at - 60_000),
            to_at: new Date(at + 60_000),
          },
        ],
      }).$queryRawUnsafe;
    });
    const row = prisma._measurements.find((m) => m.type === "WEIGHT")!;
    expect(row.deletedAt).not.toBeNull();
    expect(row.deletedByPersonAt).not.toBeNull();
    expect(second.perType.WEIGHT?.updated ?? 0).toBe(0);
    expect(second.perType.WEIGHT?.inserted ?? 0).toBe(0);
    expect(second.unknown["WEIGHT::excluded"]).toBe(1);
  });

  it("does not overwrite a stored reading of a metric switched off", async () => {
    const { prisma, second } = await importTwice((prisma) => {
      const row = prisma._measurements.find((m) => m.type === "WEIGHT")!;
      row.value = 70;
      prisma.$queryRawUnsafe = makeFakePrisma({
        exclusions: [weightOff],
      }).$queryRawUnsafe;
    });
    const row = prisma._measurements.find((m) => m.type === "WEIGHT")!;
    expect(row.value).toBe(70);
    expect(second.perType.WEIGHT?.updated ?? 0).toBe(0);
    expect(second.unknown["WEIGHT::excluded"]).toBe(1);
  });
});

describe("streamParseExportXml — statement-level insertion identity", () => {
  it("passes only rows returned by measurement INSERT to arrivals and morning refresh", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "healthlog-parser-test-"));
    const xmlPath = join(tmp, "export.xml");
    writeFileSync(xmlPath, tinyExportXml());
    const weightExternalId = hashSampleKey(
      "HKQuantityTypeIdentifierBodyMass",
      "78.4",
      "2026-05-14 08:13:00 +0200",
      "2026-05-14 08:14:00 +0200",
    );
    const prisma = makeFakePrisma({
      measurementRaceExternalIds: [
        weightExternalId,
        "stats:HKQuantityTypeIdentifierStepCount:2026-05-14",
      ],
    });

    const result = await streamParseExportXml({
      xmlPath,
      userId: "user-1",
      userTimezone: "Europe/Berlin",
      // The fake implements the importer-facing subset of PrismaClient.
      prisma: prisma as unknown as PrismaClient,
      spotBatchSize: 10,
    });

    expect(result.perType.WEIGHT).toMatchObject({ inserted: 0, updated: 1 });
    expect(result.perType.SLEEP_DURATION).toMatchObject({
      inserted: 1,
      updated: 0,
    });
    // The daily estimate meets the row that landed first under both of its
    // identities with the same total, so it leaves that row alone: never
    // counted as an insert, and never an arrival.
    expect(result.perType.ACTIVITY_STEPS).toMatchObject({
      inserted: 0,
      updated: 0,
    });

    const arrivalRows = vi.mocked(emitInsertedMeasurementArrivals).mock
      .calls[0]?.[1];
    expect(arrivalRows).toHaveLength(1);
    expect(arrivalRows?.[0]).toMatchObject({ type: "SLEEP_DURATION" });
    expect(maybeEnqueueMorningRefresh).toHaveBeenCalledWith("user-1", [
      arrivalRows?.[0]?.measuredAt,
    ]);
  });

  it("emits only the workout returned by a short batched INSERT result", async () => {
    const first = {
      activity: "HKWorkoutActivityTypeRunning",
      duration: "30.0",
      start: "2026-05-14 08:00:00 +0200",
      end: "2026-05-14 08:30:00 +0200",
    };
    const second = {
      activity: "HKWorkoutActivityTypeCycling",
      duration: "45.0",
      start: "2026-05-14 10:00:00 +0200",
      end: "2026-05-14 10:45:00 +0200",
    };
    const xmlPath = join(
      mkdtempSync(join(tmpdir(), "healthlog-parser-test-")),
      "export.xml",
    );
    writeFileSync(
      xmlPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="en_US">
  <Workout workoutActivityType="${first.activity}" duration="${first.duration}" durationUnit="min" startDate="${first.start}" endDate="${first.end}"/>
  <Workout workoutActivityType="${second.activity}" duration="${second.duration}" durationUnit="min" startDate="${second.start}" endDate="${second.end}"/>
</HealthData>`,
    );
    const racedExternalId = workoutExternalId(
      first.activity,
      new Date(first.start),
      new Date(first.end),
    );
    const insertedExternalId = workoutExternalId(
      second.activity,
      new Date(second.start),
      new Date(second.end),
    );
    const prisma = makeFakePrisma({
      workoutRaceExternalIds: [racedExternalId],
    });

    const result = await streamParseExportXml({
      xmlPath,
      userId: "user-1",
      userTimezone: "Europe/Berlin",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: prisma as any,
      workoutBatchSize: 2,
    });

    expect(result.workouts).toMatchObject({ inserted: 1, updated: 1 });
    const insertedWorkout = prisma._workouts.find(
      (row) => row.externalId === insertedExternalId,
    );
    expect(emitDataArrival).toHaveBeenCalledTimes(1);
    expect(emitDataArrival).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        kind: "workout",
        refId: insertedWorkout?.id,
        insertedCount: 1,
        source: "apple_export",
      }),
    );
  });
  it("emits arrivals for committed batches before a later batch fails", async () => {
    const xmlPath = join(
      mkdtempSync(join(tmpdir(), "healthlog-parser-test-")),
      "export.xml",
    );
    writeFileSync(
      xmlPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="en_US">
  <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="30.0" durationUnit="min" startDate="2026-05-14 08:00:00 +0200" endDate="2026-05-14 08:30:00 +0200"/>
${" ".repeat(70_000)}
  <Workout workoutActivityType="HKWorkoutActivityTypeCycling" duration="45.0" durationUnit="min" startDate="2026-05-14 10:00:00 +0200" endDate="2026-05-14 10:45:00 +0200"/>
</HealthData>`,
    );
    const prisma = makeFakePrisma();
    const createManyAndReturn = prisma.workout.createManyAndReturn;
    let flushCount = 0;
    prisma.workout.createManyAndReturn = async (args) => {
      flushCount += 1;
      if (flushCount === 2) throw new Error("later batch failed");
      return createManyAndReturn(args);
    };

    await expect(
      streamParseExportXml({
        xmlPath,
        userId: "user-1",
        userTimezone: "Europe/Berlin",
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        prisma: prisma as any,
        workoutBatchSize: 1,
      }),
    ).rejects.toThrow("later batch failed");

    expect(emitDataArrival).toHaveBeenCalledTimes(1);
    expect(emitDataArrival).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        kind: "workout",
        insertedCount: 1,
        source: "apple_export",
      }),
    );
  });
});

/**
 * Issue #486 — two Apple samples that share the `measurements` natural key
 * `(userId, type, measuredAt, source, sleepStage)` but carry DIFFERENT
 * externalIds. The externalId upsert misses on the second → its create leg
 * collides on the natural key → P2002. Before the natural-key rescue this
 * aborted the whole import after minutes of work; after it, the run completes
 * with the colliding row adopted in place.
 */
describe("streamParseExportXml — natural-key collision (issue #486)", () => {
  // Both records share `endDate` (→ same `measuredAt`, the natural key) but
  // differ in `startDate`/`value` (→ different `hashSampleKey` externalId).
  function collidingExportXml(): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE HealthData [<!ELEMENT HealthData (Record)*>]>
<HealthData locale="en_US">
  <Record type="HKQuantityTypeIdentifierBodyMass"
          unit="kg"
          startDate="2026-05-14 08:10:00 +0200"
          endDate="2026-05-14 08:14:00 +0200"
          value="78.4"
          sourceName="Source App A"/>
  <Record type="HKQuantityTypeIdentifierBodyMass"
          unit="kg"
          startDate="2026-05-14 08:12:00 +0200"
          endDate="2026-05-14 08:14:00 +0200"
          value="78.6"
          sourceName="Source App B"/>
</HealthData>`;
  }

  it("completes and adopts the colliding row instead of throwing P2002", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "healthlog-parser-test-"));
    const xmlPath = join(tmp, "export.xml");
    writeFileSync(xmlPath, collidingExportXml());
    const prisma = makeFakePrisma();

    // On pre-fix code this rejects with the P2002 the fake raises when the
    // second create hits the natural key; on fixed code it resolves.
    const result = await streamParseExportXml({
      xmlPath,
      userId: "user-1",
      userTimezone: "Europe/Berlin",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: prisma as any,
    });

    // Both samples were read; one row physically landed, the twin adopted it.
    expect(result.perType.WEIGHT?.read).toBe(2);
    expect(result.perType.WEIGHT?.inserted).toBe(1);
    expect(result.perType.WEIGHT?.updated).toBe(1);

    const weightRows = prisma._measurements.filter((m) => m.type === "WEIGHT");
    expect(weightRows).toHaveLength(1);
    // Last write wins: value + externalId re-keyed onto the second sample.
    expect(weightRows[0]?.value).toBe(78.6);
    const secondExternalId = hashSampleKey(
      "HKQuantityTypeIdentifierBodyMass",
      "78.6",
      "2026-05-14 08:12:00 +0200",
      "2026-05-14 08:14:00 +0200",
    );
    expect(weightRows[0]?.externalId).toBe(secondExternalId);

    // The collision was rescued, not skipped.
    expect(result.unknown["WEIGHT::natural_key_unresolved"]).toBeUndefined();
    expect(result.unknown["WEIGHT::natural_key_rescue_failed"]).toBeUndefined();
  });

  it("re-import of overlapping data with a re-keyed externalId adopts the prior row", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "healthlog-parser-test-"));
    const prisma = makeFakePrisma();

    // First import: single reading, externalId derived from its start/end.
    const firstPath = join(tmp, "export-1.xml");
    writeFileSync(
      firstPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE HealthData [<!ELEMENT HealthData (Record)*>]>
<HealthData locale="en_US">
  <Record type="HKQuantityTypeIdentifierBodyMass"
          unit="kg"
          startDate="2026-05-14 08:10:00 +0200"
          endDate="2026-05-14 08:14:00 +0200"
          value="78.4"/>
</HealthData>`,
    );
    const first = await streamParseExportXml({
      xmlPath: firstPath,
      userId: "user-1",
      userTimezone: "Europe/Berlin",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: prisma as any,
    });
    expect(first.perType.WEIGHT?.inserted).toBe(1);
    expect(prisma._measurements).toHaveLength(1);

    // Re-export: SAME instant (endDate), but the sample now carries a
    // different start window → a re-keyed externalId. The externalId upsert
    // misses; the natural key is still held by the first row.
    const secondPath = join(tmp, "export-2.xml");
    writeFileSync(
      secondPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE HealthData [<!ELEMENT HealthData (Record)*>]>
<HealthData locale="en_US">
  <Record type="HKQuantityTypeIdentifierBodyMass"
          unit="kg"
          startDate="2026-05-14 08:11:30 +0200"
          endDate="2026-05-14 08:14:00 +0200"
          value="79.0"/>
</HealthData>`,
    );
    const second = await streamParseExportXml({
      xmlPath: secondPath,
      userId: "user-1",
      userTimezone: "Europe/Berlin",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: prisma as any,
    });

    // No duplicate row; the prior row was adopted, counted as an update.
    expect(second.perType.WEIGHT?.inserted).toBe(0);
    expect(second.perType.WEIGHT?.updated).toBe(1);
    expect(prisma._measurements).toHaveLength(1);
    expect(prisma._measurements[0]?.value).toBe(79.0);
  });
});

/**
 * Streaming-memory ceiling: synthesise a ~5 MB export and assert peak
 * heap stays bounded. Smaller than the §11 §5 fixture goal (50 MB) to
 * keep CI iteration fast; the property under test is identical.
 */
describe("streamParseExportXml — memory ceiling", () => {
  it("bounded peak heap on a multi-thousand-row synthetic export", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "healthlog-parser-test-"));
    const xmlPath = join(tmp, "export.xml");

    // ~10 000 step records — each ~250 bytes → ~2.5 MB. Synthetic
    // timestamps walk seconds within a single day so every record has
    // a valid wall-clock and lands in the same cumulative bucket.
    const header =
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<!DOCTYPE HealthData [<!ELEMENT HealthData (Record)*>]>\n` +
      `<HealthData locale="en_US">\n`;
    const footer = `</HealthData>\n`;
    const rows: string[] = [];
    for (let i = 0; i < 10_000; i++) {
      const hour = Math.floor(i / 3600) % 24;
      const minute = Math.floor((i % 3600) / 60);
      const second = i % 60;
      const ts = `2026-05-14 ${hour.toString().padStart(2, "0")}:${minute.toString().padStart(2, "0")}:${second.toString().padStart(2, "0")} +0200`;
      rows.push(
        `<Record type="HKQuantityTypeIdentifierStepCount"` +
          ` unit="count"` +
          ` startDate="${ts}"` +
          ` endDate="${ts}"` +
          ` value="1"/>\n`,
      );
    }
    writeFileSync(xmlPath, header + rows.join("") + footer);
    const bytes = readFileSync(xmlPath).length;
    expect(bytes).toBeGreaterThan(1_000_000);

    const beforeHeap = process.memoryUsage().heapUsed;
    const prisma = makeFakePrisma();
    const result = await streamParseExportXml({
      xmlPath,
      userId: "user-1",
      userTimezone: "Europe/Berlin",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: prisma as any,
    });
    const afterHeap = process.memoryUsage().heapUsed;
    const heapDelta = afterHeap - beforeHeap;

    expect(result.totals.recordsRead).toBe(10_000);
    expect(result.perType.ACTIVITY_STEPS?.read).toBe(10_000);
    // The cumulative fold collapses all 10 000 records into one daily
    // bucket (they all land on the same date in the fixture).
    expect(result.perType.ACTIVITY_STEPS?.inserted).toBe(1);
    expect(prisma._measurements).toHaveLength(1);
    expect(prisma._measurements[0]).toMatchObject({
      value: 10_000,
    });

    // Heap delta should be modest — we tolerate a generous 100 MB so a
    // GC-related spike doesn't flake the test, but a regression that
    // buffers per-record would push us above this ceiling fast.
    expect(heapDelta).toBeLessThan(100 * 1024 * 1024);
  });
});

/**
 * A6 — reproductive samples with cycle tracking OFF must be counted, not
 * silently discarded. The pre-fix importer read them into `recordsRead`,
 * dropped the accumulator, and returned zeroed cycle stats — the
 * "read 900k / imported 880k" unexplained gap.
 *
 * Watched red: with the module-off branch removed from the importer
 * (cycle reset to EMPTY_CYCLE_IMPORT_STATS when the gate is off) the
 * first assertion fails with `samplesSkippedModuleDisabled: 0`.
 */
describe("streamParseExportXml — cycle module off", () => {
  function cycleExportXml(): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="en_US">
  <ExportDate value="2026-05-15 14:32:01 +0200"/>
  <Record type="HKCategoryTypeIdentifierMenstrualFlow" value="HKCategoryValueMenstrualFlowMedium" startDate="2026-05-10 08:00:00 +0200" endDate="2026-05-10 08:00:00 +0200"/>
  <Record type="HKQuantityTypeIdentifierBodyMass" value="81.5" unit="kg" startDate="2026-05-10 07:00:00 +0200" endDate="2026-05-10 07:00:00 +0200"/>
</HealthData>`;
  }

  it("names the dropped reproductive samples in the cycle stats", async () => {
    cycleGate.enabled = false;
    const tmp = mkdtempSync(join(tmpdir(), "healthlog-parser-test-"));
    const xmlPath = join(tmp, "export.xml");
    writeFileSync(xmlPath, cycleExportXml());
    const prisma = makeFakePrisma();

    const result = await streamParseExportXml({
      xmlPath,
      userId: "user-1",
      userTimezone: "Europe/Berlin",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: prisma as any,
    });

    // The dropped sample is named, so recordsRead minus the per-type
    // reads stays explained.
    expect(result.cycle.samplesSkippedModuleDisabled).toBe(1);
    expect(result.cycle.samplesConsumed).toBe(0);
    expect(result.cycle.daysUpserted).toBe(0);
    // The sibling weight record is unaffected.
    expect(result.perType.WEIGHT?.inserted).toBe(1);
    expect(result.totals.recordsRead).toBe(2);
  });
});

/**
 * `ImportJob.exportedAt` — the instant the Health app stamped on the
 * archive. The status endpoint and the published contract have both
 * promised it since v1.4.34, but `<ExportDate>` sat on the parser's
 * ignore list, so the column could only ever answer null. These pin the
 * capture: remove the `onExportDate` call from the parser and the first
 * case goes red; drop the NaN guard and the third does.
 */
describe("streamParseExportXml — the archive's own export stamp", () => {
  async function parseFor(xml: string) {
    const tmp = mkdtempSync(join(tmpdir(), "healthlog-parser-export-date-"));
    const xmlPath = join(tmp, "export.xml");
    writeFileSync(xmlPath, xml);
    const stamps: Date[] = [];
    await streamParseExportXml({
      xmlPath,
      userId: "user-1",
      userTimezone: "Europe/Berlin",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: makeFakePrisma() as any,
      onExportDate: (exportedAt) => {
        stamps.push(exportedAt);
      },
    });
    return stamps;
  }

  it("hands the caller the instant Apple wrote on the export", async () => {
    const stamps = await parseFor(tinyExportXml());

    expect(stamps).toHaveLength(1);
    // "2026-05-15 14:32:01 +0200" — the fixture's own stamp.
    expect(stamps[0]?.toISOString()).toBe("2026-05-15T12:32:01.000Z");
  });

  it("stays silent for an archive that carries no stamp", async () => {
    const stamps = await parseFor(
      `<?xml version="1.0" encoding="UTF-8"?>\n<HealthData locale="en_US"></HealthData>`,
    );

    expect(stamps).toEqual([]);
  });

  it("stays silent rather than guessing at an unreadable stamp", async () => {
    const stamps = await parseFor(
      `<?xml version="1.0" encoding="UTF-8"?>\n<HealthData locale="en_US">\n  <ExportDate value="not a date"/>\n</HealthData>`,
    );

    expect(stamps).toEqual([]);
  });
});

describe("streamParseExportXml — the record's own unit (issue #944)", () => {
  it("stores a km-scale walking distance in metres", async () => {
    const { prisma } = await importCumulativeFixture(
      cumulativeExportXml(
        "HKQuantityTypeIdentifierDistanceWalkingRunning",
        "km",
        [{ value: 2.484, sourceName: "iPhone", hour: 8 }],
      ),
    );

    expect(prisma._measurements).toHaveLength(1);
    expect(prisma._measurements[0]).toMatchObject({
      type: "WALKING_RUNNING_DISTANCE",
      unit: "m",
    });
    expect(prisma._measurements[0].value).toBeCloseTo(2484, 6);
  });

  it("stores a kilojoule workout burn in kilocalories", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "healthlog-parser-energy-test-"));
    const xmlPath = join(tmp, "export.xml");
    writeFileSync(
      xmlPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="en_AU">
  <Workout workoutActivityType="HKWorkoutActivityTypeRunning"
           duration="42.0"
           durationUnit="min"
           totalDistance="6.5"
           totalDistanceUnit="km"
           totalEnergyBurned="1724"
           totalEnergyBurnedUnit="kJ"
           startDate="2026-05-14 18:00:00 +0200"
           endDate="2026-05-14 18:42:00 +0200"
           sourceName="Apple Watch"/>
</HealthData>`,
    );
    const prisma = makeFakePrisma();
    await streamParseExportXml({
      xmlPath,
      userId: "user-energy",
      userTimezone: "Europe/Berlin",
      prisma: prisma as unknown as PrismaClient,
    });

    expect(prisma._workouts).toHaveLength(1);
    expect(prisma._workouts[0].totalDistanceM).toBeCloseTo(6500, 6);
    expect(prisma._workouts[0].totalEnergyKcal).toBeCloseTo(412.0458891, 6);
  });

  it("stores a mile-scale walking distance in metres", async () => {
    const { prisma } = await importCumulativeFixture(
      cumulativeExportXml(
        "HKQuantityTypeIdentifierDistanceWalkingRunning",
        "mi",
        [{ value: 1.543, sourceName: "iPhone", hour: 8 }],
      ),
    );

    expect(prisma._measurements).toHaveLength(1);
    expect(prisma._measurements[0].value).toBeCloseTo(2483.217792, 6);
  });
});

describe("streamParseExportXml — export workouts (#1414)", () => {
  const writeExport = (body: string): string => {
    const xmlPath = join(
      mkdtempSync(join(tmpdir(), "healthlog-parser-test-")),
      "export.xml",
    );
    writeFileSync(
      xmlPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="en_US">
${body}
</HealthData>`,
    );
    return xmlPath;
  };
  const parse = (xmlPath: string, prisma: ReturnType<typeof makeFakePrisma>) =>
    streamParseExportXml({
      xmlPath,
      userId: "user-1",
      userTimezone: "Europe/Berlin",
      workoutBatchSize: 1,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: prisma as any,
    });

  it("keys a workout on its instants, not on how the export spelled them", () => {
    const a = workoutExternalId(
      "HKWorkoutActivityTypeRunning",
      new Date("2026-05-14 18:00:00 +0200"),
      new Date("2026-05-14 18:42:00 +0200"),
    );
    const b = workoutExternalId(
      "HKWorkoutActivityTypeRunning",
      new Date("2026-05-14T16:00:00Z"),
      new Date("2026-05-14T17:42:00.000+01:00"),
    );
    expect(a).toBe(b);
    expect(a).toMatch(/^workout:[0-9a-f]{28}$/);
    expect(
      workoutExternalId(
        "HKWorkoutActivityTypeCycling",
        new Date("2026-05-14T16:00:00Z"),
        new Date("2026-05-14T16:42:00Z"),
      ),
    ).not.toBe(a);
  });

  it("updates the workout a second export writes with another offset and duration precision", async () => {
    const prisma = makeFakePrisma();
    await parse(
      writeExport(
        `<Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="42" durationUnit="min" startDate="2026-05-14 18:00:00 +0200" endDate="2026-05-14 18:42:00 +0200"/>`,
      ),
      prisma,
    );
    const second = await parse(
      writeExport(
        `<Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="42.00000166893005" durationUnit="min" startDate="2026-05-14 17:00:00 +0100" endDate="2026-05-14 17:42:00 +0100"/>`,
      ),
      prisma,
    );
    expect(second.workouts).toMatchObject({ inserted: 0, updated: 1 });
    expect(prisma._workouts).toHaveLength(1);
  });

  it("moves a row stored under the old key onto the new one instead of adding a twin", async () => {
    const prisma = makeFakePrisma();
    const legacy = hashSampleKey(
      "HKWorkoutActivityTypeRunning",
      "42",
      "2026-05-14 18:00:00 +0200",
      "2026-05-14 18:42:00 +0200",
    );
    prisma._workouts.push({
      id: "w-old",
      userId: "user-1",
      source: "APPLE_HEALTH",
      externalId: legacy,
    });
    const result = await parse(
      writeExport(
        `<Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="42" durationUnit="min" startDate="2026-05-14 18:00:00 +0200" endDate="2026-05-14 18:42:00 +0200"/>`,
      ),
      prisma,
    );
    expect(result.workouts).toMatchObject({ inserted: 0, updated: 1 });
    expect(prisma._workouts).toHaveLength(1);
    expect(prisma._workouts[0]).toMatchObject({
      id: "w-old",
      externalId: workoutExternalId(
        "HKWorkoutActivityTypeRunning",
        new Date("2026-05-14T16:00:00Z"),
        new Date("2026-05-14T16:42:00Z"),
      ),
    });
  });

  it("reads the totals a current export keeps in <WorkoutStatistics>", async () => {
    const prisma = makeFakePrisma();
    const result = await parse(
      writeExport(`<Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="42" durationUnit="min" startDate="2026-05-14 18:00:00 +0200" endDate="2026-05-14 18:42:00 +0200">
    <MetadataEntry key="HKIndoorWorkout" value="0"/>
    <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" startDate="2026-05-14 18:00:00 +0200" endDate="2026-05-14 18:42:00 +0200" sum="412.5" unit="Cal"/>
    <WorkoutStatistics type="HKQuantityTypeIdentifierBasalEnergyBurned" startDate="2026-05-14 18:00:00 +0200" endDate="2026-05-14 18:42:00 +0200" sum="70" unit="Cal"/>
    <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" startDate="2026-05-14 18:00:00 +0200" endDate="2026-05-14 18:42:00 +0200" sum="6.5" unit="km"/>
    <WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" startDate="2026-05-14 18:00:00 +0200" endDate="2026-05-14 18:42:00 +0200" average="151.6" minimum="98" maximum="178" unit="count/min"/>
  </Workout>`),
      prisma,
    );
    expect(result.workouts.inserted).toBe(1);
    expect(result.unknown["element::WorkoutStatistics"]).toBeUndefined();
    expect(prisma._workouts[0]).toMatchObject({
      totalEnergyKcal: 412.5,
      totalDistanceM: 6500,
      avgHeartRate: 152,
      minHeartRate: 98,
      maxHeartRate: 178,
    });
  });

  it("keeps a total the <Workout> attributes state over the statistics", async () => {
    const prisma = makeFakePrisma();
    await parse(
      writeExport(`<Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="42" durationUnit="min" totalDistance="7" totalDistanceUnit="km" startDate="2026-05-14 18:00:00 +0200" endDate="2026-05-14 18:42:00 +0200">
    <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" sum="6.5" unit="km"/>
    <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" sum="1000" unit="kJ"/>
  </Workout>`),
      prisma,
    );
    expect(prisma._workouts[0].totalDistanceM).toBe(7000);
    expect(prisma._workouts[0].totalEnergyKcal).toBeCloseTo(239.006, 3);
  });

  it("counts only the workout's own statistics, not a multisport leg's", async () => {
    const prisma = makeFakePrisma();
    await parse(
      writeExport(`<Workout workoutActivityType="HKWorkoutActivityTypeSwimBikeRun" duration="42" durationUnit="min" startDate="2026-05-14 18:00:00 +0200" endDate="2026-05-14 18:42:00 +0200">
    <WorkoutActivity uuid="leg-1" startDate="2026-05-14 18:00:00 +0200" endDate="2026-05-14 18:20:00 +0200">
      <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" sum="200" unit="Cal"/>
      <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceCycling" sum="10" unit="km"/>
    </WorkoutActivity>
    <WorkoutActivity uuid="leg-2" startDate="2026-05-14 18:20:00 +0200" endDate="2026-05-14 18:42:00 +0200">
      <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" sum="300" unit="Cal"/>
      <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" sum="5" unit="km"/>
    </WorkoutActivity>
    <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" sum="500" unit="Cal"/>
    <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceCycling" sum="10" unit="km"/>
    <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" sum="5" unit="km"/>
  </Workout>`),
      prisma,
    );
    expect(prisma._workouts[0]).toMatchObject({
      totalEnergyKcal: 500,
      totalDistanceM: 15000,
    });
  });

  it("fills only empty stored totals from a re-import's statistics", async () => {
    const prisma = makeFakePrisma();
    await parse(
      writeExport(
        `<Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="42" durationUnit="min" totalDistance="7" totalDistanceUnit="km" startDate="2026-05-14 18:00:00 +0200" endDate="2026-05-14 18:42:00 +0200"/>`,
      ),
      prisma,
    );
    const second = await parse(
      writeExport(`<Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="42" durationUnit="min" startDate="2026-05-14 18:00:00 +0200" endDate="2026-05-14 18:42:00 +0200">
    <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" sum="6.5" unit="km"/>
    <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" sum="412.5" unit="Cal"/>
  </Workout>`),
      prisma,
    );
    expect(second.workouts).toMatchObject({ inserted: 0, updated: 1 });
    expect(prisma._workouts[0]).toMatchObject({
      totalDistanceM: 7000,
      totalEnergyKcal: 412.5,
    });
  });

  it("takes a workout stated twice in one export once, without overwriting it", async () => {
    const prisma = makeFakePrisma();
    const result = await parse(
      writeExport(`<Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="42" durationUnit="min" sourceName="Watch" sourceVersion="11.0" totalDistance="7" totalDistanceUnit="km" startDate="2026-05-14 18:00:00 +0200" endDate="2026-05-14 18:42:00 +0200"/>
  <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="42" durationUnit="min" sourceName="Running app" sourceVersion="3.2" totalDistance="6.8" totalDistanceUnit="km" startDate="2026-05-14 18:00:00 +0200" endDate="2026-05-14 18:42:00 +0200"/>`),
      prisma,
    );
    expect(result.workouts).toMatchObject({
      read: 2,
      inserted: 1,
      updated: 0,
      duplicate: 1,
    });
    expect(prisma._workouts).toHaveLength(1);
    expect(prisma._workouts[0]).toMatchObject({
      externalSourceVersion: "11.0",
      totalDistanceM: 7000,
      metadata: expect.objectContaining({ sourceName: "Watch" }),
    });
  });
});
