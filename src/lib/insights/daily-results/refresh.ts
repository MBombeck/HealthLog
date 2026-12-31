/**
 * Keep the stored daily results (strain with its training impulse, stress,
 * readiness) true to the data of their day.
 *
 * One rule for all three: a stored result carries the moment its inputs were
 * read, and a day with a newer input is worked out again. What counts as an
 * input's moment is what the record already keeps:
 *
 *   - a reading: `computed_at` of its DAY rollup, which every write path
 *     refolds, whether the reading is new, corrected or one of several
 *     deleted. A deletion that empties the bucket leaves no rollup, so
 *     tombstones are read beside it;
 *   - a workout: its `updated_at`, and the moment its samples arrived. A
 *     deleted workout leaves nothing, so the delete marks the day
 *     (`markStrainDaysStale`), and an impulse on a day without any workout
 *     is worked out again;
 *   - a mood entry: its `updated_at`, tombstones included;
 *   - for readiness, the strain of the days before, whose load it reads.
 *
 * Only the {@link DAILY_RESULT_WINDOW_DAYS} days up to today are kept true:
 * the span the training load averages over, longer than any history the score
 * pages open on. A change of an older day reaches the days after it only
 * through their baselines, where one day of thirty or sixty does not show, so
 * a baseline alone brings no day up again.
 *
 * Bounded by construction: at most three results for each day of the window,
 * whatever arrived, and reads that never touch a raw reading to decide.
 */
