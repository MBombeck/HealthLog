/**
 * Stored workouts follow when a sport moves to another bucket.
 *
 * The duplicate cluster is keyed on the sport (`workoutClusterGroup`), so two
 * rows of one session are one workout only while both hold the same sport.
 * When a source's table starts filing an activity elsewhere, a sync that
 * reads the activity again rewrites its own row and leaves the twin another
 * source stored behind, and the recognised pair becomes two workouts. Two
 * passes keep the pair together:
 *
 *   - {@link moveStoredSports}: a row that says which activity it was (the
 *     provider's own label in `metadata`) and still holds what the old table
 *     wrote for it ({@link MOVED_SPORTS}) takes today's bucket. A twin that
 *     held the same sport and kept no label moves with it, and so does an
 *     iPhone row whose sport is a guess taken from it.
 *   - {@link settleAppSports}: a workout from the iPhone app without its
 *     HealthKit type holds the app's own fold (`iphone-app-sport.ts`), whose
 *     `other` may be climbing or squash. Another copy of the session says
 *     which. The Apple Health export's copy (same start and duration) names
 *     the type itself, and the row takes the type with its sport. Without
 *     one, a row sent as `other` takes the sport of a copy from another
 *     source that starts within the duplicate window and overlaps it by half.
 *     That sport is a guess and the row says so (`GUESSED_SPORT_KEY`): it is
 *     still matched as the `other` it was sent as, and the type replaces the
 *     guess once an export or a later app build names it.
 *
 * Every writer that stores a mapped sport runs inside
 * {@link withSettledSports}, so both rows of a pair move before a sync
 * rewrites one of them, and `workout-sport-repair` runs the same passes over
 * every account at boot.
 *
 * A sport that is not what the old table wrote was set by someone or
 * something since and stays. A workout entered by hand or sent by a bridge
 * token is the sender's own word and is never touched. `updated_at` moves
 * with the sport, since clients sync on it. A changed row no longer matches,
 * so the passes converge.
 */
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { activeAccountSql } from "@/lib/account-deletion/active-account";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import { prisma as defaultPrisma } from "@/lib/db";
import { mapFitSportType } from "@/lib/fit/sport-map";
import { mapGarminSportType } from "@/lib/garmin/sport-map";
import { mapGoogleHealthSportType } from "@/lib/google-health/sport-map";
import {
  HC_EXERCISE_TYPE_SCHEME_KEY,
  mapHealthConnectSportType,
} from "@/lib/import/health-connect/exercise-types";
import {
  HK_SPORT_BEFORE_PARITY,
  HK_WORKOUT_ACTIVITY_TYPE_MAP,
  resolveHkWorkoutSportType,
} from "@/lib/measurements/hk-workout-activity-type-map";
import { WORKOUT_DUPLICATE_WINDOW_MS } from "@/lib/measurements/pick-canonical-workout-rows";
import { mapOuraSportType } from "@/lib/oura/sport-map";
import { mapPolarSportType } from "@/lib/polar/sport-map";
import { mapStravaSportType } from "@/lib/strava/sport-map";
import { mapWhoopSportType } from "@/lib/whoop/sport-map";

import {
  GUESSED_SPORT_KEY,
  iphoneAppSport,
  iphoneAppSports,
} from "./iphone-app-sport";

type RawDb = Pick<PrismaClient, "$queryRaw">;

/** One activity of one source whose bucket changed. */
export interface MovedSport {
  source: string;
  /** The source's own label, as {@link labelSql} reads it from the row. */
  label: string;
  /** What the source's table wrote before; frozen. */
  from: string;
  /** What it writes today. */
  to: string;
}

