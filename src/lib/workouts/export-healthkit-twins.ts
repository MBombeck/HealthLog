/**
 * One Apple Health workout, one row: the export copy of a session folds into
 * the row the iPhone app wrote for it (#1414).
 *
 * The app keys a workout on its HealthKit UUID. An `export.xml` carries no
 * UUID, so the export importer keys the same workout on its activity type and
 * its start and end (`workoutExternalId`, `workout:…`; `sample:…` before
 * #1414), and both rows were stored. The reads already counted the pair once
 * (`workoutSessionKey` in the canonical pick); since this module the writes
 * keep one row as well:
 *
 *   - an export workout whose session the app already stored fills what that
 *     row leaves empty and is not stored itself (the export importer);
 *   - a HealthKit workout whose session an export already stored takes the
 *     export row's data and the export row goes (the workout batch route);
 *   - a backup written before this folds the same way on restore
 *     (`workouts-backup.ts`), and migration 0562 folded the pairs already
 *     stored.
 *
 * "The same session" is `workoutSessionKey`, the rule the reads apply, with
 * the sport read for what it is: an export workout names its HealthKit type,
 * while a build of the app that sends no type files some activities under a
 * sport of its own (`iphone-app-sport.ts`), so the app's `other` and the
 * export's squash of one start and one duration are one session. The HealthKit UUID stays the identity, because the phone
 * reports a deletion by that UUID. What a fold keeps: every column of the
 * HealthKit row it states; a column it leaves empty from the oldest copy that
 * states it (`FOLDED_WORKOUT_COLUMNS`); a GPS track, a heart-rate series and
 * a workout insight from the oldest copy that has one when the HealthKit row
 * has none; personal records that named a copy name the HealthKit row; and,
 * where the app sent no type, the copy's type and the sport it stands for.
 * The rest of the export's `metadata` (its source name and units) is
 * provenance of the copy and nothing reads it, so it goes with the copy.
 */
import {
  Prisma,
  type MeasurementSource,
  type PrismaClient,
} from "@/generated/prisma/client";
import { resolveHkWorkoutSportType } from "@/lib/measurements/hk-workout-activity-type-map";
import { workoutSessionKey } from "@/lib/measurements/pick-canonical-workout-rows";

import {
  GUESSED_SPORT_KEY,
  hkActivityTypeOf,
  iphoneAppSports,
  isGuessedSport,
  sentSport,
  type SportRow,
} from "./iphone-app-sport";

/** Whether an Apple Health workout key is one the export importer wrote. */
export function isAppleHealthExportKey(
  externalId: string | null | undefined,
): boolean {
  return (
    typeof externalId === "string" &&
    (externalId.startsWith("workout:") || externalId.startsWith("sample:"))
  );
}

/** A workout the iPhone app wrote: Apple Health, keyed on a HealthKit UUID. */
export function isHealthKitWorkout(row: {
  source: string;
  externalId?: string | null;
}): boolean {
  return (
    row.source === "APPLE_HEALTH" &&
    typeof row.externalId === "string" &&
    row.externalId.length > 0 &&
    !isAppleHealthExportKey(row.externalId)
  );
}

/** A workout an Apple Health export wrote. */
export function isExportWorkout(row: {
  source: string;
  externalId?: string | null;
}): boolean {
  return (
    row.source === "APPLE_HEALTH" && isAppleHealthExportKey(row.externalId)
  );
}

/** The columns the kept row fills from a copy where it states nothing. */
export const FOLDED_WORKOUT_COLUMNS = [
  "totalEnergyKcal",
  "totalDistanceM",
  "avgHeartRate",
  "minHeartRate",
  "maxHeartRate",
  "stepCount",
  "elevationM",
  "pauseDurationSec",
  "externalSourceVersion",
] as const;

export type FoldedWorkoutValues = {
  totalEnergyKcal?: number | null;
  totalDistanceM?: number | null;
  avgHeartRate?: number | null;
  minHeartRate?: number | null;
  maxHeartRate?: number | null;
  stepCount?: number | null;
  elevationM?: number | null;
  pauseDurationSec?: number | null;
  externalSourceVersion?: string | null;
};

/**
 * What the kept row takes from its copies, oldest copy first: each folded
 * column it leaves empty, from the first copy that states it. Only the
 * columns that change. Pure; the importer, the batch route, the restore and
 * (in SQL) migration 0562 apply the same rule.
 */
export function foldedWorkoutValues(
  kept: FoldedWorkoutValues,
  copies: readonly FoldedWorkoutValues[],
): FoldedWorkoutValues {
  const out: Record<string, number | string> = {};
  for (const column of FOLDED_WORKOUT_COLUMNS) {
    if (kept[column] !== null && kept[column] !== undefined) continue;
    for (const copy of copies) {
      const value = copy[column];
      if (value !== null && value !== undefined) {
        out[column] = value;
        break;
      }
    }
  }
  return out as FoldedWorkoutValues;
}

