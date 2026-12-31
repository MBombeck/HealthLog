/**
 * v1.4.34 — per-user cache invalidation helpers.
 *
 * Each write endpoint that touches a measurement / mood / medication /
 * dashboard-widget row calls the matching helper after its successful
 * database commit. The helpers walk the affected `caches.*` maps and
 * delete every key whose `userId` prefix matches.
 *
 * The "evict the whole user-bucket" stance is intentional: a redundant
 * eviction costs the next reader one cache miss (cheap, the row's
 * already paginated and the snapshot LRU sits behind), but an
 * under-eviction surfaces stale data which is the directive's failure
 * mode.
 *
 * The helpers are intentionally synchronous — they do `Map.delete()`
 * over a bounded entry set, which is cheap enough to run inline before
 * the write endpoint's `apiSuccess()` return. No `await` overhead.
 *
 * A cache that lives outside `caches` (the Coach snapshot's minute-long
 * map) registers with `onRecordSweep`, and every sweep over a record's data
 * drops its cells too. The hook keeps this module from importing it.
 *
 * Every helper is one entry of `SWEEPS`: the deletes it makes in this
 * process, and the same deletes sent to the other processes of a split
 * deployment (`cross-process.ts`), which apply them through
 * `applyInvalidationNotice`.
 */

import { noteDailyResultInputs } from "@/lib/jobs/daily-results-queue";
import { forgetCoverageProbe } from "@/lib/rollups/coverage-inflight";

import { closedBlockUntouched, inputsUntouched } from "./closed-block";
import {
  broadcastInvalidation,
  type InvalidationNotice,
} from "./cross-process";
import { caches } from "./server-cache";

/**
 * v1.7.0 — server cache key for the unified dashboard first-paint
 * snapshot. Lives under the analytics cache bucket so the `${userId}|`
 * sweep on a measurement / mood / medication write already covers it;
 * the widget + insight invalidators that DON'T touch the analytics
 * bucket call `invalidateUserDashboardSnapshot` explicitly. Exported so
 * the cache key stays single-source-of-truth across route and tests.
 */
export function dashboardSnapshotCacheKey(userId: string): string {
  return `${userId}|dashboard-snapshot`;
}

/**
 * Drop the unified dashboard snapshot for a single user. The snapshot cell is
 * keyed `${userId}|dashboard-snapshot|${locale}` (the briefing prose is
 * locale-specific), so this must sweep by PREFIX — an exact point-delete of the
 * locale-less key silently misses every real cell and the dashboard keeps
 * serving the pre-write layout for the whole SWR window. The prefix is
 * distinctive (nothing else in the analytics bucket starts with it), so the
 * sweep touches only this user's snapshot variants. Safe to call redundantly.
 */
export function invalidateUserDashboardSnapshot(userId: string): void {
  run({ op: "snapshot", userId });
}

type RecordSweep = (userId: string | null) => void;
const OTHERS_SLOT = Symbol.for("healthlog.recordSweeps");

/** The registered outside caches, shared across bundler layers like `caches`. */
function others(): Set<RecordSweep> {
  const slot = globalThis as unknown as Record<symbol, Set<RecordSweep>>;
  return (slot[OTHERS_SLOT] ??= new Set());
}

/**
 * Register a cache outside `caches` that reads a record's data: called with
 * the record's id on each sweep over it, and with null to empty everything.
 */
export function onRecordSweep(sweep: RecordSweep): void {
  others().add(sweep);
}

function sweepOthers(userId: string | null): void {
  for (const sweep of others()) sweep(userId);
}

/**
 * The deletes of each helper, by name. A notice from another process names
 * one of these; this process runs the same deletes locally.
 */
