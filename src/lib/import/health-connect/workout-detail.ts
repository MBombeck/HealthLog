/**
 * A Health Connect session's totals, heart-rate curve and route
 * (`workout-detail`) onto the workout's own columns and its `WorkoutSamples`
 * and `WorkoutRoute` rows, the same rows the iPhone's workout batch writes.
 *
 * A session sent without them keeps what is stored. A session sent again
 * with them updates the totals it carries and replaces the curve and the
 * route; the session answers `updated` only when something changed. The
 * route is kept only while the account keeps routes (`storeWorkoutRoutes`),
 * sealed like every other track; otherwise it is dropped.
 */
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { trackToRoute } from "@/lib/apple-health/route-import";
import { routeClimbM } from "@/lib/workouts/route-climb";
import {
  encryptRouteGeometry,
  readRouteGeometry,
} from "@/lib/workouts/route-geometry-cipher";
import { EDGE_SLACK_MS } from "@/lib/garmin/intraday";
import { isStableExternalId } from "@/lib/validations/external-id";
import type { HcRecord } from "@/lib/validations/health-connect-sync";

type HcExercise = Extract<HcRecord, { type: "ExerciseSessionRecord" }>;

/** The workout columns the totals fill. */
export interface HcWorkoutTotals {
  totalEnergyKcal?: number;
  totalDistanceM?: number;
  stepCount?: number;
  elevationM?: number;
  minHeartRate?: number;
  avgHeartRate?: number;
  maxHeartRate?: number;
  pauseDurationSec?: number;
}

/** What a session carried beyond its window; absent parts were not sent. */
export interface HcWorkoutDetail {
  totals?: HcWorkoutTotals;
  /** `[{ t, hr }]` sorted by `t`, the `WorkoutSamples.samples` shape. */
  samples?: Array<{ t: string; hr: number }>;
  route?: ReturnType<typeof trackToRoute>;
}

/** The lowest heart rate the stored series keeps, as the iPhone's. */
const SERIES_MIN_BPM = 20;

/** The detail of one validated session; `undefined` when it carried none. */
export function mapWorkoutDetail(
  record: HcExercise,
): HcWorkoutDetail | undefined {
  const { totals: t, samples, route } = record;
  if (t === undefined && samples === undefined && route === undefined) {
    return undefined;
  }
  const detail: HcWorkoutDetail = {};
  // Points outside the session window, with the edge slack Garmin's
  // intraday window uses, belong to something else and are dropped.
  const from = Date.parse(record.start) - EDGE_SLACK_MS;
  const to = Date.parse(record.end) + EDGE_SLACK_MS;
  const inWindow = (time: string) => {
    const ms = Date.parse(time);
    return ms >= from && ms <= to;
  };
  if (t !== undefined) {
    const round = (v: number | undefined) =>
      v === undefined ? undefined : Math.round(v);
    const totals: HcWorkoutTotals = {
      totalEnergyKcal: t.energyKcal,
      totalDistanceM: t.distanceM,
      stepCount: t.steps,
      elevationM: t.elevationM,
      minHeartRate: round(t.heartRateMin),
      avgHeartRate: round(t.heartRateAvg),
      maxHeartRate: round(t.heartRateMax),
      pauseDurationSec: t.pauseSec,
    };
    detail.totals = Object.fromEntries(
      Object.entries(totals).filter(([, v]) => v !== undefined),
    );
  }
  if (samples !== undefined) {
    detail.samples = samples
      .filter((s) => inWindow(s.time))
      .map((s) => ({ ms: Date.parse(s.time), hr: Math.round(s.bpm) }))
      .filter((s) => s.hr >= SERIES_MIN_BPM)
      .sort((a, b) => a.ms - b.ms)
      .map((s) => ({ t: new Date(s.ms).toISOString(), hr: s.hr }));
  }
  if (route !== undefined) {
    const points = route
      .filter((p) => inWindow(p.time))
      .sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
    detail.route =
      points.length === 0
        ? undefined
        : trackToRoute({
            lon: points.map((p) => p.lon),
            lat: points.map((p) => p.lat),
            ele: points.map((p) => p.alt ?? Number.NaN),
            time: points.map((p) => Date.parse(p.time)),
          });
  }
  return detail;
}

/**
 * The columns a new session's row takes from its totals. The climb falls
 * back to the route's, as the iPhone's batch does, when the totals carry
 * none and the route is kept.
 */
