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
 */

import { forgetCoverageProbe } from "@/lib/rollups/coverage-inflight";

import { closedBlockUntouched } from "./closed-block";
import { caches } from "./server-cache";

/**
 * v1.7.0 — server cache key for the unified dashboard first-paint
 * snapshot. Lives under the analytics cache bucket so the `${userId}|`
 * sweep on a measurement / mood / medication write already covers it
 * (measurement writes mark it stale; mood / medication writes hard-evict
 * it); the widget + insight invalidators that DON'T touch the analytics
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
  caches.analytics.deleteByPrefix(dashboardSnapshotCacheKey(userId));
}

/**
 * Invalidate every cache that may reflect a user's measurement set.
 *
 * Covers: analytics aggregate (dashboard snapshot and summary included),
 * achievement progress, workouts, the insights targets and the derived
 * score grid. Mood-analytics is invalidated separately via
 * `invalidateUserMood` because mood writes don't change measurement rows.
 *
 * Every write deletes, whatever its origin. A cell built on the rows before
 * a write is not a fair answer after it: marking it stale used to serve it
 * once more, and a night's sleep, HRV and resting pulse arriving in a
 * background sync showed the next morning as yesterday's scores. The cost
 * of the delete is one rebuild on the next read; `touchedFrom` keeps the
 * closed blocks older than the write, which are the expensive part of an
 * analytics rebuild.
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
  },
): void {
  // A coverage probe already running read the set before this write; the
  // next reader must not join it.
  forgetCoverageProbe(userId);
  const touchedFrom = opts?.touchedFrom;
  const spare = touchedFrom
    ? (key: string) => closedBlockUntouched(key, touchedFrom)
    : undefined;
  // The `${userId}|` prefix covers the slim / thick analytics cells, the
  // iOS summary cell, AND the dashboard snapshot in one pass.
  caches.analytics.deleteByPrefix(`${userId}|`, spare);
  caches.achievements.deleteByPrefix(userId);
  caches.workouts.deleteByPrefix(`${userId}|`);
  // Measurement writes change the per-target consistency strips, the
  // in-range rates and the streak counters of `/api/insights/targets`.
  caches.insightsTargets.deleteByPrefix(userId);
  // The derived score grid (sleep, readiness, HRV balance, baselines)
  // computes over the same measurement rollups.
  caches.insightsDerived.deleteByPrefix(`${userId}|`);
}

/**
 * Invalidate every cache that may reflect a user's mood entries.
 *
 * Mood writes also dirty the analytics aggregate (correlations runner
 * pairs mood × pulse) and achievement progress (consistent-month / mood
 * badges).
 */
export function invalidateUserMood(userId: string): void {
  caches.moodAnalytics.deleteByPrefix(userId);
  caches.achievements.deleteByPrefix(userId);
  caches.analytics.deleteByPrefix(`${userId}|`);
  // v1.4.36 — mood writes change the mood target rows on the
  // insights/targets response (MOOD_SCORE, MOOD_STABILITY).
  caches.insightsTargets.deleteByPrefix(userId);
  // Mood writes dirty every dimension of the mood-insights aggregate
  // (heatmap cell, distribution, weekday, tag breakdown), and READINESS
  // folds the mood series into the derived grid. A write deletes, like a
  // measurement write: the next read must carry the entry just logged.
  caches.moodInsights.deleteByPrefix(userId);
  caches.insightsDerived.deleteByPrefix(`${userId}|`);
}

/**
 * Invalidate every cache that may reflect a user's medication state.
 *
 * Covers the medications cache, the medication-intake compliance cache
 * (cached daily), the per-medication compliance payload, and achievement
 * progress.
 *
 * Every write deletes, the rule `invalidateUserMeasurements` states: the
 * person sees their own dose on the very next read.
 */
export function invalidateUserMedications(userId: string): void {
  caches.medications.deleteByPrefix(userId);
  // The per-medication compliance payload is cached 15 min; an intake /
  // medication / schedule write must flush it so the card rates and the
  // heatmap reflect the action on the next read.
  caches.medicationCompliance.deleteByPrefix(`${userId}|`);
  // `/api/dashboard/summary` lives under the analytics cache and reads
  // `medicationIntakeEvent` for today's compliance tally and the 365-day
  // streak feed.
  caches.analytics.deleteByPrefix(`${userId}|`);
  caches.medicationsIntake.deleteByPrefix(`${userId}|`);
  caches.achievements.deleteByPrefix(userId);
  // v1.4.36 — medication writes change the MEDICATION_COMPLIANCE
  // target rollup (compliance7 / compliance30 / consistency strip).
  caches.insightsTargets.deleteByPrefix(userId);
}

/**
 * Hard-evict every server cache that can carry the derived Health Score.
 * Lab, assessment and score-notice mutations call this one bundle so the
 * analytics report, dashboard snapshot and derived batch cannot disagree.
 */
export function invalidateUserHealthScore(userId: string): void {
  caches.analytics.deleteByPrefix(`${userId}|`);
  caches.insightsDerived.deleteByPrefix(`${userId}|`);
}