/** The session a write is about, in the shape `workoutSessionKey` reads. */
export interface WorkoutSession {
  source: MeasurementSource;
  sportType: string;
  startedAt: Date;
  durationSec: number;
  /** Where the write names its HealthKit type (`metadata.activityType`). */
  metadata?: unknown;
}

const STORED_SESSION_SELECT = {
  id: true,
  source: true,
  externalId: true,
  sportType: true,
  startedAt: true,
  durationSec: true,
  createdAt: true,
  totalEnergyKcal: true,
  totalDistanceM: true,
  avgHeartRate: true,
  minHeartRate: true,
  maxHeartRate: true,
  stepCount: true,
  elevationM: true,
  pauseDurationSec: true,
  externalSourceVersion: true,
  metadata: true,
  route: { select: { id: true } },
  samples: { select: { id: true } },
  insight: { select: { id: true } },
} as const satisfies Prisma.WorkoutSelect;

export type StoredSessionRow = Prisma.WorkoutGetPayload<{
  select: typeof STORED_SESSION_SELECT;
}>;

/** How many starts one probe names at most. */
const PROBE_CHUNK = 500;

type WorkoutReader = Pick<PrismaClient, "workout">;

/** What the sport of an Apple Health row says once its type is read. */
function sportOf(row: SportRow): string {
  const type = hkActivityTypeOf(row.metadata);
  return type ? resolveHkWorkoutSportType(type).sportType : row.sportType;
}

/**
 * Whether two Apple Health rows of one start and one duration carry one
 * sport: the same bucket, or one names its HealthKit type and the other is an
 * app row without one that was sent as what the app sends for it. A sport
 * another source's copy named since does not count against the match.
 */
function sameSport(a: SportRow, b: SportRow): boolean {
  if (sportOf(a) === sportOf(b)) return true;
  const [typeA, typeB] = [
    hkActivityTypeOf(a.metadata),
    hkActivityTypeOf(b.metadata),
  ];
  if (typeA && !typeB) {
    return (iphoneAppSports(typeA) as string[]).includes(sentSport(b));
  }
  if (typeB && !typeA) {
    return (iphoneAppSports(typeB) as string[]).includes(sentSport(a));
  }
  return !typeA && !typeB && sentSport(a) === sentSport(b);
}

/**
 * The stored Apple Health workouts that are the same session as one of
 * `sessions`, under that session's `workoutSessionKey`, each group oldest
 * first. The query narrows by start (the `(user_id, started_at)` index); the
 * duration and the sport ({@link sameSport}) decide.
 */