const SWEEPS: Record<string, (notice: InvalidationNotice) => void> = {
  snapshot: ({ userId }) => {
    caches.analytics.deleteByPrefix(dashboardSnapshotCacheKey(userId!));
  },
  measurements: ({ userId, touchedFrom, types }) => {
    sweepOthers(userId);
    const u = userId!;
    // A coverage probe already running read the set before this write; the
    // next reader must not join it.
    forgetCoverageProbe(u);
    const from = touchedFrom === undefined ? undefined : new Date(touchedFrom);
    // A cell stays when the write cannot have changed it: a closed block of
    // readings older than the write, or a cell whose declared inputs
    // (`inputsKeyPart`) the write did not touch.
    const spare =
      from || types
        ? (key: string) =>
            (from !== undefined && closedBlockUntouched(key, from)) ||
            (types !== undefined && inputsUntouched(key, types))
        : undefined;
    // The `${userId}|` prefix covers the slim / thick analytics cells, the
    // iOS summary cell, AND the dashboard snapshot in one pass.
    caches.analytics.deleteByPrefix(`${u}|`, spare);
    caches.achievements.deleteByPrefix(u);
    caches.workouts.deleteByPrefix(`${u}|`);
    // The per-target consistency strips, in-range rates and streaks.
    caches.insightsTargets.deleteByPrefix(u);
    // The derived score grid computes over the same measurement rollups.
    caches.insightsDerived.deleteByPrefix(`${u}|`, spare);
  },
  mood: ({ userId }) => {
    sweepOthers(userId);
    const u = userId!;
    caches.moodAnalytics.deleteByPrefix(u);
    caches.achievements.deleteByPrefix(u);
    caches.analytics.deleteByPrefix(`${u}|`);
    // The mood target rows (MOOD_SCORE, MOOD_STABILITY).
    caches.insightsTargets.deleteByPrefix(u);
    // Every dimension of the mood-insights aggregate, and READINESS folds
    // the mood series into the derived grid.
    caches.moodInsights.deleteByPrefix(u);
    caches.insightsDerived.deleteByPrefix(`${u}|`);
  },
  medications: ({ userId }) => {
    sweepOthers(userId);
    const u = userId!;
    caches.medications.deleteByPrefix(u);
    caches.medicationCompliance.deleteByPrefix(`${u}|`);
    // `/api/dashboard/summary` reads today's intake tally and the streak.
    caches.analytics.deleteByPrefix(`${u}|`);
    caches.medicationsIntake.deleteByPrefix(`${u}|`);
    caches.achievements.deleteByPrefix(u);
    // The MEDICATION_COMPLIANCE target rollup.
    caches.insightsTargets.deleteByPrefix(u);
  },
  healthScore: ({ userId }) => {
    caches.analytics.deleteByPrefix(`${userId}|`);
    caches.insightsDerived.deleteByPrefix(`${userId}|`);
  },
  profile: ({ userId }) => {
    sweepOthers(userId);
    caches.insightsTargets.deleteByPrefix(userId!);
    caches.insightsDerived.deleteByPrefix(`${userId}|`);
    caches.analytics.deleteByPrefix(`${userId}|`);
  },
  dashboardWidgets: ({ userId }) => {
    caches.dashboardWidgets.deleteByPrefix(userId!);
    // The layout rides inside the unified snapshot.
    caches.analytics.deleteByPrefix(dashboardSnapshotCacheKey(userId!));
  },
  insightsLayout: ({ userId }) => {
    caches.insightsLayout.deleteByPrefix(userId!);
  },
  medicationListLayout: ({ userId }) => {
    caches.medicationListLayout.deleteByPrefix(userId!);
  },
  healthContext: ({ userId }) => {
    sweepOthers(userId);
    caches.analytics.deleteByPrefix(`${userId}|`);
    // An illness episode explains a deviation (COINCIDENT_DEVIATION), and
    // pregnancy frames the weight baseline, BMI and the weight target.
    caches.insightsDerived.deleteByPrefix(`${userId}|`);
    caches.insightsTargets.deleteByPrefix(userId!);
  },
  correlationPatterns: ({ userId }) => {
    caches.analytics.deleteByPrefix(`${userId}|`);
    caches.moodInsights.deleteByPrefix(userId!);
    caches.insightsDerived.deleteByPrefix(`${userId}|`);
  },
  data: ({ userId }) => {
    sweepOthers(userId);
    const u = userId!;
    for (const cache of Object.values(caches)) cache.deleteByPrefix(u);
  },
  all: () => {
    sweepOthers(null);
    for (const cache of Object.values(caches)) cache.deleteByPrefix("");
  },
};

function run(notice: InvalidationNotice): void {
  SWEEPS[notice.op](notice);
  broadcastInvalidation(notice);
}

/**
 * Apply a notice another process sent, locally only. An unknown operation
 * (a process on a newer release during a rolling deploy) empties that
 * user's cells, or every cell when it names no user.
 */
export function applyInvalidationNotice(notice: InvalidationNotice): void {
  const sweep = SWEEPS[notice.op];
  if (sweep) sweep(notice);
  else SWEEPS[notice.userId ? "data" : "all"](notice);
}

