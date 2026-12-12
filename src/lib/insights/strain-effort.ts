/**
 * A workout without a usable heart-rate series still has a training impulse
 * when its effort was rated: Apple's 0 to 10 workout effort, the one the
 * person logged or the watch's estimate of it. The session counts as its
 * minutes times its effort (session RPE, Foster et al. 2001, the same product
 * Apple's Training Load sums), put on the TRIMP scale so it joins the same
 * day total, personal anchor and training load as a heart-rate session.
 *
 * The effort is read as the fraction of heart-rate reserve the session was
 * held at (effort 6 is 60 % of reserve; the CR-10 effort scale and %HRR run
 * close to linear, ACSM's intensity table), and Banister's per-minute impulse
 * at that fraction is applied over the session's minutes.
 *
 * The logged effort wins over the estimate. A rating belongs to the workout
 * it was stamped within (five minutes either side).
 *
 * Server-only (the read); the scoring is pure.
 */
import type { MeasurementType, PrismaClient } from "@/generated/prisma/client";
import type { ProfileSex } from "@/lib/profile/sex";

/** How far outside a workout's span its effort rating may be stamped. */
const EFFORT_MATCH_SLACK_MS = 5 * 60_000;

/** The effort types, the person's own rating first. */
const EFFORT_TYPES: readonly MeasurementType[] = [
  "WORKOUT_EFFORT_SCORE",
  "ESTIMATED_WORKOUT_EFFORT_SCORE",
];

export interface EffortRating {
  type: MeasurementType;
  value: number;
  measuredAt: Date;
}

/**
 * The training impulse of a session held at `effort` (0 to 10) for
 * `minutes`, on Banister's TRIMP scale. The midpoint of the two published
 * weightings stands in when the sex is neither, as in `banisterTrimp`. Pure.
 */
export function effortTrimp(
  effort: number,
  minutes: number,
  sex: ProfileSex,
): number {
  if (!(effort > 0) || !(minutes > 0)) return 0;
  const hrr = Math.min(10, effort) / 10;
  const male = 0.64 * Math.exp(1.92 * hrr);
  const female = 0.86 * Math.exp(1.67 * hrr);
  const weight =
    sex === "MALE" ? male : sex === "FEMALE" ? female : (male + female) / 2;
  return minutes * hrr * weight;
}

/**
 * The effort a workout was rated at: the logged rating stamped within its
 * span, else the watch's estimate; null when neither. Pure.
 */
export function effortForWorkout(
  ratings: readonly EffortRating[],
  workout: { startedAt: Date; durationSec: number | null },
): number | null {
  const start = workout.startedAt.getTime() - EFFORT_MATCH_SLACK_MS;
  const end =
    workout.startedAt.getTime() +
    (workout.durationSec ?? 0) * 1000 +
    EFFORT_MATCH_SLACK_MS;
  for (const type of EFFORT_TYPES) {
    const hit = ratings.find(
      (r) =>
        r.type === type &&
        r.measuredAt.getTime() >= start &&
        r.measuredAt.getTime() <= end,
    );
    if (hit) return hit.value;
  }
  return null;
}

/** The effort ratings stamped in a range (padded by the match slack). */
export async function readEffortRatings(
  prisma: PrismaClient,
  userId: string,
  from: Date,
  to: Date,
): Promise<EffortRating[]> {
  return prisma.measurement.findMany({
    where: {
      userId,
      type: { in: [...EFFORT_TYPES] },
      deletedAt: null,
      measuredAt: {
        gte: new Date(from.getTime() - EFFORT_MATCH_SLACK_MS),
        lte: new Date(to.getTime() + EFFORT_MATCH_SLACK_MS),
      },
    },
    select: { type: true, value: true, measuredAt: true },
    orderBy: { measuredAt: "asc" },
    // dense-take: one rating per workout and kind over three days; 500 holds
    // over eighty workouts a day.
    take: 500,
  });
}