export async function readAppleHealthSessionRows(
  db: WorkoutReader,
  userId: string,
  sessions: readonly WorkoutSession[],
): Promise<Map<string, StoredSessionRow[]>> {
  const wanted = new Map<string, WorkoutSession>();
  const byStart = new Map<number, Set<string>>();
  for (const session of sessions) {
    if (session.source !== "APPLE_HEALTH") continue;
    const key = workoutSessionKey(session);
    if (key === null) continue;
    const known = wanted.get(key);
    // Of two writes of one session, the one that names its type decides.
    if (!known || !hkActivityTypeOf(known.metadata)) wanted.set(key, session);
    const at = session.startedAt.getTime();
    const keys = byStart.get(at);
    if (keys) keys.add(key);
    else byStart.set(at, new Set([key]));
  }
  const out = new Map<string, StoredSessionRow[]>();
  const all = [...byStart.keys()].map((at) => new Date(at));
  for (let at = 0; at < all.length; at += PROBE_CHUNK) {
    const rows = await db.workout.findMany({
      where: {
        userId,
        source: "APPLE_HEALTH",
        startedAt: { in: all.slice(at, at + PROBE_CHUNK) },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: STORED_SESSION_SELECT,
    });
    for (const row of rows) {
      for (const key of byStart.get(row.startedAt.getTime()) ?? []) {
        const session = wanted.get(key)!;
        if (session.durationSec !== row.durationSec) continue;
        if (!sameSport(session, row)) continue;
        const group = out.get(key);
        if (group) group.push(row);
        else out.set(key, [row]);
      }
    }
  }
  return out;
}

/** The oldest HealthKit row of a session group, the one a fold keeps. */
export function healthKitRowOf(
  group: readonly StoredSessionRow[] | undefined,
): StoredSessionRow | null {
  return group?.find((row) => isHealthKitWorkout(row)) ?? null;
}

/** The export rows of a session group, oldest first. */
export function exportRowsOf(
  group: readonly StoredSessionRow[] | undefined,
): StoredSessionRow[] {
  return (group ?? []).filter((row) => isExportWorkout(row));
}

/**
 * The HealthKit type an app row without one takes from its copies, and the
 * sport the server files it under while the row still holds what the app
 * sends for that type, or a sport another source's copy named. Empty when the
 * row names its own type or no copy does.
 */
function foldedActivityType(
  kept: SportRow,
  copies: ReadonlyArray<{ metadata?: unknown }>,
): { sportType?: string; metadata?: Prisma.InputJsonObject } {
  if (hkActivityTypeOf(kept.metadata)) return {};
  const type = copies
    .map((copy) => hkActivityTypeOf(copy.metadata))
    .find((t) => t !== null);
  if (!type) return {};
  const own: Record<string, Prisma.InputJsonValue | null | undefined> =
    kept.metadata !== null &&
    typeof kept.metadata === "object" &&
    !Array.isArray(kept.metadata)
      ? { ...(kept.metadata as Prisma.InputJsonObject) }
      : {};
  delete own[GUESSED_SPORT_KEY];
  return {
    metadata: { ...own, activityType: type },
    ...(isGuessedSport(kept) ||
    (iphoneAppSports(type) as string[]).includes(kept.sportType)
      ? { sportType: resolveHkWorkoutSportType(type).sportType }
      : {}),
  };
}

/**
 * Apple Health entries about to be stored that say no HealthKit type, given
 * the type and the sport of the export's stored copy of the same session.
 * Runs before the duplicate pick, which compares sports.
 */
export async function adoptExportTypes(
  db: WorkoutReader,
  userId: string,
  rows: readonly Prisma.WorkoutCreateManyInput[],
  ambiguous: readonly string[],
): Promise<void> {
  const open = rows.filter(
    (row) =>
      isHealthKitWorkout({
        source: row.source ?? "MANUAL",
        externalId: row.externalId,
      }) &&
      ambiguous.includes(row.sportType) &&
      !hkActivityTypeOf(row.metadata),
  );
  if (open.length === 0) return;
  const sessionOf = (row: Prisma.WorkoutCreateManyInput): WorkoutSession => ({
    source: "APPLE_HEALTH",
    sportType: row.sportType,
    startedAt: row.startedAt as Date,
    durationSec: row.durationSec,
  });
  const stored = await readAppleHealthSessionRows(
    db,
    userId,
    open.map(sessionOf),
  );
  for (const row of open) {
    const copies = exportRowsOf(
      stored.get(workoutSessionKey(sessionOf(row)) ?? ""),
    );
    const { sportType } = row;
    const metadata = row.metadata === Prisma.JsonNull ? null : row.metadata;
    Object.assign(row, foldedActivityType({ sportType, metadata }, copies));
  }
}

type FoldClient = Pick<
  Prisma.TransactionClient,
  | "workout"
  | "workoutRoute"
  | "workoutSamples"
  | "workoutInsight"
  | "personalRecord"
>;

/**
 * Fold export copies into the HealthKit row of their session. `incoming` is
 * an export workout being imported that is not stored (and will not be): its
 * values fill after the stored copies'. Runs inside the caller's
 * transaction. `kept` is updated in place to what it now holds, so a caller
 * folding a second workout into it sees the first one's fill. Returns whether
 * the HealthKit row or its children changed.
 */
export async function foldExportCopiesInto(
  tx: FoldClient,
  userId: string,
  kept: StoredSessionRow,
  copies: readonly StoredSessionRow[],
  incoming: ReadonlyArray<FoldedWorkoutValues & { metadata?: unknown }> = [],
): Promise<boolean> {
  const folded = copies.filter((copy) => copy.id !== kept.id);
  const values = {
    ...foldedWorkoutValues(kept, [...folded, ...incoming]),
    ...foldedActivityType(kept, [...folded, ...incoming]),
  };
  const changesValues = Object.keys(values).length > 0;
  if (folded.length === 0) {
    if (changesValues) {
      await tx.workout.update({ where: { id: kept.id }, data: values });
      Object.assign(kept, values);
    }
    return changesValues;
  }

  // A child the kept row lacks, from the oldest copy that has one. Moved
  // before the copies go, or the delete's cascade would take it.
  const routeFrom = kept.route ? null : folded.find((c) => c.route);
  if (routeFrom) {
    await tx.workoutRoute.update({
      where: { workoutId: routeFrom.id },
      data: { workoutId: kept.id },
    });
    kept.route = routeFrom.route;
  }
  const samplesFrom = kept.samples ? null : folded.find((c) => c.samples);
  if (samplesFrom) {
    await tx.workoutSamples.update({
      where: { workoutId: samplesFrom.id },
      data: { workoutId: kept.id },
    });
    kept.samples = samplesFrom.samples;
  }
  const insightFrom = kept.insight ? null : folded.find((c) => c.insight);
  if (insightFrom) {
    await tx.workoutInsight.update({
      where: { workoutId: insightFrom.id },
      data: { workoutId: kept.id },
    });
    kept.insight = insightFrom.insight;
  }

  if (changesValues) {
    await tx.workout.update({ where: { id: kept.id }, data: values });
    Object.assign(kept, values);
  }

  // A personal record names its workout by key; it follows the kept row.
  const keys = folded
    .map((copy) => copy.externalId)
    .filter((key): key is string => key !== null);
  if (keys.length > 0 && kept.externalId) {
    await tx.personalRecord.updateMany({
      where: { userId, source: "APPLE_HEALTH", externalId: { in: keys } },
      data: { externalId: kept.externalId },
    });
  }

  await tx.workout.deleteMany({
    where: { userId, id: { in: folded.map((copy) => copy.id) } },
  });
  return true;
}
