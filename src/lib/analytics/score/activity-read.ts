/**
 * The activity pillar's read: steps per local day, and since 1.51 the
 * exercise part's inputs beside them.
 *
 * Every source choice goes through a ladder the person already set. Steps
 * and the device exercise minutes both follow the `steps` ladder, one source
 * per day, so Apple's exercise minutes and Garmin's or Withings' moderate
 * and vigorous minutes are never mixed on one day. Workouts follow the
 * canonical workout read, the same collapse the list and the calendar use.
 */
import {
  Prisma,
  type MeasurementSource,
  type MeasurementType,
  type PrismaClient,
} from "@/generated/prisma/client";
import { pickCanonicalSourceRows } from "@/lib/analytics/source-priority";
import {
  keepOneExternalWriterPerHour,
  pickCumulativeDaySum,
} from "@/lib/measurements/cumulative-day-sum";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { readingDayKeyIn } from "@/lib/tz/reading-zone";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import { WORKOUT_DUPLICATE_WINDOW_MS } from "@/lib/measurements/pick-canonical-workout-rows";
import {
  canonicalWorkoutsInRange,
  readWorkoutsAroundRange,
  WORKOUT_PICK_SELECT,
  type CanonicalReadRow,
} from "@/lib/workouts/canonical-read";

import { activityWindowKeys } from "./activity";
import {
  canonicalDeviceMinuteRows,
  DEVICE_EXERCISE_MINUTE_TYPES,
  deviceExerciseDays,
} from "./device-exercise-minutes";
import { uniqueSources } from "./shared";
import type { ActivityExerciseInput, ExerciseDay } from "./types";

/** How far back a workout still marks the account as one that trains. */
const EXERCISE_TRACE_DAYS = 90;
const MINUTE_LEAD_DAYS = 14;

export interface ActivityRead {
  days: Array<{ day: string; value: number }>;
  sources: string[];
  sourceDays: Array<{ day: string; source: string }>;
  path: "rollup" | "live";
  /** Null when the account has no training source. */
  exercise?: ActivityExerciseInput | null;
}

export const EMPTY_ACTIVITY_READ: ActivityRead = {
  days: [],
  sources: [],
  sourceDays: [],
  path: "live",
  exercise: null,
};

interface MinuteRow {
  type: MeasurementType;
  value: number;
  source: MeasurementSource;
  measuredAt: Date;
  deviceType: string | null;
  ingestTokenId: string | null;
  externalId: string | null;
  timeZone: string | null;
}

export async function readActivityDays(args: {
  db: PrismaClient;
  userId: string;
  priority: unknown;
  timezone: string;
  asOf: Date;
  /** The workouts module; off leaves workouts out of the exercise part. */
  workouts?: boolean;
}): Promise<ActivityRead> {
  // A reading counts on the local day of its own zone, a workout on the
  // profile's.
  const dayOf = readingDayKeyIn(args.timezone);
  const window = activityWindowKeys(args.asOf, args.timezone);
  const read = await readActivityRows(args, window);
  const workouts = read.workouts;
  // Two bridges sending one day's steps keep one of them (#1940), the pick
  // the SQL day readers and the rollup tier make.
  const rows = keepOneExternalWriterPerHour(read.rows, dayOf);

  // DAY rollups are UTC buckets and have already summed all devices for a
  // source. Neither the user's local-day boundary nor Watch/phone
  // canonicalisation can be recovered from that aggregate, so score parity
  // requires the raw canonical path for every timezone.
  const picked = pickCanonicalSourceRows(
    rows.filter((row) => row.type === "ACTIVITY_STEPS"),
    "steps",
    args.priority,
    dayOf,
  ).canonicalRows;
  // The window ends yesterday on the profile's clock. After a flight west
  // that day may still run where its source counts it: a part of a total,
  // left out of the average as the tile does. Exercise minutes are added up,
  // so they keep the day.
  const running = new Set(
    picked
      .map((row) => ({
        day: dayOf(row.measuredAt, row),
        today: dayOf(args.asOf, row),
      }))
      .filter(({ day, today }) => day === today)
      .map(({ day }) => day),
  );
  const canonical = picked.filter(
    (row) => !running.has(dayOf(row.measuredAt, row)),
  );
  const inWindow = (day: string) =>
    day >= window.startDay && day <= window.endDay;
  return {
    days: pickCumulativeDaySum(canonical, dayOf).map(({ day, value }) => ({
      day,
      value,
    })),
    sources: uniqueSources(
      canonical
        .filter((row) => inWindow(dayOf(row.measuredAt, row)))
        .map((row) => row.source),
    ),
    sourceDays: canonical.map((row) => ({
      day: dayOf(row.measuredAt, row),
      source: row.source,
    })),
    path: "live",
    exercise: exerciseInput({
      minutes: canonicalDeviceMinuteRows(rows, args.priority, dayOf),
      workouts: workouts ?? [],
      dayOf,
      timezone: args.timezone,
      inWindow,
    }),
  };
}

