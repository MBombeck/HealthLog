/**
 * One-shot repair: Health Connect workouts stored before the exercise type
 * carried its numbering, as far as the stored code alone decides it.
 *
 * Until the sync learned the Jetpack constants, the export import and the
 * Android sync shared one sport table keyed on the platform numbering, so a
 * synced walk (Jetpack 79) was stored as `other`. The raw code was always kept
 * on `metadata.healthConnectExerciseType`; which numbering it came in was not,
 * and nothing else on the row tells the two paths apart: same source, same
 * `hc:<uuid>` id, same origin shape, and the sync completes the text, totals
 * and origin of an export row it meets again. Import jobs are no evidence
 * either, because a backup does not carry them.
 *
 * What does decide is the code itself (`decisiveHealthConnectScheme`): one
 * the Jetpack client defines and the platform does not can only have come
 * through the sync, and one only the platform defines only from an export. A
 * code both define is left exactly as it is, and so is any row whose sport
 * no longer holds what the old table wrote for its code (someone or something
 * set it since).
 *
 * A decided row gets its numbering stamped beside the code and, when the old
 * table got it wrong, its sport; `updatedAt` moves only when the sport does,
 * since clients sync on it. A stamped row leaves the candidate set, so the
 * pass converges and a boot with nothing left costs one query. Each run
 * handles at most {@link MAX_BATCHES} batches; the next boot continues a
 * larger backlog. Rows are claimed with `FOR UPDATE SKIP LOCKED` and the
 * update re-checks the missing stamp, so two workers never write one row
 * twice.
 */
import type { Job } from "pg-boss";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { activeAccountSql } from "@/lib/account-deletion/active-account";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import { prisma as defaultPrisma } from "@/lib/db";
import {
  HC_EXERCISE_TYPE_SCHEME_KEY,
  decisiveHealthConnectCodes,
  decisiveHealthConnectScheme,
  legacyWrittenHealthConnectSport,
  mapHealthConnectSportType,
} from "@/lib/import/health-connect/exercise-types";
import { getGlobalBoss } from "@/lib/jobs/boss-instance";
import { jobDone, jobFailed, type JobOutcome } from "@/lib/jobs/job-outcome";
import { workerLog } from "@/lib/jobs/reminder/shared";
import { annotate } from "@/lib/logging/context";
import { withBackgroundEvent } from "@/lib/logging/background";
import {
  HC_EXERCISE_TYPE_REPAIR_QUEUE,
  HC_EXERCISE_TYPE_REPAIR_SINGLETON_KEY,
} from "./health-connect-import-queue";

const CODE_KEY = "healthConnectExerciseType";
const BATCH = 500;
const MAX_BATCHES = 40;

/**
 * One rule per decided code: the numbering it came in, the sport the old
 * table wrote for it (the frozen `legacyWrittenHealthConnectSport`, never
 * today's table, whose buckets move), and the sport it stands for. A closed
 * list built from the tables, bound as parameters.
 */
function rulesSql(): Prisma.Sql {
  const rows = decisiveHealthConnectCodes().map((code) => {
    const scheme = decisiveHealthConnectScheme(code)!;
    return Prisma.sql`(${code}::int, ${scheme}::text, ${legacyWrittenHealthConnectSport(code)}::text, ${mapHealthConnectSportType(code, scheme)}::text)`;
  });
  return Prisma.sql`"rules" ("code", "scheme", "written", "sport") AS (VALUES ${Prisma.join(rows)})`;
}

/** The candidates: decided by their code, not yet stamped, live account. */
function candidatesSql(limit: number): Prisma.Sql {
  return Prisma.sql`
    SELECT w."id", w."sport_type" AS "before", r."scheme", r."written", r."sport"
    FROM "workouts" w
    JOIN "rules" r
      ON jsonb_typeof(w."metadata" -> ${CODE_KEY}) = 'number'
     AND (w."metadata" -> ${CODE_KEY}) = to_jsonb(r."code")
    WHERE w."source" = 'HEALTH_CONNECT'
      AND (w."metadata" -> ${HC_EXERCISE_TYPE_SCHEME_KEY}) IS NULL
      AND ${activeAccountSql('w."user_id"')}
    ORDER BY w."id"
    LIMIT ${limit}
  `;
}