import type { MeasurementType, PrismaClient } from "@/generated/prisma/client";
import {
  persistRecoveryScore,
  RECOVERY_SCORE_EXTERNAL_ID_PREFIX,
} from "@/lib/insights/recovery-score";
import {
  lastFinishedDay,
  scoreDayOf,
  scoreStamp,
  type ScoreRowOutcome,
} from "@/lib/insights/score-row";
import {
  persistStrainScore,
  STRAIN_SCORE_EXTERNAL_ID_PREFIX,
} from "@/lib/insights/strain-score";
import { STALE_STAMP } from "@/lib/insights/strain-stale";
import {
  persistStressScore,
  STRESS_SCORE_EXTERNAL_ID_PREFIX,
} from "@/lib/insights/stress-score";
import { ATL_DAYS, CTL_DAYS } from "@/lib/insights/training-load";
import { MS_PER_DAY } from "@/lib/time-constants";
import { hourInTz, shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import { resolveUserTimezone } from "@/lib/tz/resolver";

import {
  ALL_DAILY_RESULT_INPUTS,
  DAILY_RESULT_INPUTS,
  DAILY_RESULTS,
  type DailyResult,
} from "./inputs";

/** Days kept true to their data, today included. */
export const DAILY_RESULT_WINDOW_DAYS = CTL_DAYS;

/**
 * A write stamps its rows before it commits, so a result read in between has
 * the later stamp and not the data. A stamp this much newer than an input is
 * needed to vouch for it.
 */
const COMMIT_SLACK_MS = 60_000;

/** From this local hour a pulse of today is no longer one of last night's. */
const NIGHT_PULSE_UNTIL_HOUR = 15;

/** The newest input per day, in epoch milliseconds. */
type InputDays = Map<string, number>;

interface DailyResultInputs extends Record<DailyResult, InputDays> {
  /** The days a workout started on. */
  workoutDays: ReadonlySet<string>;
}

function touch(days: InputDays, day: string, at: number): void {
  if (at > (days.get(day) ?? -Infinity)) days.set(day, at);
}

/** The person's days a UTC day bucket overlaps, oldest first. */
export function localDaysOfBucket(bucketStart: Date, tz: string): string[] {
  const last = userDayKey(new Date(bucketStart.getTime() + MS_PER_DAY - 1), tz);
  const days: string[] = [];
  for (
    let day = userDayKey(bucketStart, tz);
    day <= last;
    day = shiftDateKey(day, 1)
  ) {
    days.push(day);
  }
  return days;
}

/**
 * The days that are due, oldest first. A stored day is due when an input is
 * newer than its stamp. A day without a result is due when an input arrived
 * `since` this run was asked for, so a day that has too little for a score is
 * not tried on every run; the newest day is always tried. Pure.
 */
export function dueDays(args: {
  inputs: InputDays;
  /** The stamp of each day that has, or once had, a result. */
  stamps: ReadonlyMap<string, number>;
  since: number;
  from: string;
  newest: string;
}): string[] {
  const due = new Set<string>();
  for (const [day, at] of args.inputs) {
    if (day < args.from || day > args.newest) continue;
    const stamp = args.stamps.get(day);
    if (
      stamp === undefined
        ? day === args.newest || at + COMMIT_SLACK_MS >= args.since
        : at + COMMIT_SLACK_MS > stamp
    ) {
      due.add(day);
    }
  }
  for (const [day, stamp] of args.stamps) {
    if (stamp === STALE_STAMP.getTime() && day >= args.from) due.add(day);
  }
  return [...due].sort();
}

/** Every reading, workout and mood entry of the window, as days with a moment. */
async function readInputDays(
  prisma: PrismaClient,
  userId: string,
  args: { tz: string; from: string; since: Date; today: string; hour: number },
): Promise<DailyResultInputs> {
  const { tz } = args;
  const windowStart = startOfLocalDayKey(args.from, tz);
  // One bucket earlier: it holds the first day's early hours in the east, and
  // the evening the first night began.
  const bucketsFrom = new Date(windowStart.getTime() - 2 * MS_PER_DAY);
  const [buckets, tombstones, workouts, moods] = await Promise.all([
    prisma.measurementRollup.groupBy({
      by: ["type", "bucketStart"],
      where: {
        userId,
        granularity: "DAY",
        type: { in: ALL_DAILY_RESULT_INPUTS },
        bucketStart: { gte: bucketsFrom },
      },
      _max: { computedAt: true },
    }),
    // One row per type and day however many readings went.
    prisma.$queryRaw<{ type: MeasurementType; day: Date; at: Date }[]>`
      SELECT "type"::text AS "type",
             date_trunc('day', "measured_at") AS "day",
             max("deleted_at") AS "at"
        FROM "measurements"
       WHERE "user_id" = ${userId}
         AND "deleted_at" >= ${new Date(args.since.getTime() - COMMIT_SLACK_MS)}
         AND "measured_at" >= ${bucketsFrom}
         AND "type"::text = ANY(${ALL_DAILY_RESULT_INPUTS}::text[])
       GROUP BY 1, 2`,
    prisma.workout.findMany({
      where: { userId, startedAt: { gte: windowStart } },
      select: {
        startedAt: true,
        updatedAt: true,
        samples: { select: { createdAt: true } },
      },
    }),
    prisma.moodEntry.findMany({
      where: { userId, moodLoggedAt: { gte: windowStart } },
      select: { moodLoggedAt: true, updatedAt: true },
    }),
  ]);

  const out = {
    strain: new Map(),
    stress: new Map(),
    readiness: new Map(),
    workoutDays: new Set(workouts.map((w) => userDayKey(w.startedAt, tz))),
  } satisfies DailyResultInputs;
  const reading = (type: MeasurementType, bucketStart: Date, at: number) => {
    const days = localDaysOfBucket(bucketStart, tz);
    for (const result of DAILY_RESULTS) {
      if (!DAILY_RESULT_INPUTS[result].includes(type)) continue;
      for (const day of days) {
        // A pulse of the afternoon says nothing about last night. The day
        // counts it once it is over.
        const awake =
          type === "PULSE" &&
          result === "readiness" &&
          day === args.today &&
          args.hour >= NIGHT_PULSE_UNTIL_HOUR;
        if (!awake) touch(out[result], day, at);
      }
      // A night begins on the evening before its day.
      if (result === "readiness") {
        touch(out.readiness, shiftDateKey(days.at(-1)!, 1), at);
      }
    }
  };
  for (const row of buckets) {
    if (row._max.computedAt) {
      reading(row.type, row.bucketStart, row._max.computedAt.getTime());
    }
  }
  for (const row of tombstones) reading(row.type, row.day, row.at.getTime());
  for (const w of workouts) {
    touch(
      out.strain,
      userDayKey(w.startedAt, tz),
      Math.max(w.updatedAt.getTime(), w.samples?.createdAt.getTime() ?? 0),
    );
  }
  for (const m of moods) {
    touch(out.readiness, userDayKey(m.moodLoggedAt, tz), m.updatedAt.getTime());
  }
  return out;
}

const PREFIX: Record<DailyResult, string> = {
  strain: STRAIN_SCORE_EXTERNAL_ID_PREFIX,
  stress: STRESS_SCORE_EXTERNAL_ID_PREFIX,
  readiness: RECOVERY_SCORE_EXTERNAL_ID_PREFIX,
};

const SCORE_TYPE = {
  strain: "STRAIN_SCORE",
  stress: "STRESS_SCORE",
  readiness: "RECOVERY_SCORE",
} as const satisfies Record<DailyResult, MeasurementType>;

/** The stamps of the stored results, by the day each one describes. */
async function readStamps(
  prisma: PrismaClient,
  userId: string,
  result: DailyResult,
  from: string,
  workoutDays: ReadonlySet<string>,
): Promise<Map<string, number>> {
  const prefix = PREFIX[result];
  const rows = await prisma.measurement.findMany({
    where: {
      userId,
      source: "COMPUTED",
      type: SCORE_TYPE[result],
      externalId: { startsWith: prefix },
      measuredAt: { gte: new Date(Date.parse(from) - 2 * MS_PER_DAY) },
    },
    select: { externalId: true, statsComputedAt: true, updatedAt: true },
  });
  const stamps = new Map(
    rows.map((row) => {
      const key = row.externalId!.slice(prefix.length);
      // Readiness is filed under the day before its wake day.
      const day = result === "readiness" ? shiftDateKey(key, 1) : key;
      return [day, scoreStamp(row)] as const;
    }),
  );
  if (result !== "strain") return stamps;
  // Strain keeps its stamp with the impulse; its row says when that changed.
  const cache = await prisma.strainTrimpCache.findMany({
    where: { userId, day: { gte: from } },
    select: { day: true, updatedAt: true, dayTrimp: true },
  });
  for (const row of cache) {
    // An impulse without a workout: the session was moved to another day.
    const orphaned = row.dayTrimp > 0 && !workoutDays.has(row.day);
    stamps.set(row.day, (orphaned ? STALE_STAMP : row.updatedAt).getTime());
  }
  return stamps;
}

/** The strain of a day weighs on the readiness of the days its fatigue lasts. */
async function addStrainChanges(
  prisma: PrismaClient,
  userId: string,
  from: string,
  readiness: InputDays,
): Promise<void> {
  const rows = await prisma.measurement.findMany({
    where: {
      userId,
      type: "STRAIN_SCORE",
      source: "COMPUTED",
      externalId: { startsWith: STRAIN_SCORE_EXTERNAL_ID_PREFIX },
      measuredAt: {
        gte: new Date(Date.parse(from) - (ATL_DAYS + 1) * MS_PER_DAY),
      },
    },
    select: { externalId: true, statsComputedAt: true, updatedAt: true },
  });
  for (const row of rows) {
    const day = row.externalId!.slice(STRAIN_SCORE_EXTERNAL_ID_PREFIX.length);
    // Written by this very pass, so there is no commit to allow for.
    const at = scoreStamp(row) - COMMIT_SLACK_MS;
    for (let ahead = 1; ahead <= ATL_DAYS; ahead += 1) {
      const affected = shiftDateKey(day, ahead);
      // A load alone makes no readiness: the day has a night of its own.
      if (readiness.has(affected)) touch(readiness, affected, at);
    }
  }
}

export interface DailyRefreshResult {
  /** Days worked out, by what came of them. */
  outcomes: Record<ScoreRowOutcome, number>;
  /** The run reached its budget with days left; run again. */
  stopped: boolean;
}

/** Work out every stored daily result of one person whose data moved on. */
export async function refreshDailyResults(
  prisma: PrismaClient,
  userId: string,
  opts: {
    /** Inputs that arrived from here on may make a first result. */
    since: Date;
    now?: Date;
    results?: readonly DailyResult[];
    shouldStop?: () => boolean;
  },
): Promise<DailyRefreshResult> {
  const now = opts.now ?? new Date();
  const tz = await resolveUserTimezone(userId);
  const today = userDayKey(now, tz);
  const finished = lastFinishedDay(now, tz);
  const from = shiftDateKey(today, -DAILY_RESULT_WINDOW_DAYS);
  const inputs = await readInputDays(prisma, userId, {
    tz,
    from,
    since: opts.since,
    today,
    hour: hourInTz(now, tz),
  });
  const outcomes = { stored: 0, unchanged: 0, removed: 0, none: 0 };

  for (const result of DAILY_RESULTS) {
    if (opts.results && !opts.results.includes(result)) continue;
    if (result === "readiness") {
      await addStrainChanges(prisma, userId, from, inputs.readiness);
    }
    const days = dueDays({
      inputs: inputs[result],
      stamps: await readStamps(
        prisma,
        userId,
        result,
        from,
        inputs.workoutDays,
      ),
      since: opts.since.getTime(),
      from,
      newest: result === "readiness" ? today : finished,
    });
    for (const day of days) {
      if (opts.shouldStop?.()) return { outcomes, stopped: true };
      const { outcome } =
        result === "readiness"
          ? await persistRecoveryScore(prisma, userId, day, tz, now)
          : result === "strain"
            ? await persistStrainScore(prisma, userId, scoreDayOf(day, tz))
            : await persistStressScore(prisma, userId, scoreDayOf(day, tz));
      outcomes[outcome] += 1;
    }
  }
  return { outcomes, stopped: false };
}
