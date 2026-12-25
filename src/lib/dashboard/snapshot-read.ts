/**
 * Shared cached-snapshot read for the two dashboard entry points:
 *
 *   - `GET /api/dashboard/snapshot` (the client cell's endpoint), and
 *   - the dashboard RSC wrapper (`src/app/page.tsx`), which server-
 *     prefetches the same payload into a dehydrated TanStack cache so the
 *     first HTML paints real tiles instead of skeletons-until-JS.
 *
 * Both ride the SAME `caches.analytics` SWR cell, keyed by
 * `dashboardSnapshotCacheKey(userId)` plus the resolved locale, so an RSC
 * prefetch warms the API path and vice versa — the builder never runs twice
 * for one user within the TTL, and the write-invalidation semantics
 * (stale-sweep on measurement writes, hard evict on widget reorder) cover
 * both readers.
 *
 * "The SAME cell" rests on `caches` being pinned to `globalThis` in
 * `src/lib/cache/server-cache.ts`. These two entry points are bundled into
 * different layers, and while the registry sat in plain module state they
 * held one Map each: a write evicted the route handlers' copy and the home
 * page kept rendering the pre-write snapshot until it aged out. Anything
 * that moves the registry back off the global breaks this paragraph, not
 * just a performance assumption.
 */
import type { SessionUser } from "@/lib/auth/session-user";

import { prisma } from "@/lib/db";
import { runDetached } from "@/lib/logging/detached";
import { trackBackgroundTask } from "@/lib/logging/background-tasks";
import { annotate } from "@/lib/logging/context";
import {
  cachedSwr,
  dayCellKey,
  caches,
  type ServerCache,
} from "@/lib/cache/server-cache";
import { dashboardSnapshotCacheKey } from "@/lib/cache/invalidate";
import { DASHBOARD_REFETCH_INTERVAL_MS } from "@/lib/queries/refetch-interval";
import {
  applyBriefingCapability,
  buildDashboardSnapshot,
  type DashboardSnapshot,
  type SnapshotUserInput,
} from "@/lib/dashboard/snapshot";
import { aiCapabilityToServe } from "@/lib/ai/capabilities/gate";
import {
  mayEnqueueProviderWork,
  providerWorkAuthorityForRecord,
} from "@/lib/sharing/provider-work-authority";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import type { Locale } from "@/lib/i18n/config";
import { briefingForToday } from "@/lib/daily/briefing-today";
import { requestTodayBriefingWarm } from "@/lib/daily/briefing-today-warm";
import { readBriefingGeneratedAt } from "@/lib/insights/briefing-generated-at";
import { readPrimaryHrvMeasure } from "@/lib/measurements/hrv-measure-read";
import { userDayKey } from "@/lib/tz/format";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { scoreShortLabel, scoreShortLabelOrNull } from "@/lib/scores/registry";
import {
  INSIGHTS_CACHE_SELECT,
  openInsightsCachedText,
} from "@/lib/insights/cached-text-cipher";

/**
 * Per-key TTL for the snapshot cache entry. Strictly greater than the
 * client's 120 s refetch interval so a scheduled poll lands on a warm
 * entry instead of a guaranteed miss that re-runs the full builder. The
 * 60 s headroom absorbs interval jitter / a poll firing a touch late.
 * The analytics bucket's 60 s default still governs the slim / thick /
 * mood cells; only this key is lengthened. Eviction on writes is
 * unchanged (the `${userId}|` prefix sweep / point-delete both ignore
 * the TTL).
 */
export const SNAPSHOT_CACHE_TTL_MS = DASHBOARD_REFETCH_INTERVAL_MS + 60_000;

/**
 * Resolve the snapshot's briefing for today, on every read.
 *
 * The same rule the digest applies, here so the dashboard, the RSC prefetch,
 * the iOS snapshot read and the digest all serve one answer: text generated
 * on an earlier calendar day (or at an unknown time) is not served, a
 * reading-backed signal whose metric has no reading today is dropped, and
 * every delta reads at its metric's precision. Applied after the cache like
 * the capability, so a body cached at 23:58 does not serve yesterday's text
 * at 00:01. A withheld briefing reads "preparing" while a warm is due, never
 * "ready" with nothing in it.
 */
