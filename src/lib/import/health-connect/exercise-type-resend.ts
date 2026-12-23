/**
 * A Health Connect workout stored before its exercise type carried a
 * numbering learns it when the same session is sent again.
 *
 * The boot repair (`health-connect-exercise-type-repair`) can only decide a
 * code that one numbering alone defines. About thirty codes mean a different
 * sport in the export's platform numbering than in the sync's Jetpack
 * constants (running 56, hiking 37, basketball 5), and a stored row does not
 * say which one it came in. A session sent again does: it arrives with its
 * numbering, and the platform and Jetpack codes for one sport differ for every
 * one of those thirty. So when the stored code equals the code that arrives,
 * the row was stored in the arriving numbering, or the code means the same
 * sport in both and the sport cannot change.
 *
 * Such a row gets the numbering stamped and, while its sport still holds what
 * the old table wrote (which read every code as a platform one), the sport
 * the code stands for. A sport set since stays. A stored code that differs
 * from the arriving one decides nothing and is left alone. `updated_at` moves
 * only when the sport does, as in the boot repair.
 */
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import { isStableExternalId } from "@/lib/validations/external-id";
import { HC_MAX_EXERCISE_TYPE_CODE } from "@/lib/validations/health-connect-sync";
import {
  HC_EXERCISE_TYPE_SCHEME_KEY,
  legacyWrittenHealthConnectSport,
  mapHealthConnectSportType,
  type HcExerciseTypeScheme,
} from "./exercise-types";

/** One session sent again: its external id and the code it arrived with. */
export interface ResentExerciseType {
  externalId: string;
  exerciseType: number | null;
}

/**
 * Stamps and, where the old table got it wrong, re-sports the unstamped
 * stored rows the arriving sessions decide. Returns the external ids whose
 * sport changed. One statement, every value bound.
 */
export async function settleResentExerciseTypes(
  prisma: PrismaClient,
  userId: string,
  sessions: readonly ResentExerciseType[],
  scheme: HcExerciseTypeScheme,
): Promise<Set<string>> {
  // An export reads any integer as the code (`hcInt`); one outside the range
  // a sport code takes (the sync's bound) decides no sport and would not fit
  // the `int[]` bind below, so it is left out rather than failing the batch.
  const coded = sessions.filter(
    (s): s is ResentExerciseType & { exerciseType: number } =>
      s.exerciseType != null &&
      Number.isSafeInteger(s.exerciseType) &&
      s.exerciseType >= 0 &&
      s.exerciseType <= HC_MAX_EXERCISE_TYPE_CODE &&
      isStableExternalId(s.externalId),
  );
  if (coded.length === 0) return new Set();
  const ids = coded.map((s) => s.externalId);
  const codes = coded.map((s) => s.exerciseType);
  const written = codes.map(legacyWrittenHealthConnectSport);
  const sports = codes.map((c) => mapHealthConnectSportType(c, scheme));
  const rows = await prisma.$queryRaw<
    Array<{ externalId: string; resported: boolean }>
  >(
    Prisma.sql`
      WITH "picked" AS (
        SELECT w."id", w."sport_type" AS "before", u."written", u."sport"
        FROM "workouts" w
        JOIN unnest(${ids}::text[], ${codes}::int[], ${written}::text[], ${sports}::text[])
          AS u("external_id", "code", "written", "sport")
          ON w."external_id" = u."external_id"
         AND jsonb_typeof(w."metadata" -> 'healthConnectExerciseType') = 'number'
         AND (w."metadata" -> 'healthConnectExerciseType') = to_jsonb(u."code")
        WHERE w."user_id" = ${userId}
          AND w."source" = 'HEALTH_CONNECT'
          AND (w."metadata" -> ${HC_EXERCISE_TYPE_SCHEME_KEY}) IS NULL
        FOR UPDATE OF w
      )
      UPDATE "workouts" w
      SET "metadata" = w."metadata" || jsonb_build_object(${HC_EXERCISE_TYPE_SCHEME_KEY}::text, ${scheme}::text),
          "sport_type" = CASE WHEN w."sport_type" = p."written" THEN p."sport" ELSE w."sport_type" END,
          "updated_at" = CASE WHEN w."sport_type" = p."written" AND p."sport" <> p."written"
                              THEN now() ELSE w."updated_at" END
      FROM "picked" p
      WHERE w."id" = p."id"
        AND (w."metadata" -> ${HC_EXERCISE_TYPE_SCHEME_KEY}) IS NULL
      RETURNING w."external_id" AS "externalId", (w."sport_type" <> p."before") AS "resported"
    `,
  );
  const resported = rows.filter((r) => r.resported).map((r) => r.externalId);
  if (resported.length > 0) invalidateUserMeasurements(userId);
  return new Set(resported);
}
