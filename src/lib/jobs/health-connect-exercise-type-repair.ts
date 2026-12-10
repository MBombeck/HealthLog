/**
 * One-shot repair: Health Connect workouts whose exercise type was read in
 * the wrong numbering.
 *
 * The export import and the Android sync shared one sport table, keyed on the
 * platform's `ExerciseSessionType` numbers that the export database stores.
 * The sync sends the Jetpack `ExerciseSessionRecord.EXERCISE_TYPE_*`
 * constants, which are numbered differently, so a synced walk (79) or run
 * (56) was stored as `other`, and a few synced sports landed on the wrong one
 * (`exercise-types.ts` has both numberings). The raw code was always kept on
 * `Workout.metadata.healthConnectExerciseType`; what was not kept is which
 * numbering it came in. New rows carry it under
 * `healthConnectExerciseTypeScheme`; this pass gives it to the rows written
 * before.
 *
 * The numbering of an old row follows from how it arrived. Every export
 * import runs as an `ImportJob` of kind `health_connect` and writes its rows
 * while that job runs, so a row created inside such a job's window (from
 * `startedAt` to `completedAt`, which every ending of a job stamps, or the
 * heartbeat while it still runs) holds a platform code; any other Health
 * Connect workout came through the sync and holds a Jetpack constant.
 *
 * Why a stored repair and not a read-time one: `sportType` is queried, not
 * only shown (the same-sport context of a workout, the workout insight, the
 * sport search), so a value resolved only on display would still be wrong in
 * every query.
 *
 * The sport is rewritten only while it still holds what the old table wrote
 * for that code; a value anything else set stays. The pass sets the numbering
 * on every row it reads, so a row drops out of the predicate once seen and a
 * second run finds nothing: a boot with nothing to repair costs one query.
 * Each boot walks at most {@link MAX_BATCHES} batches; a larger backlog
 * continues on the next boot.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { activeAccountSql } from "@/lib/account-deletion/active-account";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import {
  HC_EXERCISE_TYPE_SCHEME_KEY,
  mapHealthConnectSportType,
  type HcExerciseTypeScheme,
} from "@/lib/import/health-connect/exercise-types";
import { HEALTH_CONNECT_IMPORT_KIND } from "@/lib/jobs/health-connect-import-worker";

const CODE_KEY = "healthConnectExerciseType";
const BATCH = 500;
const MAX_BATCHES = 40;

interface Candidate {
  id: string;
  userId: string;
  sportType: string;
  code: number | null;
  fromExport: boolean;
}

interface HcExerciseTypeRepairResult {
  /** Rows that received their numbering. */
  scanned: number;
  /** Of those, rows whose sport changed. */
  resported: number;
  /** Whether no unrepaired row is left. */
  done: boolean;
}

export async function repairHealthConnectExerciseTypes(
  prisma: PrismaClient,
  opts: { batchSize?: number; maxBatches?: number } = {},
): Promise<HcExerciseTypeRepairResult> {
  const batchSize = opts.batchSize ?? BATCH;
  const maxBatches = opts.maxBatches ?? MAX_BATCHES;
  let scanned = 0;
  let resported = 0;
  const users = new Set<string>();
  for (let batch = 0; batch < maxBatches; batch++) {
    const rows = await prisma.$queryRaw<Candidate[]>`
      SELECT w."id", w."user_id" AS "userId", w."sport_type" AS "sportType",
        CASE WHEN jsonb_typeof(w."metadata" -> ${CODE_KEY}) = 'number'
          THEN (w."metadata" ->> ${CODE_KEY})::float8 END AS "code",
        EXISTS (
          SELECT 1 FROM "import_jobs" j
          WHERE j."user_id" = w."user_id"
            AND j."kind" = ${HEALTH_CONNECT_IMPORT_KIND}
            AND w."created_at" >= j."started_at"
            AND w."created_at" <= COALESCE(j."completed_at", j."updated_at")
        ) AS "fromExport"
      FROM "workouts" w
      WHERE w."source" = 'HEALTH_CONNECT'
        AND (w."metadata" -> ${CODE_KEY}) IS NOT NULL
        AND (w."metadata" -> ${HC_EXERCISE_TYPE_SCHEME_KEY}) IS NULL
        AND ${activeAccountSql('w."user_id"')}
      ORDER BY w."id"
      LIMIT ${batchSize}
    `;
    for (const row of rows) {
      const scheme: HcExerciseTypeScheme = row.fromExport
        ? "platform"
        : "androidx";
      // What the single table wrote: it read every code as a platform one.
      const written = mapHealthConnectSportType(row.code, "platform");
      const sport =
        row.sportType === written
          ? mapHealthConnectSportType(row.code, scheme)
          : row.sportType;
      // A row whose sport stays keeps its `updatedAt`: only the numbering
      // was added, and clients sync on that column.
      await prisma.$executeRaw`
        UPDATE "workouts"
        SET "metadata" = "metadata" || jsonb_build_object(${HC_EXERCISE_TYPE_SCHEME_KEY}::text, ${scheme}::text),
          "sport_type" = ${sport},
          "updated_at" = CASE WHEN "sport_type" = ${sport} THEN "updated_at" ELSE now() END
        WHERE "id" = ${row.id}
          AND ("metadata" -> ${HC_EXERCISE_TYPE_SCHEME_KEY}) IS NULL
      `;
      scanned++;
      if (sport !== row.sportType) {
        resported++;
        users.add(row.userId);
      }
    }
    if (rows.length < batchSize) {
      for (const userId of users) invalidateUserMeasurements(userId);
      return { scanned, resported, done: true };
    }
  }
  for (const userId of users) invalidateUserMeasurements(userId);
  return { scanned, resported, done: false };
}

/** The boot pass: repair, and say so when there was anything to repair. */
export async function runBootHealthConnectExerciseTypeRepair(): Promise<void> {
  const [{ prisma }, { workerLog }] = await Promise.all([
    import("@/lib/db"),
    import("@/lib/jobs/reminder/shared"),
  ]);
  const result = await repairHealthConnectExerciseTypes(prisma);
  if (result.scanned > 0) {
    workerLog(
      "info",
      `[health-connect-exercise-type-repair] scanned=${result.scanned} resported=${result.resported} done=${result.done}`,
    );
  }
}
