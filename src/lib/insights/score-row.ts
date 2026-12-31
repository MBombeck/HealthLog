/**
 * What the three stored daily scores share: which day a score belongs to, and
 * how its row is written, stamped and taken back.
 *
 * Every engine files one `COMPUTED` Measurement row per user per scored day,
 * keyed by a `prefix:YYYY-MM-DD` externalId. The scored day is a calendar day
 * of the person's own zone ({@link ScoreDay}), 23, 24 or 25 hours long, and it
 * is scored once it has ended: a day in progress lacks its evening workout
 * and most of its heart-rate variability.
 *
 * A stored score knows how current it is. `statsComputedAt` of the row is the
 * moment the score's inputs were READ, not the moment it was written, so an
 * input that lands while a score is being worked out is newer than the row
 * and the day comes up again (`daily-results/refresh.ts`).
 */
import type { MeasurementType, PrismaClient } from "@/generated/prisma/client";
import { annotate } from "@/lib/logging/context";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import { deletedByPerson, REVIVED_ROW } from "@/lib/sync/tombstone-repost";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { localDayWindow } from "@/lib/tz/local-day";

/** A calendar day in the person's zone, as the score engines read it. */
export interface ScoreDay {
  /** `YYYY-MM-DD`, the key the row and the strain cache are filed under. */
  key: string;
  tz: string;
  /** First instant of the day. */
  start: Date;
  /** First instant of the next day. */
  end: Date;
}

export function scoreDayOf(key: string, tz: string): ScoreDay {
  const { dayStart, dayEnd } = localDayWindow(key, tz);
  return { key, tz, start: dayStart, end: dayEnd };
}

/** The newest day that has ended for the person. */
export function lastFinishedDay(now: Date, tz: string): string {
  return shiftDateKey(userDayKey(now, tz), -1);
}

/**
 * The timestamp a stored score row carries: noon UTC on the scored day. The
 * readers take the day from it both ways, as its UTC date and as the
 * person's local date, and noon UTC is the same date in every zone up to
 * twelve hours east. Further east (New Zealand in summer, Tonga, Kiribati)
 * noon UTC is already the next morning, and 06:00 UTC is on both dates.
 */
export function scoreMeasuredAt(dayKey: string, tz: string): Date {
  const noon = new Date(`${dayKey}T12:00:00.000Z`);
  return userDayKey(noon, tz) === dayKey
    ? noon
    : new Date(`${dayKey}T06:00:00.000Z`);
}

interface ScoreRowArgs {
  userId: string;
  type: MeasurementType;
  /** Carries its own trailing colon (`recovery:`, `stress:`, `strain:`). */
  externalIdPrefix: string;
  day: Pick<ScoreDay, "key" | "tz">;
  /**
   * When the score's inputs were read; the row's `statsComputedAt`. Not
   * `updatedAt`: a trigger keeps that on a write that changes nothing else
   * (migration 0412), and the sync feed's cursor would step over a row
   * dated back.
   */
  readAt: Date;
}

/** What storing a day's score did. */
export type ScoreRowOutcome = "stored" | "unchanged" | "removed" | "none";

function scoreRowKey(args: ScoreRowArgs) {
  return {
    userId_type_source_externalId: {
      userId: args.userId,
      type: args.type,
      source: "COMPUTED" as const,
      externalId: `${args.externalIdPrefix}${args.day.key}`,
    },
  };
}

/**
 * Store one day's score, or take the stored one back when the day no longer
 * has one (`score` null). A score that came out as before only moves the
 * row's stamp: no write tail, no new version for the clients.
 */
