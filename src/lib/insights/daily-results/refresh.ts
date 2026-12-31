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
 *     (`markStrainDaysStale`). A workout whose day moved (another zone, a
 *     corrected start) makes its new day due, and its impulse leaves the old
 *     one once the new day has it. A row names the zone its day was read in
 *     (`time_zone`), so the workouts the old day held are known;
 *   - a mood entry: its `updated_at`, tombstones included;
 *   - for readiness, the strain of the days before, whose load it reads.
 *
 * Only the {@link DAILY_RESULT_WINDOW_DAYS} days up to today are kept true:
 * the span the training load averages over, longer than any history the score
 * pages open on. A change of an older day reaches the days after it only
 * through their baselines, where one day of thirty or sixty does not show, so
 * a baseline alone brings no day up again.
 *
 * What cannot be worked out any more is kept: see `score-row.ts`. A day that
 * fails is logged and stays due, and the days after it go on.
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
  COMMIT_SLACK_MS,
  lastFinishedDay,
  scoreDayOf,
  scoreStamp,
  type ScoreRowOutcome,
} from "@/lib/insights/score-row";
import { persistStrainScore } from "@/lib/insights/strain-persist";
import { STRAIN_SCORE_EXTERNAL_ID_PREFIX } from "@/lib/insights/strain-score";
import {
  filedZone,
  isMark,
  LOOK_AGAIN_STAMP,
  STALE_STAMP,
} from "@/lib/insights/strain-stale";
import {
  persistStressScore,
  STRESS_SCORE_EXTERNAL_ID_PREFIX,
} from "@/lib/insights/stress-score";
import { noteDailyResultInputs } from "@/lib/jobs/daily-results-queue";
import { ATL_DAYS, CTL_DAYS } from "@/lib/insights/training-load";
import { describeError } from "@/lib/logging/describe-error";
import { retryLostRace } from "@/lib/medications/scheduling/slot-lock";
import { MS_PER_DAY } from "@/lib/time-constants";
import { hourInTz, shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import { resolveStoredTimezone } from "@/lib/tz/resolver";

import {
  ALL_DAILY_RESULT_INPUTS,
  DAILY_RESULT_INPUTS,
  DAILY_RESULTS,
  type DailyResult,
} from "./inputs";

/** Days kept true to their data, today included. */
export const DAILY_RESULT_WINDOW_DAYS = CTL_DAYS;

/** From this local hour a pulse of today is no longer one of last night's. */
const NIGHT_PULSE_UNTIL_HOUR = 15;

/** The newest input per day, in epoch milliseconds. */
type InputDays = Map<string, number>;

interface DailyResultInputs extends Record<DailyResult, InputDays> {
  workouts: readonly WorkoutDay[];
}

interface WorkoutDay {
  day: string;
  startedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  hasSeries: boolean;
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
    if (isMark(stamp) && day >= args.from && day <= args.newest) due.add(day);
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
        createdAt: true,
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
    workouts: workouts.map((w) => ({
      day: userDayKey(w.startedAt, tz),
      startedAt: w.startedAt,
      createdAt: w.createdAt,
      updatedAt: w.updatedAt,
      hasSeries: w.samples !== null,
    })),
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
  tz: string,
  workouts: readonly WorkoutDay[],
): Promise<{
  stamps: Map<string, number>;
  orphans: Orphan[];
  moves: Map<string, Set<string>>;
}> {
  const prefix = PREFIX[result];
  const rows = await prisma.measurement.findMany({
    where: {
      userId,
      source: "COMPUTED",
      type: SCORE_TYPE[result],
      externalId: { startsWith: prefix },
      measuredAt: { gte: new Date(Date.parse(from) - 2 * MS_PER_DAY) },
    },
    select: {
      externalId: true,
      timeZone: true,
      statsComputedAt: true,
      updatedAt: true,
    },
  });
  const stamps = new Map(
    rows.map((row) => {
      const key = row.externalId!.slice(prefix.length);
      // Readiness is filed under the day before its wake day.
      const day = result === "readiness" ? shiftDateKey(key, 1) : key;
      return [day, scoreStamp(row)] as const;
    }),
  );
  const moves = new Map<string, Set<string>>();
  if (result !== "strain") return { stamps, orphans: [], moves };
  // Strain keeps its stamp with the impulse; its row says when that changed,
  // or that the day is marked. A row from before 1.51 has no stamp at all: it
  // was keyed by the UTC day, so every one is read again once.
  const again = new Set(
    rows
      .filter((row) => row.statsComputedAt === null)
      .map((row) => row.externalId!.slice(prefix.length)),
  );
  const cache = await prisma.strainTrimpCache.findMany({
    where: { userId, day: { gte: from } },
    select: { day: true, updatedAt: true, dayTrimp: true },
  });
  const impulses = new Set<string>();
  for (const row of cache) {
    if (row.dayTrimp > 0) impulses.add(row.day);
    if (!isMark(stamps.get(row.day) ?? Infinity)) {
      stamps.set(row.day, row.updatedAt.getTime());
    }
  }
  for (const day of again) stamps.set(day, LOOK_AGAIN_STAMP.getTime());
  const days = new Set(workouts.map((w) => w.day));
  // A series that gave its day no impulse was never counted there.
  for (const w of workouts) {
    const stamp = stamps.get(w.day);
    if (w.hasSeries && !impulses.has(w.day) && !isMark(stamp ?? Infinity)) {
      stamps.set(w.day, LOOK_AGAIN_STAMP.getTime());
    }
  }
  // A day filed under another zone gives up the workouts that zone put there.
  for (const row of rows) {
    const day = row.externalId!.slice(prefix.length);
    const zone = filedZone(row);
    if (zone === tz || !impulses.has(day)) continue;
    if (stamps.get(day) === STALE_STAMP.getTime()) continue;
    for (const w of workouts) {
      if (w.day === day || userDayKey(w.startedAt, zone) !== day) continue;
      moves.set(day, (moves.get(day) ?? new Set()).add(w.day));
      if (!stamps.has(w.day)) stamps.set(w.day, LOOK_AGAIN_STAMP.getTime());
    }
  }
  // An impulse without a workout waits for the day its workout went to.
  const orphans: Orphan[] = [];
  for (const row of cache) {
    if (!impulses.has(row.day) || days.has(row.day)) continue;
    if (stamps.get(row.day) === STALE_STAMP.getTime()) continue;
    stamps.set(row.day, Infinity);
    orphans.push({ day: row.day, at: row.updatedAt });
  }
  return { stamps, orphans, moves };
}

/** A stored impulse on a day that holds no workout. */
interface Orphan {
  day: string;
  at: Date;
}

/**
 * The days that a workout has left for one that counts it now: the days of
 * `moves` whose every destination has been read in the person's zone, and the
 * orphans with a workout whose start was corrected since, on a day that has
 * its impulse. An impulse whose workout is nowhere stays: nothing says the
 * person took it away.
 */
async function movedAway(
  prisma: PrismaClient,
  userId: string,
  args: {
    tz: string;
    from: string;
    finished: string;
    orphans: readonly Orphan[];
    moves: ReadonlyMap<string, ReadonlySet<string>>;
    /** The days this pass has asked about already. */
    asked: ReadonlySet<string>;
    /** What became of the days worked out in this pass. */
    done: ReadonlyMap<string, ScoreRowOutcome | "failed">;
    workouts: readonly WorkoutDay[];
  },
): Promise<{ day: string; moved: "start" | "zone" }[]> {
  const { tz, asked, done, moves, workouts } = args;
  // A day that came out lower by itself is read in the new zone already.
  const open = [...moves].filter(
    ([day]) => !asked.has(day) && (done.get(day) ?? "kept") === "kept",
  );
  const orphans = args.orphans.filter(({ day }) => !asked.has(day));
  if (open.length === 0 && orphans.length === 0) return [];
  const [rows, cache] = await Promise.all([
    prisma.measurement.findMany({
      where: {
        userId,
        type: "STRAIN_SCORE",
        source: "COMPUTED",
        externalId: {
          in: open.flatMap(([, to]) =>
            [...to].map((day) => `${STRAIN_SCORE_EXTERNAL_ID_PREFIX}${day}`),
          ),
        },
      },
      select: { externalId: true, timeZone: true },
    }),
    prisma.strainTrimpCache.findMany({
      where: {
        userId,
        day: { in: [...new Set(workouts.map((w) => w.day))] },
        dayTrimp: { gt: 0 },
      },
      select: { day: true },
    }),
  ]);
  const elsewhere = new Set(
    rows
      .filter((row) => filedZone(row) !== tz)
      .map((row) =>
        row.externalId!.slice(STRAIN_SCORE_EXTERNAL_ID_PREFIX.length),
      ),
  );
  const read = (day: string) =>
    day >= args.from &&
    day <= args.finished &&
    done.get(day) !== "failed" &&
    !elsewhere.has(day);
  const counted = new Set(cache.map((row) => row.day));
  return [
    ...open
      .filter(([, to]) => [...to].every(read))
      .map(([day]) => ({ day, moved: "zone" as const })),
    ...orphans
      .filter(
        ({ day, at }) =>
          !moves.has(day) &&
          workouts.some(
            (w) => counted.has(w.day) && w.createdAt < at && w.updatedAt > at,
          ),
      )
      .map(({ day }) => ({ day, moved: "start" as const })),
  ];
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

/**
 * The last day whose strain is stored without the impulse behind it, or null.
 * The readiness of the days a training load reaches back over it was blended
 * with a load that is not there any more.
 */
async function lastLostImpulse(
  prisma: PrismaClient,
  userId: string,
  from: string,
): Promise<string | null> {
  const [row] = await prisma.$queryRaw<{ day: string | null }[]>`
    SELECT max(split_part(m."external_id", ':', 2)) AS "day"
      FROM "measurements" m
     WHERE m."user_id" = ${userId}
       AND m."type" = 'STRAIN_SCORE'::measurement_type
       AND m."source" = 'COMPUTED'
       AND m."deleted_at" IS NULL
       AND m."measured_at" >= ${new Date(Date.parse(from) - CTL_DAYS * MS_PER_DAY)}
       AND NOT EXISTS (
         SELECT 1 FROM "strain_trimp_cache" c
          WHERE c."user_id" = m."user_id"
            AND c."day" = split_part(m."external_id", ':', 2))`;
  return row?.day ?? null;
}

export interface DailyRefreshResult {
  /** Days worked out, by what came of them. */
  outcomes: Record<ScoreRowOutcome, number>;
  /** Days that threw. They stay due. */
  failed: number;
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
    /** How many days back; the whole window unless a pass is in a hurry. */
    windowDays?: number;
    shouldStop?: () => boolean;
  },
): Promise<DailyRefreshResult> {
  const asRead = await readProfile(prisma, userId);
  const result = await refreshOnProfile(prisma, userId, asRead.tz, opts);
  // A change in the middle marked days that this pass has written over since.
  if ((await readProfile(prisma, userId)).key !== asRead.key) {
    await reconsiderDailyResults(prisma, userId, opts.now);
  }
  return result;
}

/**
 * The zone the days are cut in, with a key of all a profile change has the
 * results read again for. From the database and not from the zone cache, which
 * another process does not clear and which answers a failed read with the
 * server's zone.
 */
async function readProfile(
  prisma: PrismaClient,
  userId: string,
): Promise<{ tz: string; key: string }> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { timezone: true, dateOfBirth: true, gender: true },
  });
  return {
    tz: await resolveStoredTimezone(user?.timezone),
    key: JSON.stringify(user),
  };
}

