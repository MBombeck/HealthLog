/**
 * Storing the strain of a day: the score row with the training impulse behind
 * it, and the rule for what a day may lose. The engine that works the score
 * out is `strain-score.ts`.
 */
import type { MeasurementType, PrismaClient } from "@/generated/prisma/client";
import {
  followScoreRow,
  inputWasTouched,
  keepScoreRow,
  scoreDayOf,
  scoreStamp,
  type ScoreDay,
  type ScoreRowOutcome,
  writeScoreRow,
} from "@/lib/insights/score-row";
import {
  computeStrainScore,
  loadStrainAnchorHistory,
  loadStrainInputs,
  resolvePersonalReference,
  saturateToScore,
  STRAIN_SCORE_EXTERNAL_ID_PREFIX,
  STRAIN_TRIMP_REFERENCE,
  type StrainAnchor,
  type StrainAnchorHistory,
  type StrainComputeResult,
} from "@/lib/insights/strain-score";
import {
  filedZone,
  isMark,
  markStrainDaysStale,
  STALE_STAMP,
} from "@/lib/insights/strain-stale";

/**
 * Upsert the scored day's Strain anchor cache row (day-total TRIMP +
 * the EWMA reference + the anchor used + the training-day count). Idempotent on
 * `(userId, day)` so a re-fired nightly tick overwrites in place. Server-only.
 */
export async function upsertStrainTrimpCache(
  prisma: Pick<PrismaClient, "strainTrimpCache">,
  args: {
    userId: string;
    day: string;
    /** When the day's workouts were read; becomes the row's `updatedAt`. */
    readAt: Date;
    dayTrimp: number;
    refPersonal: number;
    anchor: StrainAnchor;
    trainingDays: number;
  },
): Promise<void> {
  const { day, readAt } = args;
  await prisma.strainTrimpCache.upsert({
    where: { userId_day: { userId: args.userId, day } },
    create: {
      userId: args.userId,
      day,
      dayTrimp: args.dayTrimp,
      refPersonal: args.refPersonal,
      anchor: args.anchor,
      trainingDays: args.trainingDays,
      updatedAt: readAt,
    },
    update: {
      dayTrimp: args.dayTrimp,
      refPersonal: args.refPersonal,
      anchor: args.anchor,
      trainingDays: args.trainingDays,
      updatedAt: readAt,
    },
  });
}

export interface PersistStrainResult {
  outcome: ScoreRowOutcome;
  score: number | null;
  reason: StrainComputeResult["reason"];
  /** Which anchor produced the score (drives the honesty label). */
  anchor: StrainAnchor;
}

/**
 * Compute + store the Strain score of one of the person's days, with the
 * impulse the training load reads.
 *
 * A stored strain is not lowered or removed because a part of it is missing
 * now ({@link StrainComputeResult.incomplete}), unless the record says why: a
 * deleted workout marked the day, `moved` says that a workout is stored on
 * another day now, or a reading the impulse rests on was deleted or corrected.
 *
 * The cached impulse carries the day's stamp. The score row's stamp
 * moves only when the impulse or the score did, which is how readiness knows
 * that its training load changed.
 *
 * The two are written in one short transaction, the impulse first as every
 * other writer of the pair does. The stamp of an impulse without its score
 * would say that the day is done.
 */