export function applyBriefingForToday(
  body: DashboardSnapshot,
  ctx: {
    generatedAt: string | null;
    timezone: string;
    language: Locale;
    now: Date;
  },
): DashboardSnapshot {
  if (!body.briefing) return body;
  const lastSeen = body.tiles?.lastSeenByType ?? {};
  const briefing = briefingForToday(body.briefing, {
    generatedAt: ctx.generatedAt,
    lastSeenAt: (type) => lastSeen[type]?.lastSeenAt ?? null,
    timezone: ctx.timezone,
    todayLocalDate: userDayKey(ctx.now, ctx.timezone),
    language: ctx.language,
  });
  if (briefing) return { ...body, briefing };
  return {
    ...body,
    briefing: null,
    briefingStale: false,
    briefingState:
      body.briefingState === "ready" ? "preparing" : body.briefingState,
  };
}

export interface SnapshotReadResult {
  body: DashboardSnapshot;
  /** The locale the snapshot was resolved (and cache-keyed) under. */
  locale: Locale;
}

export interface SnapshotReadOptions {
  /**
   * A locale already resolved by the caller. Background paths (the morning
   * briefing push) have no request to resolve one from and pass the job-side
   * resolution here so the digest and the push copy agree on a language.
   */
  locale?: Locale;
  /** The read's clock; the digest passes its own so both agree on today. */
  now?: Date;
  /**
   * 1.51: resolve the hero's derived score rings (`scoreRings`). Only the
   * app's snapshot read asks; the web, the digest and the morning draw the
   * row from `DailyMorning.heroRings` and never pay for them. Its own cell.
   */
  scoreRings?: boolean;
}

/**
 * Resolve locale + read the snapshot through the SWR cache for an already
 * authenticated user row. `time` lets the API route keep its per-sub-query
 * timing surface; the RSC prefetch passes none.
 */