/**
 * v1.16.8 — invalidate every cache whose payload derives from the user's
 * PROFILE-level settings rather than from measurement / mood / medication
 * rows. The measurement-write invalidators never fire on a settings save,
 * so before this helper a height / birth-date / gender edit, a threshold
 * override, or a source-priority reorder kept serving the pre-edit
 * targets grid (BMI band, BP-by-age range, glucose effective ranges),
 * derived scores (baseline profile: age / sex / height), and analytics
 * snapshot until the TTL lapsed.
 *
 * Hard-evict on every bucket: these are interactive Settings writes, and
 * a marked-stale SWR cell would hand the user back the pre-edit payload
 * on the very next read.
 *
 * Callers: `/api/user/thresholds` PUT + DELETE, `applyProfileUpdate`
 * (only when heightCm / dateOfBirth / gender is in the update set),
 * `/api/auth/me/source-priority` PUT, and `/api/auth/me/glucose-unit` PATCH
 * (the targets payload states glucose in the account's unit). The
 * unit-preference toggle is NOT wired in: it only drives the client-side
 * display transform, no server-cached payload reads it.
 */
export function invalidateUserProfile(userId: string): void {
  caches.insightsTargets.deleteByPrefix(userId);
  caches.insightsDerived.deleteByPrefix(`${userId}|`);
  caches.analytics.deleteByPrefix(`${userId}|`);
}

/**
 * Invalidate the dashboard-widget layout cache for a single user.
 *
 * Called from the dashboard-widgets PUT / DELETE endpoints when the
 * user reorders / disables a tile.
 */
export function invalidateUserDashboardWidgets(userId: string): void {
  caches.dashboardWidgets.deleteByPrefix(userId);
  // v1.7.0 — the layout rides inside the unified snapshot now, so a
  // tile reorder / visibility toggle must also drop the snapshot. The
  // widget invalidator does NOT touch the analytics bucket, so the
  // prefix sweep above does not cover the snapshot key — drop it
  // explicitly.
  invalidateUserDashboardSnapshot(userId);
}

/**
 * v1.7.0 — invalidate caches a fresh comprehensive-insight write
 * dirties. The dashboard snapshot embeds the pre-generated daily
 * briefing read-only, so a new generation must evict it; the next
 * snapshot then carries the new briefing. Called directly from the
 * `/api/insights/generate` POST after its own cache write, and from
 * `generateComprehensiveInsight` after its write — so the
 * `insight-pregenerate` cron evicts through the generator, not by
 * calling this itself.
 */
export function invalidateUserInsights(userId: string): void {
  invalidateUserDashboardSnapshot(userId);
}

/**
 * Invalidate the insights tile-layout cache for a single user. Called
 * from the insights-layout PUT / DELETE endpoints when the user
 * reorders / disables a tile so the next `/insights` mount paints the
 * new layout.
 */
export function invalidateUserInsightsLayout(userId: string): void {
  caches.insightsLayout.deleteByPrefix(userId);
}

/**
 * v1.16.10 — invalidate the medications list-presentation cache for a
 * single user. Called from the medications-layout PUT / DELETE
 * endpoints when the user toggles the view or saves a manual order so
 * the next /medications mount paints the new presentation.
 */
export function invalidateUserMedicationListLayout(userId: string): void {
  caches.medicationListLayout.deleteByPrefix(userId);
}

/**
 * Invalidate the analytics bucket after an illness / cycle / encounter write.
 * `resolveRestMode` (active-episode context) feeds both the analytics report
 * and the dashboard snapshot, and the daily-digest extras cell lives under the
 * same bucket — all keyed `${userId}|…`. Hard-evict, mirroring the mood-write
 * posture: these are interactive single-entry writes, and a marked-stale SWR
 * cell would hand the user back the pre-write rest-mode / appointment context
 * on the very next read.
 */
export function invalidateUserHealthContext(userId: string): void {
  caches.analytics.deleteByPrefix(`${userId}|`);
}

/** Invalidate surfaces whose server decision includes pattern dismissal. */
export function invalidateUserCorrelationPatterns(userId: string): void {
  caches.analytics.deleteByPrefix(`${userId}|`);
  caches.moodInsights.deleteByPrefix(userId);
  caches.insightsDerived.deleteByPrefix(`${userId}|`);
}

/**
 * v1.16.9 — full per-user cache eviction for the wipe / restore paths.
 * A data wipe or a backup restore replaces (or removes) every row the
 * cached payloads were built on, so every per-user bucket hard-evicts —
 * a marked-stale SWR cell would keep serving the pre-wipe body.
 */
export function invalidateUserData(userId: string): void {
  caches.analytics.deleteByPrefix(`${userId}|`);
  caches.medications.deleteByPrefix(userId);
  caches.medicationCompliance.deleteByPrefix(`${userId}|`);
  caches.medicationsIntake.deleteByPrefix(`${userId}|`);
  caches.achievements.deleteByPrefix(userId);
  caches.insightsTargets.deleteByPrefix(userId);
  caches.insightsDerived.deleteByPrefix(`${userId}|`);
  caches.moodAnalytics.deleteByPrefix(userId);
  caches.moodInsights.deleteByPrefix(userId);
  caches.workouts.deleteByPrefix(`${userId}|`);
  caches.dashboardWidgets.deleteByPrefix(userId);
  caches.insightsLayout.deleteByPrefix(userId);
  caches.medicationListLayout.deleteByPrefix(userId);
}

/**
 * v1.16.9 — bucket-wide clear for the admin all-user wipe. Every cache
 * empties; the next read per user is a cold build over the (now empty /
 * restored) tables. Acceptable for an operation this rare.
 */
export function invalidateAllCaches(): void {
  for (const cache of Object.values(caches)) {
    cache.deleteByPrefix("");
  }
}