type WorkoutRow = CanonicalReadRow & {
  durationSec: number;
  pauseDurationSec: number | null;
  avgHeartRate: number | null;
};

interface UnionRow {
  kind: "m" | "w";
  id: string;
  type: MeasurementType | null;
  value: number | null;
  source: MeasurementSource;
  at: Date;
  deviceType: string | null;
  ingestTokenId: string | null;
  externalId: string | null;
  timeZone: string | null;
  sportType: string | null;
  durationSec: number | null;
  pauseDurationSec: number | null;
  avgHeartRate: number | null;
}

const WORKOUT_COLUMNS = {
  ...WORKOUT_PICK_SELECT,
  pauseDurationSec: true,
  avgHeartRate: true,
} as const;

/**
 * Steps, the device's exercise minutes and the workouts the exercise part
 * reads, in ONE statement: the measurement rows and the workout rows of the
 * canonical read's first bound, side by side under a `kind` column. The
 * pillar added a part, not a round trip, so the score routes keep their
 * statement budgets (`query-budget-hot-routes.test.ts`). Only when the
 * canonical read has to reach further back for a cluster anchor (a workout
 * a few minutes after the 90-day edge) does it read again.
 */
async function readActivityRows(
  args: {
    db: PrismaClient;
    userId: string;
    priority: unknown;
    timezone: string;
    workouts?: boolean;
  },
  window: { startDay: string; endDay: string },
): Promise<{ rows: MinuteRow[]; workouts: WorkoutRow[] }> {
  // Two weeks before the window, so a device minute just before it still
  // marks when the account's training record starts.
  const since = startOfLocalDayKey(
    shiftDateKey(window.startDay, -MINUTE_LEAD_DAYS),
    args.timezone,
  );
  const from = startOfLocalDayKey(
    shiftDateKey(window.endDay, 1 - EXERCISE_TRACE_DAYS),
    args.timezone,
  );
  const to = startOfLocalDayKey(shiftDateKey(window.endDay, 1), args.timezone);
  // The canonical read's first bound: one duplicate window either side.
  const first = {
    gte: new Date(from.getTime() - WORKOUT_DUPLICATE_WINDOW_MS),
    lt: new Date(to.getTime() + WORKOUT_DUPLICATE_WINDOW_MS),
  };
  const withWorkouts = args.workouts !== false;
  const types = Prisma.join(
    ["ACTIVITY_STEPS", ...DEVICE_EXERCISE_MINUTE_TYPES].map(
      (t) => Prisma.sql`${t}::measurement_type`,
    ),
  );
  const union = await args.db.$queryRaw<UnionRow[]>`
    SELECT 'm' AS kind, m.id, m.type::text AS type, m.value,
           m.source::text AS source, m.measured_at AS at,
           m.device_type AS "deviceType", m.ingest_token_id AS "ingestTokenId",
           m.external_id AS "externalId", m.time_zone AS "timeZone",
           NULL::text AS "sportType",
           NULL::int AS "durationSec", NULL::int AS "pauseDurationSec",
           NULL::int AS "avgHeartRate"
      FROM measurements m
     WHERE m.user_id = ${args.userId}
       AND m.type IN (${types})
       AND m.measured_at >= ${since}
       AND m.deleted_at IS NULL
    UNION ALL
    SELECT 'w', w.id, NULL, NULL, w.source::text, w.started_at, NULL, NULL, NULL, NULL,
           w.sport_type, w.duration_sec, w.pause_duration_sec, w.avg_heart_rate
      FROM workouts w
     WHERE ${withWorkouts}
       AND w.user_id = ${args.userId}
       AND w.started_at >= ${first.gte}
       AND w.started_at < ${first.lt}
     ORDER BY at ASC, id ASC`;

  const rows: MinuteRow[] = [];
  const prefetched: WorkoutRow[] = [];
  for (const row of union) {
    if (row.kind === "m") {
      rows.push({
        type: row.type!,
        value: Number(row.value),
        source: row.source,
        measuredAt: row.at,
        deviceType: row.deviceType,
        ingestTokenId: row.ingestTokenId,
        externalId: row.externalId,
        timeZone: row.timeZone,
      });
    } else {
      prefetched.push({
        id: row.id,
        source: row.source,
        sportType: row.sportType!,
        startedAt: row.at,
        durationSec: Number(row.durationSec),
        pauseDurationSec: row.pauseDurationSec,
        avgHeartRate: row.avgHeartRate,
      });
    }
  }
  if (!withWorkouts) return { rows, workouts: [] };

  let served = false;
  const windowed = await readWorkoutsAroundRange(
    { from, to },
    async (bounds): Promise<WorkoutRow[]> => {
      // The first bound is the one the union above already read.
      if (!served) {
        served = true;
        return prefetched;
      }
      return args.db.workout.findMany({
        where: { userId: args.userId, startedAt: bounds },
        select: WORKOUT_COLUMNS,
        orderBy: [{ startedAt: "asc" }, { id: "asc" }],
      });
    },
  );
  return { rows, workouts: canonicalWorkoutsInRange(windowed, args.priority) };
}

