/**
 * Structural guards on workout sport provenance.
 *
 * Every provider labels a workout in its own vocabulary, and every ingest
 * collapses that label onto the canonical `WorkoutSportType` set. The
 * collapse is lossy at both ends: an unmapped label lands on `"other"`, and
 * `"other"` read back cannot be told apart from a label that genuinely meant
 * "other". The rule that keeps it recoverable is one line long — a
 * server-side ingest that maps a raw sport label writes that label verbatim
 * to `Workout.metadata`.
 *
 * Google Health broke that rule silently for three releases while the
 * comment above its type map asserted the opposite, and a user's workout
 * showed as "Other" with the original nowhere in the database. Other workout
 * providers carried the provenance write, but nothing connected the paths.
 *
 * These are tripwires, not proofs. A grep cannot show that a metadata key
 * holds the right value — only that a registered ingest still writes one, and
 * that a new ingest cannot appear without someone editing this file.
 */
import { describe, it, expect } from "vitest";
import { join } from "node:path";

import { readSourceText, walkSourceFiles } from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

/** Every non-test `.ts` / `.tsx` under `src/`, minus the generated client. */
function sourceFiles(): string[] {
  return walkSourceFiles(SRC, { floor: 3000 })
    .filter((p) => !p.startsWith("generated/"))
    .filter((p) => !p.includes("__tests__"))
    .filter((p) => !p.endsWith(".test.ts") && !p.endsWith(".test.tsx"))
    .sort();
}

function read(rel: string): string {
  return readSourceText(join(SRC, rel));
}

interface ProviderIngest {
  /** Human name, for the failure message. */
  provider: string;
  /** The exported function that resolves the upstream label. */
  mapper: string;
  /** File declaring the mapper. */
  mapperFile: string;
  /** File where the raw label is captured alongside the mapped one. */
  captureFile: string;
  /** Identifier or literal that carries the raw label out of the capture. */
  captureField: string;
  /** File that builds the `Workout` row written to Postgres. */
  writeFile: string;
  /** The `metadata` key the raw label is stored under. */
  metadataKey: string;
}

/**
 * Every server-side workout ingest that maps a raw sport label onto the
 * canonical enum, with the provenance write that makes the mapping
 * reversible. Adding a provider means adding a row here.
 */
const PROVIDER_INGESTS: ProviderIngest[] = [
  {
    provider: "Google Health",
    mapper: "mapGoogleHealthSportType",
    mapperFile: "lib/google-health/sport-map.ts",
    captureFile: "lib/google-health/mappers.ts",
    captureField: "sportTypeRaw",
    writeFile: "lib/google-health/sync-workout.ts",
    metadataKey: "googleExerciseType",
  },
  {
    provider: "WHOOP",
    mapper: "mapWhoopSportType",
    mapperFile: "lib/whoop/sport-map.ts",
    captureFile: "lib/whoop/sync-workout.ts",
    captureField: "sport_name",
    writeFile: "lib/whoop/sync-workout.ts",
    metadataKey: "whoopSportName",
  },
  {
    provider: "Polar",
    mapper: "mapPolarSportType",
    mapperFile: "lib/polar/sport-map.ts",
    captureFile: "lib/polar/map.ts",
    captureField: "detailed_sport_info",
    writeFile: "lib/polar/sync-workouts.ts",
    metadataKey: "polarSport",
  },
  {
    provider: "Strava",
    mapper: "mapStravaSportType",
    mapperFile: "lib/strava/sport-map.ts",
    captureFile: "lib/strava/map.ts",
    captureField: "rawSportType",
    writeFile: "lib/strava/sync.ts",
    metadataKey: "stravaType",
  },
  {
    provider: "Apple Health export",
    mapper: "resolveHkWorkoutSportType",
    mapperFile: "lib/measurements/hk-workout-activity-type-map.ts",
    captureFile: "lib/measurements/import-apple-health-export-handlers.ts",
    captureField: "workoutActivityType",
    writeFile: "lib/measurements/import-apple-health-export-writer.ts",
    metadataKey: "activityType",
  },
  {
    provider: "Health Connect export",
    mapper: "mapHealthConnectSportType",
    mapperFile: "lib/import/health-connect/exercise-types.ts",
    captureFile: "lib/import/health-connect/import.ts",
    captureField: "exercise_type",
    writeFile: "lib/import/health-connect/sink.ts",
    metadataKey: "healthConnectExerciseType",
  },
  {
    provider: "Garmin",
    mapper: "mapGarminSportType",
    mapperFile: "lib/garmin/sport-map.ts",
    captureFile: "lib/garmin/sync-workouts.ts",
    captureField: "a.activityType?.typeKey",
    writeFile: "lib/garmin/sync-workouts.ts",
    metadataKey: "garminActivity",
  },
  {
    provider: "Oura",
    mapper: "mapOuraSportType",
    mapperFile: "lib/oura/sport-map.ts",
    captureFile: "lib/oura/sync-workouts.ts",
    captureField: "w.activity",
    writeFile: "lib/oura/sync-workouts.ts",
    metadataKey: "ouraActivity",
  },
  {
    // Activity FIT files (the import page and the Garmin activity files).
    // The rows are written by the shared workout batch write, with the
    // metadata the map builds.
    provider: "FIT file",
    mapper: "mapFitSportType",
    mapperFile: "lib/fit/sport-map.ts",
    captureFile: "lib/fit/map.ts",
    captureField: 'own(session, "sport")',
    writeFile: "lib/workouts/batch-ingest/write.ts",
    metadataKey: "fitSport",
  },
];