/** Case and separators folded away, as the providers' own lookups do. */
function foldLabel(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

const WHOOP_MOVED: ReadonlyArray<readonly [number, string, string]> = [
  [38, "Wrestling", "strength"],
  [39, "Boxing", "hiit"],
  [51, "Gymnastics", "crossTraining"],
  [56, "Martial Arts", "hiit"],
  [60, "Rock Climbing", "crossTraining"],
  [64, "Surfing", "other"],
  [98, "Jiu Jitsu", "hiit"],
  [127, "Kickboxing", "hiit"],
  [231, "Badminton", "tennis"],
  [264, "Kite Boarding", "other"],
];

/** Health Connect codes the table left on `other` until parity. */
const HEALTH_CONNECT_MOVED = {
  androidx: [46, 50, 51, 63, 66, 72, 75, 80],
  platform: [25, 28, 29, 40, 43, 47, 50, 54],
} as const;

/** Rock climbing, which test builds between 1.50 and 1.51 filed as cross training. */
const HEALTH_CONNECT_CLIMBING = { androidx: 51, platform: 29 } as const;

/**
 * The labels under which each source stored climbing and the surf sports
 * before those had a sport of their own, with what its table wrote (#2343).
 * WHOOP and Health Connect are in the tables above. The `crossTraining` line
 * for Apple Health is what the test builds between 1.50 and 1.51 wrote; the
 * releases before had `other`.
 */
const CLIMB_AND_SURF_MOVED: ReadonlyArray<{
  source: string;
  from: string;
  map: (label: string) => string;
  labels: readonly string[];
}> = [
  {
    source: "APPLE_HEALTH",
    from: "crossTraining",
    map: (label) => resolveHkWorkoutSportType(label).sportType,
    labels: ["HKWorkoutActivityTypeClimbing"],
  },
  {
    source: "GARMIN",
    from: "crossTraining",
    map: mapGarminSportType,
    labels: ["bouldering", "rock_climbing", "indoor_climbing"],
  },
  {
    source: "GARMIN",
    from: "other",
    map: mapGarminSportType,
    labels: [
      "surfing",
      "surfing_v2",
      "wind_kite_surfing",
      "windsurfing",
      "windsurfing_v2",
      "kiteboarding",
      "kiteboarding_v2",
    ],
  },
  {
    source: "GOOGLE_HEALTH",
    from: "other",
    map: mapGoogleHealthSportType,
    labels: [
      "SURFING",
      "KITESURFING",
      "WINDSURFING",
      "CLIMBING",
      "ROCK_CLIMBING",
      "INDOOR_CLIMBING",
      "ICE_CLIMBING",
      "BOULDERING",
    ],
  },
  {
    source: "IMPORT",
    from: "crossTraining",
    map: (label) => mapFitSportType(label, null),
    labels: ["rock_climbing"],
  },
  {
    source: "IMPORT",
    from: "other",
    map: (label) => mapFitSportType(label, null),
    labels: ["surfing", "windsurfing", "kitesurfing"],
  },
  {
    source: "OURA",
    from: "crossTraining",
    map: mapOuraSportType,
    labels: ["climbing", "bouldering", "rock_climbing"],
  },
  {
    source: "OURA",
    from: "other",
    map: mapOuraSportType,
    labels: ["surfing"],
  },
  {
    source: "POLAR",
    from: "crossTraining",
    map: (label) => mapPolarSportType(label, null),
    labels: ["CLIMBING", "INDOOR_CLIMBING", "ROCK_CLIMBING"],
  },
  {
    source: "POLAR",
    from: "other",
    map: (label) => mapPolarSportType(label, null),
    labels: ["SURFING", "WINDSURFING", "KITESURFING"],
  },
  {
    source: "STRAVA",
    from: "crossTraining",
    map: mapStravaSportType,
    labels: ["RockClimbing"],
  },
  {
    source: "STRAVA",
    from: "other",
    map: mapStravaSportType,
    labels: ["Surfing", "Windsurf", "Kitesurf"],
  },
];

/** Every bucket change stored rows have to follow. */
export const MOVED_SPORTS: readonly MovedSport[] = [
  ...Object.entries(HK_SPORT_BEFORE_PARITY).map(([type, from]) => ({
    source: "APPLE_HEALTH",
    label: foldLabel(type),
    from,
    to: resolveHkWorkoutSportType(type).sportType,
  })),
  {
    source: "GARMIN",
    label: foldLabel("snow_shoe_ws"),
    from: "other",
    to: mapGarminSportType("snow_shoe_ws"),
  },
  {
    source: "IMPORT",
    label: "snowshoeing",
    from: "other",
    to: mapFitSportType("snowshoeing", null),
  },
  {
    source: "POLAR",
    label: "badminton",
    from: "tennis",
    to: mapPolarSportType("BADMINTON", null),
  },
  {
    source: "STRAVA",
    label: "badminton",
    from: "tennis",
    to: mapStravaSportType("Badminton"),
  },
  ...WHOOP_MOVED.flatMap(([id, name, from]) =>
    [String(id), foldLabel(name)].map((label) => ({
      source: "WHOOP",
      label,
      from,
      to: mapWhoopSportType(id, name),
    })),
  ),
  ...(["androidx", "platform"] as const).flatMap((scheme) =>
    [
      ...HEALTH_CONNECT_MOVED[scheme].map((code) => ({ code, from: "other" })),
      { code: HEALTH_CONNECT_CLIMBING[scheme], from: "crossTraining" },
    ].map(({ code, from }) => ({
      source: "HEALTH_CONNECT",
      label: `${scheme}${code}`,
      from,
      to: mapHealthConnectSportType(code, scheme),
    })),
  ),
  ...CLIMB_AND_SURF_MOVED.flatMap(({ source, from, map, labels }) =>
    labels.map((label) => ({
      source,
      label: foldLabel(label),
      from,
      to: map(label),
    })),
  ),
];

/** What the app sends for each HealthKit type and what the server files. */
const APP_TYPE_RULES = Object.keys(HK_WORKOUT_ACTIVITY_TYPE_MAP).flatMap(
  (type) => {
    const sport = resolveHkWorkoutSportType(type).sportType;
    return iphoneAppSports(type).map((app) => ({ type, app, sport }));
  },
);

/**
 * The sports a copy from another source may give a workout the app sent as
 * `other`. Only `other` says nothing about the activity; a swim or a mixed
 * cardio session is what the app calls it, though a triathlon and rope
 * jumping hide among them, and only a HealthKit type tells those apart. Only
 * what today's app table folds away: the few activities builds before 1.2.0
 * sent as `other` would let any walk or ride that overlaps an `other` workout
 * rename it.
 */
export const GUESSABLE_SPORTS: readonly string[] = [
  ...new Set(
    APP_TYPE_RULES.filter(
      ({ type, sport }) =>
        iphoneAppSport(type) === "other" && sport !== "other",
    ).map((rule) => rule.sport),
  ),
];

/** The sports of the app's table that can stand for more than one bucket. */
export const AMBIGUOUS_APP_SPORTS: readonly string[] = [
  ...new Set(
    APP_TYPE_RULES.filter((rule) => rule.app !== rule.sport).map(
      (rule) => rule.app,
    ),
  ),
];

/** Whether row `w` holds a guess; the SQL side of `isGuessedSport`. */
const GUESSED_W = guessedSql(Prisma.raw(`w`));
function guessedSql(row: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`COALESCE(${row}."metadata" ->> ${GUESSED_SPORT_KEY}::text = ${row}."sport_type", false)`;
}

/** Row `w`'s metadata without a guess, as an object. */
const METADATA_W = Prisma.sql`((CASE WHEN jsonb_typeof(w."metadata") = 'object' THEN w."metadata" ELSE '{}'::jsonb END) - ${GUESSED_SPORT_KEY}::text)`;

/** The source's own label of row `w`, folded; null when the row keeps none. */
const LABEL_W = labelSql(Prisma.raw(`w`));
const LABEL_T = labelSql(Prisma.raw(`t`));
function labelSql(row: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`lower(regexp_replace(CASE ${row}."source"::text
    WHEN 'APPLE_HEALTH' THEN ${row}."metadata" ->> 'activityType'
    WHEN 'GARMIN' THEN ${row}."metadata" ->> 'garminActivity'
    WHEN 'GOOGLE_HEALTH' THEN ${row}."metadata" ->> 'googleExerciseType'
    WHEN 'HEALTH_CONNECT' THEN (${row}."metadata" ->> ${HC_EXERCISE_TYPE_SCHEME_KEY}::text)
      || (${row}."metadata" ->> 'healthConnectExerciseType')
    WHEN 'IMPORT' THEN ${row}."metadata" ->> 'fitSport'
    WHEN 'OURA' THEN ${row}."metadata" ->> 'ouraActivity'
    WHEN 'POLAR' THEN COALESCE(${row}."metadata" ->> 'polarDetailedSportInfo', ${row}."metadata" ->> 'polarSport')
    WHEN 'STRAVA' THEN ${row}."metadata" ->> 'stravaType'
    WHEN 'WHOOP' THEN COALESCE(${row}."metadata" ->> 'whoopSportId', ${row}."metadata" ->> 'whoopSportName')
  END, '[^a-zA-Z0-9]+', '', 'g'))`;
}

/** Whether row `alias` came from the iPhone app (a HealthKit UUID as its key). */
function appRowSql(alias: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(${alias}."source" = 'APPLE_HEALTH'
    AND ${alias}."external_id" IS NOT NULL
    AND ${alias}."external_id" NOT LIKE 'workout:%'
    AND ${alias}."external_id" NOT LIKE 'sample:%')`;
}

const WINDOW = Prisma.sql`(${WORKOUT_DUPLICATE_WINDOW_MS}::int * interval '1 millisecond')`;

/** Two rows that start inside the duplicate window and overlap by half. */
function sameSessionSql(a: Prisma.Sql, b: Prisma.Sql): Prisma.Sql {
  const end = (row: Prisma.Sql) =>
    Prisma.sql`(${row}."started_at" + ${row}."duration_sec" * interval '1 second')`;
  return Prisma.sql`(${b}."started_at" > ${a}."started_at" - ${WINDOW}
    AND ${b}."started_at" < ${a}."started_at" + ${WINDOW}
    AND EXTRACT(EPOCH FROM LEAST(${end(a)}, ${end(b)}) - GREATEST(${a}."started_at", ${b}."started_at")) * 2
      >= GREATEST(${a}."duration_sec", ${b}."duration_sec"))`;
}

/** One account, or every account not pending deletion. */
function scopeSql(userId: string | undefined): Prisma.Sql {
  return userId === undefined
    ? activeAccountSql('w."user_id"')
    : Prisma.sql`w."user_id" = ${userId}`;
}

function movedCandidatesSql(
  userId: string | undefined,
  limit: number,
): { rules: Prisma.Sql; rows: Prisma.Sql } {
  const rules = MOVED_SPORTS.map(
    (m) =>
      Prisma.sql`(${m.source}::text, ${m.label}::text, ${m.from}::text, ${m.to}::text)`,
  );
  return {
    rules: Prisma.sql`"rules" ("source", "label", "from", "to") AS (VALUES ${Prisma.join(rules)})`,
    rows: Prisma.sql`
      SELECT w."id", r."from", r."to"
      FROM "workouts" w
      JOIN "rules" r
        ON r."source" = w."source"::text
       AND r."from" = w."sport_type"
       AND r."label" = ${LABEL_W}
      WHERE ${scopeSql(userId)}
      ORDER BY w."id"
      LIMIT ${limit}`,
  };
}

function appCandidatesSql(
  userId: string | undefined,
  limit: number,
): { rules: Prisma.Sql; rows: Prisma.Sql } {
  const types = APP_TYPE_RULES.map(
    (r) => Prisma.sql`(${r.type}::text, ${r.app}::text, ${r.sport}::text)`,
  );
  const w = Prisma.raw("w");
  const o = Prisma.raw("o");
  const sent = Prisma.sql`(CASE WHEN ${GUESSED_W} THEN 'other' ELSE w."sport_type" END)`;
  return {
    rules: Prisma.sql`"types" ("type", "app", "sport") AS (VALUES ${Prisma.join(types)})`,
    rows: Prisma.sql`
      SELECT w."id", w."sport_type" AS "from", twin."sport" AS "to", twin."type"
      FROM "workouts" w
      CROSS JOIN LATERAL (
        SELECT found."sport", found."type"
        FROM (
          SELECT r."sport", r."type", 0 AS "rank", interval '0' AS "gap", o."id"
          FROM "workouts" o
          JOIN "types" r
            ON r."type" = o."metadata" ->> 'activityType'
           AND r."app" = ${sent}
          WHERE o."user_id" = w."user_id"
            AND o."source" = 'APPLE_HEALTH'
            AND o."id" <> w."id"
            AND o."started_at" = w."started_at"
            AND o."duration_sec" = w."duration_sec"
          UNION ALL
          SELECT o."sport_type", NULL, 1,
            GREATEST(o."started_at" - w."started_at", w."started_at" - o."started_at"),
            o."id"
          FROM "workouts" o
          WHERE o."user_id" = w."user_id"
            AND o."source" <> 'APPLE_HEALTH'
            AND w."sport_type" = 'other'
            AND o."sport_type" IN (${Prisma.join([...GUESSABLE_SPORTS])})
            AND ${sameSessionSql(w, o)}
            AND NOT EXISTS (
              SELECT 1 FROM "workouts" t
              WHERE t."user_id" = w."user_id"
                AND t."source" <> 'APPLE_HEALTH'
                AND t."sport_type" = 'other'
                AND ${sameSessionSql(w, Prisma.raw("t"))}
            )
        ) found
        ORDER BY found."rank", found."gap", found."id"
        LIMIT 1
      ) twin
      WHERE ${scopeSql(userId)}
        AND ${appRowSql(w)}
        AND (w."metadata" ->> 'activityType') IS NULL
        AND ${sent} IN (${Prisma.join([...AMBIGUOUS_APP_SPORTS])})
        AND twin."sport" <> w."sport_type"
      ORDER BY w."id"
      LIMIT ${limit}`,
  };
}

export interface SportPassOptions {
  /** One account; every active account when left out. */
  userId?: string;
  batchSize?: number;
  maxBatches?: number;
}

export interface SportPassResult {
  /** Rows whose sport changed. */
  updated: number;
  /** Whether no candidate is left. */
  done: boolean;
}

const BATCH = 500;
const MAX_BATCHES = 40;

async function runPass(
  opts: SportPassOptions,
  step: (
    limit: number,
  ) => Promise<Array<{ userId: string; followed: boolean }>>,
): Promise<SportPassResult> {
  const batchSize = opts.batchSize ?? BATCH;
  const users = new Set<string>();
  let updated = 0;
  let done = false;
  for (let batch = 0; batch < (opts.maxBatches ?? MAX_BATCHES); batch++) {
    const rows = await step(batchSize);
    updated += rows.length;
    for (const row of rows) users.add(row.userId);
    if (rows.filter((row) => !row.followed).length < batchSize) {
      done = true;
      break;
    }
  }
  for (const userId of users) invalidateUserMeasurements(userId);
  return { updated, done };
}

/** Rows that still hold what an old table wrote take today's bucket. */
export function moveStoredSports(
  db: RawDb,
  opts: SportPassOptions = {},
): Promise<SportPassResult> {
  const m = Prisma.raw("m");
  const t = Prisma.raw("t");
  return runPass(opts, (limit) => {
    const { rules, rows } = movedCandidatesSql(opts.userId, limit);
    const now = new Date();
    // One statement, so a labelled row and its unlabelled twin move together.
    // The twin never carries a label, so no row is written twice.
    // account-deletion: the claimed rows come from movedCandidatesSql, which filters with activeAccountSql.
    return db.$queryRaw<Array<{ userId: string; followed: boolean }>>`
      WITH ${rules},
      "picked" AS (${rows} FOR UPDATE OF w SKIP LOCKED),
      "moved" AS (
        UPDATE "workouts" w
        SET "sport_type" = p."to", "updated_at" = ${now}
        FROM "picked" p
        WHERE w."id" = p."id" AND w."sport_type" = p."from"
        RETURNING w."id", w."user_id", w."started_at", w."duration_sec", p."from", p."to"
      ),
      "followed" AS (
        UPDATE "workouts" t
        SET "sport_type" = m."to", "updated_at" = ${now},
            "metadata" = CASE WHEN ${guessedSql(t)}
              THEN t."metadata" || jsonb_build_object(${GUESSED_SPORT_KEY}::text, m."to")
              ELSE t."metadata" END
        FROM "moved" m
        WHERE t."user_id" = m."user_id"
          AND t."id" <> m."id"
          AND t."sport_type" = m."from"
          AND t."source" NOT IN ('MANUAL', 'EXTERNAL')
          AND (NOT ${appRowSql(t)} OR ${guessedSql(t)})
          AND ${LABEL_T} IS NULL
          AND ${sameSessionSql(m, t)}
        RETURNING t."user_id"
      )
      SELECT "user_id" AS "userId", false AS "followed" FROM "moved"
      UNION ALL
      SELECT "user_id", true FROM "followed"
    `;
  });
}

/** Untyped iPhone workouts take the sport another copy of the session names. */
export function settleAppSports(
  db: RawDb,
  opts: SportPassOptions = {},
): Promise<SportPassResult> {
  return runPass(opts, (limit) => {
    const { rules, rows } = appCandidatesSql(opts.userId, limit);
    // account-deletion: the claimed rows come from appCandidatesSql, which filters with activeAccountSql.
    return db.$queryRaw<Array<{ userId: string; followed: boolean }>>`
      WITH ${rules},
      "picked" AS (${rows} FOR UPDATE OF w SKIP LOCKED)
      UPDATE "workouts" w
      SET "sport_type" = p."to",
          "metadata" = ${METADATA_W} || CASE WHEN p."type" IS NULL
            THEN jsonb_build_object(${GUESSED_SPORT_KEY}::text, p."to")
            ELSE jsonb_build_object('activityType', p."type") END,
          "updated_at" = ${new Date()}
      FROM "picked" p
      WHERE w."id" = p."id" AND w."sport_type" = p."from"
      RETURNING w."user_id" AS "userId", false AS "followed"
    `;
  });
}

/** Whether either pass has a row to change, over every active account. */
export async function hasUnsettledSports(db: RawDb): Promise<boolean> {
  const moved = movedCandidatesSql(undefined, 1);
  if (
    (await db.$queryRaw<unknown[]>`WITH ${moved.rules} ${moved.rows}`).length
  ) {
    return true;
  }
  const app = appCandidatesSql(undefined, 1);
  return (
    (await db.$queryRaw<unknown[]>`WITH ${app.rules} ${app.rows}`).length > 0
  );
}

/**
 * Run a write that stores mapped sports for one account. The account's older
 * rows move first, so a re-sync that rewrites one of a pair finds the other
 * already moved; afterwards the iPhone's rows take the sport a copy the write
 * stored names.
 */
export async function withSettledSports<T>(
  userId: string,
  write: () => Promise<T>,
  db: RawDb = defaultPrisma,
): Promise<T> {
  await moveStoredSports(db, { userId });
  const out = await write();
  await settleAppSports(db, { userId });
  return out;
}

/** An app workout that arrived with its HealthKit type. */
export interface TypedAppWorkout {
  externalId: string;
  activityType: string;
}

/**
 * An app build that sends the HealthKit type may send a workout an earlier
 * build stored without it. The stored row keeps everything else (the first
 * write stands), learns its type, and takes the server's bucket while it
 * still holds what the app sent for that type or a sport another source's
 * copy named.
 */
export async function typeStoredAppWorkouts(
  db: RawDb,
  userId: string,
  workouts: readonly TypedAppWorkout[],
): Promise<void> {
  if (workouts.length === 0) return;
  const types = workouts.map((w) => w.activityType);
  const unset = Prisma.sql`(${GUESSED_W} OR w."sport_type" = ANY(string_to_array(u."sent", ',')))`;
  const rows = await db.$queryRaw<unknown[]>`
    UPDATE "workouts" w
    SET "metadata" = ${METADATA_W} || jsonb_build_object('activityType', u."type"),
        "sport_type" = CASE WHEN ${unset} THEN u."sport" ELSE w."sport_type" END,
        "updated_at" = CASE WHEN w."sport_type" <> u."sport" AND ${unset}
          THEN ${new Date()} ELSE w."updated_at" END
    FROM unnest(
      ${workouts.map((w) => w.externalId)}::text[],
      ${types}::text[],
      ${types.map((type) => iphoneAppSports(type).join(","))}::text[],
      ${types.map((type) => resolveHkWorkoutSportType(type).sportType)}::text[]
    ) AS u("external_id", "type", "sent", "sport")
    WHERE w."user_id" = ${userId}
      AND w."source" = 'APPLE_HEALTH'
      AND w."external_id" = u."external_id"
      AND (w."metadata" ->> 'activityType') IS NULL
    RETURNING w."id"
  `;
  if (rows.length > 0) invalidateUserMeasurements(userId);
}