/**
 * The exercise part's input, or null when nothing marks the account as one
 * that trains: no device minutes inside the window and no workout in the
 * last `EXERCISE_TRACE_DAYS` days.
 */
function exerciseInput(args: {
  minutes: MinuteRow[];
  workouts: WorkoutRow[];
  dayOf: (date: Date, row: MinuteRow) => string;
  timezone: string;
  inWindow: (day: string) => boolean;
}): ActivityExerciseInput | null {
  const { dayOf, timezone, inWindow } = args;
  const devices: ExerciseDay[] = deviceExerciseDays(args.minutes, dayOf);
  const deviceDays = devices.map((d) => d.day);
  if (args.workouts.length === 0 && !deviceDays.some(inWindow)) return null;
  const workoutDays = args.workouts.map((w) =>
    userDayKey(w.startedAt, timezone),
  );
  return {
    devices: devices.filter((d) => inWindow(d.day)),
    workouts: args.workouts.map((w) => ({
      sportType: w.sportType,
      startedAt: w.startedAt,
      durationSec: w.durationSec,
      pauseDurationSec: w.pauseDurationSec,
      avgHeartRate: w.avgHeartRate,
    })),
    earliestDay: [...deviceDays, ...workoutDays].sort()[0]!,
    sources: uniqueSources([
      ...args.minutes
        .filter((row) => inWindow(dayOf(row.measuredAt, row)))
        .map((row) => row.source),
      ...args.workouts
        .filter((w) => inWindow(userDayKey(w.startedAt, timezone)))
        .map((w) => w.source),
    ]),
  };
}