/**
 * Invalidate every cache that may reflect a user's measurement set:
 * analytics (dashboard snapshot and summary included), achievements,
 * workouts, the insights targets and the derived score grid.
 *
 * Every write deletes, whatever its origin: a cell built on the rows before
 * a write is not a fair answer after it. `touchedFrom` keeps the closed
 * blocks older than the write, and `types` keeps the cells that declare
 * inputs the write did not touch, so a sync of steps leaves last night's
 * sleep cell alone.
 *
 * Every write to readings and workouts ends here, so this is also where the
 * stored daily results learn that a day of theirs may have changed.
 */
export function invalidateUserMeasurements(
  userId: string,
  opts?: {
    /**
     * The earliest `measuredAt` the write created, changed or removed. With
     * it, closed blocks of older readings (`closedBlockKeyPart`) stay.
     * Leave it out unless the caller knows every row it touched.
     */
    touchedFrom?: Date;
    /**
     * Every measurement type the write created, changed or removed. Leave it
     * out unless the caller knows every row it touched.
     */
    types?: Iterable<string>;
  },
): void {
  const types = opts?.types ? [...new Set(opts.types)].sort() : undefined;
  run({
    op: "measurements",
    userId,
    ...(opts?.touchedFrom ? { touchedFrom: opts.touchedFrom.getTime() } : {}),
    ...(types ? { types } : {}),
  });
  noteDailyResultInputs(userId, types);
}

/** Every cache that may reflect a user's mood entries. */
export function invalidateUserMood(userId: string): void {
  run({ op: "mood", userId });
  noteDailyResultInputs(userId);
}

/**
 * Every cache that may reflect a user's medication state: the medications
 * list, the intake and per-medication compliance, achievements, the
 * compliance target and the analytics bucket. The person sees their own
 * dose on the very next read.
 */
export function invalidateUserMedications(userId: string): void {
  run({ op: "medications", userId });
}

/**
 * Every server cache that can carry the derived Health Score. Lab,
 * assessment and score-notice mutations call this one bundle so the
 * analytics report, dashboard snapshot and derived batch cannot disagree.
 */
export function invalidateUserHealthScore(userId: string): void {
  run({ op: "healthScore", userId });
}

/**
 * Every cache whose payload derives from the user's profile-level settings:
 * height, birth date, sex, thresholds, source priority, glucose unit, and
 * the life facts (the free weekdays the chronotype reads). The targets grid,
 * the derived scores and the analytics bucket.
 */
export function invalidateUserProfile(userId: string): void {
  run({ op: "profile", userId });
}

/** The dashboard-widget layout, and the snapshot it rides inside. */
export function invalidateUserDashboardWidgets(userId: string): void {
  run({ op: "dashboardWidgets", userId });
}

/**
 * A fresh comprehensive-insight write: the dashboard snapshot embeds the
 * pre-generated daily briefing, so the next snapshot carries the new one.
 */
export function invalidateUserInsights(userId: string): void {
  run({ op: "snapshot", userId });
}

/** The insights tile layout, after a reorder or a toggle. */
export function invalidateUserInsightsLayout(userId: string): void {
  run({ op: "insightsLayout", userId });
}

/** The medications list presentation, after a view toggle or a reorder. */
export function invalidateUserMedicationListLayout(userId: string): void {
  run({ op: "medicationListLayout", userId });
}

/**
 * After an illness, cycle, pregnancy, encounter, seizure, symptom, treatment
 * or nutrient write. Rest mode and the appointment context feed the
 * analytics report, the snapshot and the digest; an active illness explains
 * a deviation in the derived grid, and pregnancy frames the weight
 * baseline, BMI and the weight target.
 */
export function invalidateUserHealthContext(userId: string): void {
  run({ op: "healthContext", userId });
}

/** Surfaces whose server decision includes pattern dismissal. */
export function invalidateUserCorrelationPatterns(userId: string): void {
  run({ op: "correlationPatterns", userId });
}

/**
 * Every per-user bucket, for the wipe and restore paths: they replace or
 * remove every row the cached payloads were built on.
 */
export function invalidateUserData(userId: string): void {
  run({ op: "data", userId });
}

/** Every cache, for the admin all-user wipe. */
export function invalidateAllCaches(): void {
  run({ op: "all", userId: null });
}