async function refreshOnProfile(
  prisma: PrismaClient,
  userId: string,
  tz: string,
  opts: Parameters<typeof refreshDailyResults>[2],
): Promise<DailyRefreshResult> {
  const now = opts.now ?? new Date();
  const today = userDayKey(now, tz);
  const finished = lastFinishedDay(now, tz);
  const from = shiftDateKey(
    today,
    -(opts.windowDays ?? DAILY_RESULT_WINDOW_DAYS),
  );
  const inputs = await readInputDays(prisma, userId, {
    tz,
    from,
    since: opts.since,
    today,
    hour: hourInTz(now, tz),
  });
  const outcomes = { stored: 0, unchanged: 0, removed: 0, kept: 0, none: 0 };
  let failed = 0;
  /** What became of each day of the result being worked out. */
  const done = new Map<string, ScoreRowOutcome | "failed">();
  const work = async (
    result: DailyResult,
    day: string,
    persist: () => Promise<{ outcome: ScoreRowOutcome }>,
  ) => {
    try {
      // Again when another writer got in its way: two passes over one person
      // met on a row neither had yet, or a deletion marked the same day.
      const { outcome } = await retryLostRace(persist);
      outcomes[outcome] += 1;
      done.set(day, outcome);
    } catch (err) {
      failed += 1;
      done.set(day, "failed");
      console.warn(
        `[daily-results] ${result} of ${day} failed:`,
        describeError(err),
      );
    }
  };

  for (const result of DAILY_RESULTS) {
    if (opts.results && !opts.results.includes(result)) continue;
    if (result === "readiness") {
      await addStrainChanges(prisma, userId, from, inputs.readiness);
    }
    const lost =
      result === "readiness"
        ? await lastLostImpulse(prisma, userId, from)
        : null;
    done.clear();
    const { stamps, orphans, moves } = await readStamps(
      prisma,
      userId,
      result,
      from,
      tz,
      inputs.workouts,
    );
    const days = dueDays({
      inputs: inputs[result],
      stamps,
      since: opts.since.getTime(),
      from,
      newest: result === "readiness" ? today : finished,
    });
    for (const day of days) {
      if (opts.shouldStop?.()) return { outcomes, failed, stopped: true };
      await work(result, day, () =>
        result === "readiness"
          ? persistRecoveryScore(prisma, userId, day, tz, now, {
              loadLost: lost !== null && day <= shiftDateKey(lost, CTL_DAYS),
            })
          : result === "strain"
            ? persistStrainScore(prisma, userId, scoreDayOf(day, tz))
            : persistStressScore(prisma, userId, scoreDayOf(day, tz)),
      );
    }
    // Again until nothing moves: where every evening workout goes a day
    // back, each day waits for the one before it.
    const asked = new Set<string>();
    for (;;) {
      const moved = await movedAway(prisma, userId, {
        tz,
        from,
        finished,
        orphans,
        moves,
        asked,
        done,
        workouts: inputs.workouts,
      });
      if (moved.length === 0) break;
      for (const { day, moved: how } of moved) {
        if (opts.shouldStop?.()) return { outcomes, failed, stopped: true };
        asked.add(day);
        await work(result, day, () =>
          persistStrainScore(prisma, userId, scoreDayOf(day, tz), {
            moved: how,
          }),
        );
      }
    }
  }
  return { outcomes, failed, stopped: false };
}

/**
 * The person's zone, age or sex changed: every stored result of the window is
 * to be read again. Marks them and asks for the pass.
 */
export async function reconsiderDailyResults(
  prisma: PrismaClient,
  userId: string,
  now = new Date(),
): Promise<void> {
  const from = now.getTime() - (DAILY_RESULT_WINDOW_DAYS + 2) * MS_PER_DAY;
  await prisma.measurement.updateMany({
    where: {
      userId,
      type: { in: Object.values(SCORE_TYPE) },
      source: "COMPUTED",
      measuredAt: { gte: new Date(from) },
      // A deleted workout's mark says more than this one.
      OR: [
        { statsComputedAt: null },
        { statsComputedAt: { gt: LOOK_AGAIN_STAMP } },
      ],
    },
    data: { statsComputedAt: LOOK_AGAIN_STAMP },
  });
  noteDailyResultInputs(userId);
}