export function workoutTotalsColumns(
  detail: HcWorkoutDetail | undefined,
  keepRoutes: boolean,
): HcWorkoutTotals {
  const totals = { ...detail?.totals };
  if (totals.elevationM === undefined && keepRoutes && detail?.route) {
    const climb = routeClimbM(detail.route.geometry);
    if (climb !== null) totals.elevationM = climb;
  }
  return totals;
}

/** Whether any session needs the account's route setting. */
export async function keepsRoutes(
  prisma: PrismaClient,
  userId: string,
  sessions: ReadonlyArray<{ detail?: HcWorkoutDetail }>,
): Promise<boolean> {
  if (!sessions.some((s) => s.detail?.route)) return false;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { storeWorkoutRoutes: true },
  });
  return user?.storeWorkoutRoutes === true;
}

const TOTAL_KEYS = [
  "totalEnergyKcal",
  "totalDistanceM",
  "stepCount",
  "elevationM",
  "minHeartRate",
  "avgHeartRate",
  "maxHeartRate",
  "pauseDurationSec",
] as const satisfies ReadonlyArray<keyof HcWorkoutTotals>;

/**
 * Write the curve and route of every session that carried them, and the
 * totals of a session stored before. `inserted` names the sessions this
 * batch created, whose totals went in with the row. Answers the external
 * ids of stored sessions whose detail changed.
 */
export async function writeWorkoutDetails(
  prisma: PrismaClient,
  userId: string,
  sessions: ReadonlyArray<{ externalId: string; detail?: HcWorkoutDetail }>,
  inserted: ReadonlySet<string | null>,
  keepRoutes: boolean,
): Promise<Set<string>> {
  const changed = new Set<string>();
  // Only a stable identity names a stored session, as for the text.
  const sent = sessions.filter(
    (s) => s.detail !== undefined && isStableExternalId(s.externalId),
  );
  if (sent.length === 0) return changed;
  const stored = await prisma.workout.findMany({
    where: {
      userId,
      source: "HEALTH_CONNECT",
      externalId: { in: sent.map((s) => s.externalId) },
    },
    select: {
      id: true,
      externalId: true,
      totalEnergyKcal: true,
      totalDistanceM: true,
      stepCount: true,
      elevationM: true,
      minHeartRate: true,
      avgHeartRate: true,
      maxHeartRate: true,
      pauseDurationSec: true,
      samples: { select: { samples: true } },
      route: { select: { geometryEncrypted: true, sampleTimestamps: true } },
    },
  });
  const byId = new Map(stored.map((w) => [w.externalId, w]));
  for (const s of sent) {
    const row = byId.get(s.externalId);
    if (!row) continue;
    const detail = s.detail!;
    const isNew = inserted.has(s.externalId);
    let touched = false;

    if (!isNew && detail.totals) {
      const data: Prisma.WorkoutUpdateInput = {};
      for (const key of TOTAL_KEYS) {
        const value = detail.totals[key];
        if (value !== undefined && value !== row[key]) {
          (data as Record<string, number>)[key] = value;
        }
      }
      if (Object.keys(data).length > 0) {
        await prisma.workout.update({ where: { id: row.id }, data });
        touched = true;
      }
    }

    if (detail.samples && detail.samples.length > 0) {
      const samples = detail.samples as Prisma.InputJsonValue;
      if (!sameJson(row.samples?.samples, samples)) {
        const values = { samples, sampleCount: detail.samples.length };
        await prisma.workoutSamples.upsert({
          where: { workoutId: row.id },
          create: { workoutId: row.id, ...values },
          update: values,
        });
        touched = true;
      }
    }

    const route = keepRoutes ? detail.route : null;
    if (route) {
      const prior = row.route;
      const same =
        prior !== null &&
        sameJson(readRouteGeometry(prior), route.geometry) &&
        sameJson(prior.sampleTimestamps, route.sampleTimestamps);
      if (!same) {
        const values = {
          geometryEncrypted: encryptRouteGeometry(route.geometry),
          sampleTimestamps:
            route.sampleTimestamps === null
              ? Prisma.JsonNull
              : (route.sampleTimestamps as Prisma.InputJsonValue),
        };
        await prisma.workoutRoute.upsert({
          where: { workoutId: row.id },
          create: { workoutId: row.id, ...values },
          update: values,
        });
        touched = true;
      }
    }

    if (touched && !isNew) changed.add(s.externalId);
  }
  return changed;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