export async function readDashboardSnapshotCached(
  user: SessionUser,
  time?: <T>(label: string, builder: () => Promise<T>) => Promise<T>,
  options: SnapshotReadOptions = {},
): Promise<SnapshotReadResult> {
  // The cached briefing text is not on the per-request user
  // (`SESSION_USER_SELECT`), so it is read here, beside the locale: every
  // read needs it for the generated-at stamp below, not only a cache miss.
  const [cacheRow, locale] = await Promise.all([
    prisma.user.findUnique({
      where: { id: user.id },
      select: INSIGHTS_CACHE_SELECT,
    }),
    // v1.21.2 — the briefing recall + forward-look is locale-specific
    // prose, so the snapshot cache key carries the resolved locale: an EN and
    // a DE session never share a snapshot cell (and never see each other's
    // memory wording). The `${user.id}|` prefix still covers the key under
    // the measurement-write stale-sweep.
    resolveServerLocale({
      userLocale: user.locale,
      override: options.locale ?? null,
    }),
  ]);
  const cachedText = openInsightsCachedText(cacheRow);
  const snapshotUser: SnapshotUserInput = {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    timezone: user.timezone,
    heightCm: user.heightCm,
    dateOfBirth: user.dateOfBirth,
    managedProfileAt: user.managedProfileAt,
    gender: user.gender,
    glucoseUnit: user.glucoseUnit,
    onboardingTourCompleted: user.onboardingTourCompleted,
    insightsCachedText: cachedText,
    insightsCachedAt: user.insightsCachedAt,
    insightsCachedLocale: user.insightsCachedLocale,
    dashboardWidgetsJson: user.dashboardWidgetsJson,
    sourcePriorityJson: user.sourcePriorityJson,
    thresholdsJson: user.thresholdsJson,
    healthScoreConfigJson: user.healthScoreConfigJson,
  };

  // Stale-while-revalidate: past the fresh TTL the prior snapshot serves
  // immediately while one background recompute warms a fresh one. Writes
  // delete the key (`invalidate.ts`), and the key names the reader's local
  // day, so neither a sync nor midnight leaves the dashboard on the
  // previous answer.
  const [cached, briefingAi, hrvMeasure] = await Promise.all([
    cachedSwr(
      caches.analytics as ServerCache<DashboardSnapshot>,
      // The invalidators sweep by `dashboardSnapshotCacheKey(userId)` prefix, so
      // the read has to build its key from that same function. Spelling the
      // string out here worked only for as long as nobody edited one side.
      dayCellKey(
        `${dashboardSnapshotCacheKey(user.id)}|${locale}${options.scoreRings ? "|rings" : ""}`,
        user.timezone,
        options.now,
      ),
      () =>
        buildDashboardSnapshot(prisma, snapshotUser, {
          time,
          locale,
          withScoreRings: options.scoreRings === true,
        }),
      annotate,
      SNAPSHOT_CACHE_TTL_MS,
    ),
    aiCapabilityToServe(user.id, "briefing"),
    // The HRV tile's measure, from the one rule, per read like the module
    // gate it depends on, so no client picks it off the summaries.
    readPrimaryHrvMeasure(user.id),
  ]);

  // The briefing is model text: shown only while the record's `briefing`
  // capability is available, decided on every read rather than baked into
  // the cached body. The record's own state decides, whoever is reading, so a
  // delegate sees the owner's briefing exactly when the owner would.
  const now = options.now ?? new Date();
  const generatedAt = readBriefingGeneratedAt(cachedText);
  const served = applyScoreShortLabels(
    applyBriefingForToday(applyBriefingCapability(cached, briefingAi), {
      generatedAt,
      timezone: user.timezone,
      language: locale,
      now,
    }),
    locale,
  );
  // A copy: `served` can be the cached object itself.
  const body = { ...served, tiles: { ...served.tiles, hrvMeasure } };

  // The day's first read with no briefing written today, or the first read
  // after a signal metric's first reading of the day, asks for a briefing
  // for today (`briefing-today-warm.ts`). Never awaited by the read beyond
  // its claim, never thrown. Showing the stored briefing and asking for a new
  // one are two questions: a delegate's read shows it and asks for nothing,
  // and is refused before the claim so the owner's own first read still asks.
  if (
    briefingAi.available &&
    mayEnqueueProviderWork(providerWorkAuthorityForRecord(user.id))
  ) {
    const lastSeen = cached.tiles?.lastSeenByType ?? {};
    trackBackgroundTask(
      runDetached(() =>
        requestTodayBriefingWarm({
          userId: user.id,
          locale,
          timezone: user.timezone,
          generatedAt,
          lastSeenAt: (type) => lastSeen[type]?.lastSeenAt ?? null,
          now,
        }),
      ).catch(() => undefined),
    );
  }

  return { body, locale };
}

/**
 * Each score on the snapshot carries its short name for a tile, from the
 * glossary through the score registry, in the reader's language. Added per
 * read so a body cached before the field existed carries it too; a ring that
 * is no HealthLog score (`MED_COMPLIANCE`) carries null.
 */
export function applyScoreShortLabels(
  body: DashboardSnapshot,
  locale: Locale,
): DashboardSnapshot {
  if (!body.healthScore && !body.scoreRings) return body;
  const { t } = getServerTranslator(locale);
  return {
    ...body,
    healthScore: body.healthScore
      ? {
          ...body.healthScore,
          shortLabel: scoreShortLabel("HEALTH_SCORE", t),
        }
      : body.healthScore,
    ...(body.scoreRings
      ? {
          scoreRings: body.scoreRings.map((ring) => ({
            ...ring,
            shortLabel: scoreShortLabelOrNull(ring.id, t),
          })),
        }
      : {}),
  };
}