/**
 * Exported helpers whose name ends in `SportType` but which never see an
 * upstream label — they narrow a value that is already canonical, at read
 * time, and have no provenance to preserve.
 */
const READ_TIME_NARROWERS = [
  "closedSportType", // lib/ai/coach/workout-evidence.ts — evidence payload
  "narrowSportType", // lib/workouts/insight-evidence.ts — insight claims
  "isWorkoutSportType", // lib/workouts/sport-types.ts: is it one of ours
];

describe("T1 — the set of sport-label mappers is frozen", () => {
  // A sweep that finds nothing agrees with every allowlist, so the size of
  // the tree being read is asserted before anything is concluded from it.
  // Pinned below the real source-file count with headroom, not at one.
  it("reads the tree it claims to sweep", () => {
    expect(sourceFiles().length).toBeGreaterThan(1500);
  });

  it("every exported sport-type resolver is registered", () => {
    const found = new Set<string>();
    for (const rel of sourceFiles()) {
      for (const m of read(rel).matchAll(
        /export function (\w*(?:SportType|WorkoutSportType))\s*\(/g,
      )) {
        found.add(m[1]);
      }
    }

    const registered = [
      ...PROVIDER_INGESTS.map((p) => p.mapper),
      ...READ_TIME_NARROWERS,
    ].sort();

    // A new name here means a new provider vocabulary, which means a new
    // provenance obligation. It belongs in a reviewed diff.
    expect([...found].sort()).toEqual(registered);
  });

  it("each registered mapper lives where the registry says it does", () => {
    for (const p of PROVIDER_INGESTS) {
      expect(
        read(p.mapperFile).includes(`export function ${p.mapper}`),
        `${p.provider}: ${p.mapper} is no longer declared in ${p.mapperFile}`,
      ).toBe(true);
    }
  });
});

describe("T2 — the set of files writing Workout rows is frozen", () => {
  /**
   * Non-mapping writers: they persist a `sportType` that some other layer
   * already resolved, so the provenance rule does not reach them.
   */
  const NON_MAPPING_WRITERS: Record<string, string> = {
    // The iOS / client batch endpoint (its write, behind
    // `/api/workouts/batch`). The client sends an enum value and MAY send
    // its own `metadata`. An entry with a HealthKit type is mapped before it
    // gets here (`batch-ingest/entries.ts`), its identifier kept under
    // `metadata.activityType` as the export keeps it.
    "lib/workouts/batch-ingest/write.ts": "client-supplied enum",
    // Backup restore replays rows this app previously wrote, provenance and
    // all.
    "lib/export/workouts-backup.ts": "restore replay",
  };

  it("only the registered ingests and the declared non-mappers create Workout rows", () => {
    const writers = sourceFiles().filter((rel) =>
      /(?:prisma|tx)\.workout\.(?:create|createMany|createManyAndReturn|upsert)\(/.test(
        read(rel),
      ),
    );

    // A file can be both: the batch write persists client rows and the FIT
    // import's rows.
    const expected = [
      ...new Set([
        ...PROVIDER_INGESTS.map((p) => p.writeFile),
        ...Object.keys(NON_MAPPING_WRITERS),
      ]),
    ].sort();

    expect(writers.sort()).toEqual(expected);
  });
});

describe("T3 — every mapping ingest preserves the raw label", () => {
  it.each(PROVIDER_INGESTS)(
    "$provider writes metadata.$metadataKey",
    ({ provider, captureFile, captureField, writeFile, metadataKey }) => {
      expect(
        read(captureFile).includes(captureField),
        `${provider}: the raw label (${captureField}) is no longer read in ${captureFile}`,
      ).toBe(true);

      const writer = read(writeFile);
      // The FIT import builds its rows' metadata in the capture file and
      // hands them to the shared batch write, which copies it field by field.
      expect(
        /metadata[,:]/.test(writer) || /metadata[,:]/.test(read(captureFile)),
        `${provider}: ${writeFile} writes no metadata onto the Workout row`,
      ).toBe(true);

      // The key itself is declared where the metadata object is built, which
      // for two providers is the capture file rather than the writer.
      expect(
        writer.includes(metadataKey) || read(captureFile).includes(metadataKey),
        `${provider}: nothing writes the raw label under metadata.${metadataKey}`,
      ).toBe(true);
    },
  );
});

describe("T4: every write that stores a sport settles the account's sports", () => {
  /**
   * Where each writer enters `withSettledSports`. Without it a re-sync after
   * a sport moved rewrites its own row and leaves the twin another source
   * stored on the old bucket, and one workout becomes two.
   */
  const ENTERS_IN: Record<string, string> = {
    "lib/garmin/sync-workouts.ts": "lib/garmin/sync-workouts.ts",
    "lib/google-health/sync-workout.ts": "lib/google-health/sync-workout.ts",
    "lib/import/health-connect/sink.ts": "lib/import/health-connect/sink.ts",
    "lib/measurements/import-apple-health-export-writer.ts":
      "lib/measurements/import-apple-health-export.ts",
    "lib/oura/sync-workouts.ts": "lib/oura/sync-workouts.ts",
    "lib/polar/sync-workouts.ts": "lib/polar/sync-workouts.ts",
    "lib/strava/sync.ts": "lib/strava/sync.ts",
    "lib/whoop/sync-workout.ts": "lib/whoop/sync-workout.ts",
    "lib/workouts/batch-ingest/write.ts": "lib/workouts/batch-ingest/ingest.ts",
  };
  /** The restore writes first and runs the two passes itself afterwards. */
  const RESTORE = "lib/export/workouts-backup.ts";

  it("names every file that creates workouts, and each one enters it", () => {
    const writers = sourceFiles().filter((rel) =>
      /(?:prisma|tx)\.workout\.(?:create|createMany|createManyAndReturn|upsert)\(/.test(
        read(rel),
      ),
    );
    expect(writers.length).toBeGreaterThan(5);
    expect(writers.sort()).toEqual([...Object.keys(ENTERS_IN), RESTORE].sort());
    for (const file of Object.values(ENTERS_IN)) {
      expect(read(file), file).toMatch(/withSettledSports\(/);
    }
    expect(read(RESTORE)).toMatch(/moveStoredSports\(tx/);
    expect(read(RESTORE)).toMatch(/settleAppSports\(tx/);
  });
});
