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
import type {
  MeasurementSource,
  MeasurementType,
  PrismaClient,
} from "@/generated/prisma/client";
import { pickCanonicalSourceRows } from "@/lib/analytics/source-priority";
import { pickCumulativeDaySum } from "@/lib/measurements/cumulative-day-sum";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import {
  canonicalWorkoutsInRange,
  readWorkoutsAroundRange,
  WORKOUT_PICK_SELECT,
} from "@/lib/workouts/canonical-read";

import { activityWindowKeys } from "./activity";
import { uniqueSources } from "./shared";
import type { ActivityExerciseInput, ExerciseDay } from "./types";

/** How far back a workout still marks the account as one that trains. */
const EXERCISE_TRACE_DAYS = 90;
const MINUTE_LEAD_DAYS = 14;

const MINUTE_TYPES = [
  "EXERCISE_MINUTES",
  "MODERATE_ACTIVITY_MINUTES",
  "VIGOROUS_ACTIVITY_MINUTES",
] as const satisfies readonly MeasurementType[];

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
  const dayOf = (date: Date) => userDayKey(date, args.timezone);
  const window = activityWindowKeys(args.asOf, args.timezone);
  const [rows, workouts] = await Promise.all([
    args.db.measurement.findMany({
      where: {
        userId: args.userId,
        type: { in: ["ACTIVITY_STEPS", ...MINUTE_TYPES] },
        // Two weeks before the window, so a device minute just before it
        // still marks when the account's training record starts.
        measuredAt: {
          gte: startOfLocalDayKey(
            shiftDateKey(window.startDay, -MINUTE_LEAD_DAYS),
            args.timezone,
          ),
        },
        deletedAt: null,
      },
      orderBy: [{ measuredAt: "asc" }, { id: "asc" }],
      select: {
        type: true,
        value: true,
        unit: true,
        source: true,
        measuredAt: true,
        deviceType: true,
      },
    }),
    args.workouts === false ? null : readWorkouts(args, window.endDay),
  ]);

  // DAY rollups are UTC buckets and have already summed all devices for a
  // source. Neither the user's local-day boundary nor Watch/phone
  // canonicalisation can be recovered from that aggregate, so score parity
  // requires the raw canonical path for every timezone.
  const canonical = pickCanonicalSourceRows(
    rows.filter((row) => row.type === "ACTIVITY_STEPS"),
    "steps",
    args.priority,
    dayOf,
  ).canonicalRows;
  const inWindow = (day: string) =>
    day >= window.startDay && day <= window.endDay;
  return {
    days: pickCumulativeDaySum(canonical, dayOf).map((point) => ({
      day: dayOf(point.date),
      value: point.value,
    })),
    sources: uniqueSources(
      canonical
        .filter((row) => inWindow(dayOf(row.measuredAt)))
        .map((row) => row.source),
    ),
    sourceDays: canonical.map((row) => ({
      day: dayOf(row.measuredAt),
      source: row.source,
    })),
    path: "live",
    exercise: exerciseInput({
      minutes: pickCanonicalSourceRows(
        rows.filter((row) =>
          (MINUTE_TYPES as readonly string[]).includes(row.type),
        ),
        "steps",
        args.priority,
        dayOf,
      ).canonicalRows,
      workouts: workouts ?? [],
      dayOf,
      inWindow,
    }),
  };
}

type WorkoutRow = Awaited<ReturnType<typeof readWorkouts>>[number];

async function readWorkouts(
  args: {
    db: PrismaClient;
    userId: string;
    priority: unknown;
    timezone: string;
  },
  endDay: string,
) {
  const from = startOfLocalDayKey(
    shiftDateKey(endDay, 1 - EXERCISE_TRACE_DAYS),
    args.timezone,
  );
  const to = startOfLocalDayKey(shiftDateKey(endDay, 1), args.timezone);
  const windowed = await readWorkoutsAroundRange({ from, to }, (bounds) =>
    args.db.workout.findMany({
      where: { userId: args.userId, startedAt: bounds },
      select: {
        ...WORKOUT_PICK_SELECT,
        pauseDurationSec: true,
        avgHeartRate: true,
      },
      orderBy: [{ startedAt: "asc" }, { id: "asc" }],
    }),
  );
  return canonicalWorkoutsInRange(windowed, args.priority);
}

/**
 * The exercise part's input, or null when nothing marks the account as one
 * that trains: no device minutes inside the window and no workout in the
 * last `EXERCISE_TRACE_DAYS` days.
 */
function exerciseInput(args: {
  minutes: MinuteRow[];
  workouts: WorkoutRow[];
  dayOf: (date: Date) => string;
  inWindow: (day: string) => boolean;
}): ActivityExerciseInput | null {
  const { dayOf, inWindow } = args;
  const devices = new Map<string, ExerciseDay>();
  for (const row of args.minutes) {
    const day = dayOf(row.measuredAt);
    const slot = devices.get(day) ?? { day, moderate: 0, vigorous: 0 };
    if (row.type === "VIGOROUS_ACTIVITY_MINUTES") slot.vigorous += row.value;
    // Apple does not split its exercise minutes; they count as moderate.
    else slot.moderate += row.value;
    devices.set(day, slot);
  }
  const deviceDays = [...devices.keys()];
  if (args.workouts.length === 0 && !deviceDays.some(inWindow)) return null;
  const workoutDays = args.workouts.map((w) => dayOf(w.startedAt));
  return {
    devices: [...devices.values()].filter((d) => inWindow(d.day)),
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
        .filter((row) => inWindow(dayOf(row.measuredAt)))
        .map((row) => row.source),
      ...args.workouts
        .filter((w) => inWindow(dayOf(w.startedAt)))
        .map((w) => w.source),
    ]),
  };
}