export async function storeScoreRow(
  prisma: PrismaClient,
  args: ScoreRowArgs & {
    score: number | null;
    /**
     * Strain keeps its stamp and its impulse in the strain cache. Its row
     * moves only when the impulse did, the same number or not.
     */
    impulse?: "changed" | "unchanged";
  },
): Promise<ScoreRowOutcome> {
  const where = scoreRowKey(args);
  const measuredAt = scoreMeasuredAt(args.day.key, args.day.tz);
  const existing = await prisma.measurement.findUnique({
    where,
    select: { value: true, deletedAt: true, deletedByPersonAt: true },
  });
  // A score the person deleted stays deleted, whatever its day says now.
  if (existing && deletedByPerson(existing)) {
    await keepScoreRow(prisma, args);
    return "none";
  }
  const live = existing !== null && existing.deletedAt === null;
  const same =
    args.score === null
      ? !live
      : live && existing.value === args.score && args.impulse !== "changed";
  if (same) {
    if (existing && args.impulse !== "unchanged") {
      await prisma.measurement.update({
        where,
        data: { statsComputedAt: args.readAt },
      });
    }
    return args.score === null ? "none" : "unchanged";
  }

  if (args.score === null) {
    await prisma.measurement.update({
      where,
      data: {
        deletedAt: new Date(),
        statsComputedAt: args.readAt,
        syncVersion: { increment: 1 },
      },
    });
  } else {
    await prisma.measurement.upsert({
      where,
      create: {
        userId: args.userId,
        type: args.type,
        source: "COMPUTED",
        value: args.score,
        unit: "score",
        measuredAt,
        externalId: where.userId_type_source_externalId.externalId,
        statsComputedAt: args.readAt,
      },
      update: {
        value: args.score,
        measuredAt,
        ...REVIVED_ROW,
        statsComputedAt: args.readAt,
        syncVersion: { increment: 1 },
      },
    });
  }

  // A score row is a Measurement like any other: the (type, day) rollup
  // bucket and the read caches follow on the same tick. The status notes too,
  // but only for the newest day: a past day that is worked out again never
  // asks a model for anything.
  await afterMeasurementMutation(
    args.userId,
    [{ type: args.type, measuredAt }],
    {
      source: "sync",
      label: "score",
      invalidateStatus:
        args.day.key >= lastFinishedDay(new Date(), args.day.tz),
    },
  );
  return args.score === null ? "removed" : "stored";
}

/** Confirm the stored score of a day as it is: only its stamp moves. */
export async function keepScoreRow(
  prisma: PrismaClient,
  args: ScoreRowArgs,
): Promise<void> {
  await prisma.measurement.updateMany({
    where: scoreRowKey(args).userId_type_source_externalId,
    data: { statsComputedAt: args.readAt },
  });
}

/** The moment a stored score's inputs were read; rows from before 1.51 carry none. */
export function scoreStamp(row: {
  statsComputedAt: Date | null;
  updatedAt: Date;
}): number {
  return (row.statsComputedAt ?? row.updatedAt).getTime();
}

/** How one user's nightly score came out. */
export type ScoreOutcome = "stored" | "insufficient";

/** The tally every score pass returns. */
export interface ScoreBatchResult {
  considered: number;
  stored: number;
  insufficient: number;
  errored: number;
}

/**
 * Run one score pass over a candidate cohort. Each user is scored
 * independently through `persistFn`; a single user's error is recorded and
 * the pass continues (one bad account never blocks the cohort). Emits the
 * pass tally under `actionName`. This is the identical loop the three nightly
 * jobs each carried — only the persist function + the annotate action name
 * differed.
 */
export async function runScoreBatch(
  userIds: string[],
  now: Date,
  persistFn: (userId: string, now: Date) => Promise<{ outcome: ScoreOutcome }>,
  actionName: string,
): Promise<ScoreBatchResult> {
  let stored = 0;
  let insufficient = 0;
  let errored = 0;
  for (const userId of userIds) {
    try {
      const result = await persistFn(userId, now);
      if (result.outcome === "insufficient") insufficient += 1;
      else stored += 1;
    } catch {
      errored += 1;
    }
  }

  annotate({
    action: {
      name: actionName,
      details: { considered: userIds.length, stored, insufficient, errored },
    },
  });

  return { considered: userIds.length, stored, insufficient, errored };
}