export async function persistStrainScore(
  prisma: PrismaClient,
  userId: string,
  day: ScoreDay,
  opts: {
    /**
     * Another day counts a workout of this one now. `"start"`: its start was
     * corrected. `"zone"`: the person's zone put it there, and the zone the
     * day is still filed under tells how much of the impulse went.
     */
    moved?: "start" | "zone";
  } = {},
): Promise<PersistStrainResult> {
  const readAt = new Date();
  const [{ profile, hrRest }, anchorHistory, cached, filed] = await Promise.all(
    [
      loadStrainInputs(prisma, userId, day),
      loadStrainAnchorHistory(prisma, userId, day.key),
      prisma.strainTrimpCache.findUnique({
        where: { userId_day: { userId, day: day.key } },
        select: { dayTrimp: true, updatedAt: true },
      }),
      prisma.measurement.findFirst({
        where: {
          userId,
          type: "STRAIN_SCORE",
          source: "COMPUTED",
          externalId: `${STRAIN_SCORE_EXTERNAL_ID_PREFIX}${day.key}`,
        },
        select: {
          value: true,
          deletedAt: true,
          timeZone: true,
          statsComputedAt: true,
          updatedAt: true,
        },
      }),
    ],
  );
  const live = filed?.deletedAt === null ? filed : null;
  const compute = (of: ScoreDay, rest: number | null) =>
    computeStrainScore(prisma, userId, profile, rest, of, anchorHistory);
  let result = await compute(day, hrRest);
  if (opts.moved === "zone" && result.incomplete && cached) {
    // With the resting pulse the day ended on then: the first one there is
    // may lie behind the end of the day as it is cut now.
    const then = scoreDayOf(day.key, filedZone(filed));
    const { hrRest: restThen } = await loadStrainInputs(prisma, userId, then);
    if (hrRest === null) result = await compute(day, restThen);
    const before = await compute(then, restThen);
    result = withLostPart(
      result,
      cached.dayTrimp,
      before.dayTrimp,
      anchorHistory,
    );
  }
  const { score, reason, dayTrimp, anchor } = result;
  const row = {
    userId,
    type: "STRAIN_SCORE" as const,
    externalIdPrefix: STRAIN_SCORE_EXTERNAL_ID_PREFIX,
    day,
    readAt,
  };

  const lost =
    opts.moved !== undefined ||
    (score === null
      ? cached !== null || live !== null
      : cached
        ? dayTrimp < cached.dayTrimp
        : live !== null && score < live.value);
  if (lost && (score === null || result.incomplete)) {
    const marked = live ? scoreStamp(live) : null;
    const since =
      marked !== null && isMark(marked)
        ? marked
        : (cached?.updatedAt.getTime() ?? marked!);
    const explained =
      (opts.moved && !(cached && cached.dayTrimp - dayTrimp < 0.01)) ||
      // Rather the old number than none, when another workout of the day may
      // have lost the series that made it.
      (since === STALE_STAMP.getTime() &&
        !(score === null && result.lostSeries)) ||
      (await inputWasTouched(prisma, {
        userId,
        // Energy never made an impulse, so losing it explains no lost one.
        types:
          score !== null || (cached && cached.dayTrimp > 0)
            ? IMPULSE_READINGS
            : [...IMPULSE_READINGS, "ACTIVE_ENERGY_BURNED"],
        from: day.start,
        to: day.end,
        since,
        or: "corrected",
      }));
    if (!explained) {
      // The pass before this one has confirmed the day already.
      if (opts.moved) {
        return { outcome: "kept", score: live?.value ?? null, reason, anchor };
      }
      await prisma.$transaction(async (tx) => {
        await tx.strainTrimpCache.updateMany({
          where: { userId, day: day.key },
          data: { updatedAt: readAt },
        });
        await keepScoreRow(tx, row);
      });
      return { outcome: "kept", score: live?.value ?? null, reason, anchor };
    }
  }

  // A workout deleted since it was read marked a row that was not there yet,
  // or one this pass has just written over. It is gone, so the day is marked
  // again and the refresh its deletion asked for takes it out.
  const ids = result.workoutIds;
  const markIfDeleted = async (
    db: Pick<PrismaClient, "workout" | "strainTrimpCache" | "measurement">,
  ) => {
    if (
      ids.length > 0 &&
      (await db.workout.count({ where: { id: { in: ids } } })) < ids.length
    ) {
      await markStrainDaysStale(db, userId, [day.start]);
    }
  };
  const outcome = await prisma.$transaction(async (tx) => {
    if (score === null) {
      await tx.strainTrimpCache.deleteMany({
        where: { userId, day: day.key },
      });
    } else {
      // Persist the day's TRIMP + the EWMA reference so the next day's chronic
      // window reads cheap cached values. Only the TRIMP path contributes a
      // training day; the active-energy fallback (dayTrimp === 0) still writes a
      // row so the cache reflects a non-training day, but it never counts toward
      // the personal distribution. `refPersonalToPersist` is null only when
      // there is no training history at all — fall back to the population
      // reference for the stored EWMA seed so the column stays non-null.
      await upsertStrainTrimpCache(tx, {
        userId,
        day: day.key,
        readAt,
        dayTrimp,
        refPersonal: result.refPersonalToPersist ?? STRAIN_TRIMP_REFERENCE,
        anchor,
        trainingDays: result.trainingDays,
      });
    }
    const written = await writeScoreRow(tx, {
      ...row,
      score,
      impulse:
        score !== null && cached?.dayTrimp === dayTrimp
          ? "unchanged"
          : "changed",
      // Settled above.
      mayRemove: async () => true,
    });
    await markIfDeleted(tx);
    return written;
  });
  // Again for a deletion that did not see the row before it was committed.
  await markIfDeleted(prisma);
  await followScoreRow(row, outcome);
  return { outcome, score, reason, anchor };
}

/** Up to this share an impulse differs for a resting pulse or age read anew. */
const SAME_IMPULSE_SHARE = 0.25;

/**
 * A day whose workout went to another one, with what else it held. `stored` is
 * the impulse the day has, `known` what its workouts of then give today. What
 * is stored beyond that came from a workout that lost its series, and stays.
 */
function withLostPart(
  result: StrainComputeResult,
  stored: number,
  known: number,
  history: StrainAnchorHistory,
): StrainComputeResult {
  const lost = stored - known;
  if (lost <= stored * SAME_IMPULSE_SHARE) return result;
  const dayTrimp = result.dayTrimp + lost;
  const ref = resolvePersonalReference({
    ...history,
    trainingDayTrimps: [...history.trainingDayTrimps, dayTrimp],
  });
  return {
    ...result,
    score: saturateToScore(dayTrimp, ref.reference),
    reason: "trimp",
    dayTrimp,
    anchor: ref.anchor,
    trainingDays: ref.trainingDays,
    refPersonalToPersist: ref.refPersonalToPersist,
  };
}

/**
 * The readings that make an impulse without a series. The resting pulse is not
 * among them: its day is corrected all the time and explains no lost series.
 */
const IMPULSE_READINGS: readonly MeasurementType[] = [
  "WORKOUT_EFFORT_SCORE",
  "ESTIMATED_WORKOUT_EFFORT_SCORE",
];