export interface HcExerciseTypeRepairResult {
  /** Rows that received their numbering. */
  stamped: number;
  /** Of those, rows whose sport changed. */
  resported: number;
  /** Whether no decided row is left unstamped. */
  done: boolean;
}

export async function repairHealthConnectExerciseTypes(
  prisma: PrismaClient = defaultPrisma,
  opts: { batchSize?: number; maxBatches?: number } = {},
): Promise<HcExerciseTypeRepairResult> {
  const batchSize = opts.batchSize ?? BATCH;
  const maxBatches = opts.maxBatches ?? MAX_BATCHES;
  let stamped = 0;
  let resported = 0;
  const users = new Set<string>();
  let done = false;
  for (let batch = 0; batch < maxBatches; batch++) {
    // The sport is rewritten only while it still holds what the old table
    // wrote; `updated_at` is now() exactly when it was.
    // account-deletion: the claimed rows come from candidatesSql, which filters with activeAccountSql.
    const rows = await prisma.$queryRaw<
      Array<{ userId: string; resported: boolean }>
    >`
      WITH ${rulesSql()},
      "picked" AS (
        ${candidatesSql(batchSize)}
        FOR UPDATE OF w SKIP LOCKED
      )
      UPDATE "workouts" w
      SET "metadata" = w."metadata" || jsonb_build_object(${HC_EXERCISE_TYPE_SCHEME_KEY}::text, p."scheme"),
          "sport_type" = CASE WHEN w."sport_type" = p."written" THEN p."sport" ELSE w."sport_type" END,
          "updated_at" = CASE WHEN w."sport_type" = p."written" AND p."sport" <> p."written"
                              THEN now() ELSE w."updated_at" END
      FROM "picked" p
      WHERE w."id" = p."id"
        AND (w."metadata" -> ${HC_EXERCISE_TYPE_SCHEME_KEY}) IS NULL
      RETURNING w."user_id" AS "userId",
        (w."sport_type" <> p."before") AS "resported"
    `;
    stamped += rows.length;
    for (const row of rows) {
      if (!row.resported) continue;
      resported += 1;
      users.add(row.userId);
    }
    if (rows.length < batchSize) {
      done = true;
      break;
    }
  }
  for (const userId of users) invalidateUserMeasurements(userId);
  return { stamped, resported, done };
}

/** The queue handler: one bounded run over every account. */
export async function handleHealthConnectExerciseTypeRepair(
  _jobs: Job<Record<string, never>>[],
  prisma: PrismaClient = defaultPrisma,
): Promise<JobOutcome> {
  return withBackgroundEvent(
    "job.health_connect_exercise_type_repair",
    async () => {
      let result: HcExerciseTypeRepairResult;
      try {
        result = await repairHealthConnectExerciseTypes(prisma);
      } catch (err) {
        workerLog("error", "[health-connect-exercise-type-repair] failed", err);
        return jobFailed("health connect exercise type repair failed", err);
      }
      workerLog(
        "info",
        `[health-connect-exercise-type-repair] stamped=${result.stamped} resported=${result.resported} done=${result.done}`,
      );
      annotate({
        action: { name: "healthConnect.exerciseType.repair" },
        meta: { ...result },
      });
      return jobDone({
        candidates_scanned: result.stamped,
        updated: result.resported,
        unchanged: result.stamped - result.resported,
      });
    },
  );
}

/**
 * Boot discovery: one existence query, and the one job only when a decided
 * row is still unstamped.
 */
export async function enqueueBootTimeHealthConnectExerciseTypeRepair(
  prisma: PrismaClient = defaultPrisma,
): Promise<{ enqueued: boolean; error: string | null }> {
  const boss = getGlobalBoss();
  if (!boss) return { enqueued: false, error: null };
  try {
    const any = await prisma.$queryRaw<unknown[]>`
      WITH ${rulesSql()}
      ${candidatesSql(1)}
    `;
    if (any.length === 0) return { enqueued: false, error: null };
    const id = await boss.send(
      HC_EXERCISE_TYPE_REPAIR_QUEUE,
      {},
      { singletonKey: HC_EXERCISE_TYPE_REPAIR_SINGLETON_KEY, retryLimit: 2 },
    );
    return { enqueued: id !== null, error: null };
  } catch (err) {
    return {
      enqueued: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
