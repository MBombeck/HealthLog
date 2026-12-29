/**
 * v1.10.0 — generic derived-wellness-metric route.
 *
 * `GET /api/insights/derived?metric=<DERIVED_METRIC_ID>[&type=<MeasurementType>][&windowDays=N]`
 * serves the compute-once `Derived<T>` value for any metric registered
 * in `derived/registry.ts`. Mirrors the v1.8.7.1 `metric-status` route
 * precedent: `apiHandler` wrapper, Zod `safeParse` on the query, a closed
 * registry enum (unknown id → 422 via `returnAllZodIssues`), cookie OR
 * Bearer auth, `userId` narrowed from the session/Bearer (never a query
 * field).
 *
 * The `data` payload is the flat `Derived<T>` union so iOS can decode +
 * combine values across metrics: `{ metric, status, value?, coverage,
 * confidence?, provenance, reason? }`. Numbers are pure compute over the
 * rollup tier (Tier-1, no narrative) — no provider call, no cache table;
 * since v1.42 the in-process derived cache, as the batch route uses.
 *
 * `VITALS_BASELINE` is implemented end-to-end; other registered ids
 * return a `not_implemented` insufficient until their compute lands
 * (never a 500, never a fabricated value).
 */
import { surfaceModule } from "@/lib/modules/surface";
import { NextRequest } from "next/server";
import { z } from "zod/v4";
import { apiError, apiSuccess, returnAllZodIssues } from "@/lib/api-response";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { checkAnalyticsReadRateLimit } from "@/lib/rate-limit";
import { requireModuleEnabled, type ModuleKey } from "@/lib/modules/gate";
import {
  DERIVED_METRIC_IDS,
  type DerivedMetricId,
} from "@/lib/insights/derived";
import { DERIVED_MAX_WINDOW_DAYS } from "@/lib/insights/derived/types";
import { resolveDerivedAssessment } from "@/lib/insights/derived/derived-assessment-ai";
import {
  derivedForClient,
  scoreDetailForClient,
} from "@/lib/insights/derived/for-client";
import { readsNewerNames } from "@/lib/http/newer-names";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import { aiCapabilityToServe } from "@/lib/ai/capabilities/gate";
import { readDerivedSingle } from "@/lib/insights/derived/single-read";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { scoreShortLabelOrNull } from "@/lib/scores/registry";
import { prisma } from "@/lib/db";
import {
  cachedSwr,
  dayCellKey,
  caches,
  type ServerCache,
} from "@/lib/cache/server-cache";
import { loadBaselineProfile } from "@/lib/insights/derived";
import { resolveStoredTimezone } from "@/lib/tz/resolver";
import { isCalendarDateKey } from "@/lib/tz/date-only";
import { isScoreDetailId } from "@/lib/insights/score-detail/types";
import type { ScoreDetail } from "@/lib/insights/score-detail/types";
import {
  readScoreDetail,
  scoreDetailWindow,
} from "@/lib/insights/score-detail/read";

export const dynamic = "force-dynamic";

/**
 * Derived scores that are NATIVE to a toggleable module rather than a core
 * vital. SLEEP_SCORE is the sleep module's; the strain / recovery / stress
 * trio belongs to the WHOOP/Polar recovery module. READINESS equals the
 * computed recovery score (same number, recovery-native), so it is gated on
 * the recovery module too. A metric absent from this map has no module as a
 * whole; one that baselines a single vital follows that vital's module
 * (`derivedModuleOf`). Exported so the batch route gates on the SAME map and
 * the two routes cannot drift.
 */
export const DERIVED_MODULE: Partial<Record<DerivedMetricId, ModuleKey>> = {
  SLEEP_SCORE: "sleep",
  RECOVERY_SCORE: "recovery",
  STRAIN_SCORE: "recovery",
  STRESS_SCORE: "recovery",
  READINESS: "recovery",
};

/** Metrics computed for one vital, named by the request's `type`. */
const PER_VITAL: ReadonlySet<DerivedMetricId> = new Set([
  "VITALS_BASELINE",
  "TRAJECTORY",
]);

/** The module whose switch governs `metric`, asked for the vital `type`. */
export function derivedModuleOf(
  metric: DerivedMetricId,
  type: string | null | undefined,
): ModuleKey | undefined {
  return PER_VITAL.has(metric) && type
    ? surfaceModule(`summary:${type}`)
    : DERIVED_MODULE[metric];
}

// Closed enum derived from the registry so the route + registry cannot
// drift — an id added to the registry is accepted automatically, an
// unknown id 422s rather than silently resolving to no metric.
const derivedQuerySchema = z.object({
  metric: z.enum(DERIVED_METRIC_IDS as [string, ...string[]]),
  // Optional sub-target for metrics that baseline a single chosen vital
  // (VITALS_BASELINE). Validated against the engine's supported set in
  // the dispatcher; an unsupported value yields an `insufficient`, not a
  // 422, so the contract stays forgiving for iOS combinations.
  type: z.string().optional(),
  // Trailing window override, in days. Absent means "engine default" — each
  // compute keeps its own (14 for the wellness trend, 30 for the baselines, a
  // year for vascular age), so omitting the parameter changes nothing. The
  // ceiling is the point past which the derived engines stop resolving against
  // DAY rollup buckets and degrade to an uncapped raw read; the reasoning is
  // written out at `DERIVED_MAX_WINDOW_DAYS`. Out of range is a 422 rather
  // than a silent clamp: a caller that asked for a year should learn that it
  // is not on offer, not read back a number it did not choose.
  windowDays: z.coerce
    .number()
    .int()
    .min(1)
    .max(DERIVED_MAX_WINDOW_DAYS)
    .optional(),
  // 1.50 — the day a score page shows (`YYYY-MM-DD`, the account's local
  // calendar), for the scores that serve `detail`. Absent: the newest scored
  // day. A day outside the page's 30-day window is a 422.
  day: z.string().refine(isCalendarDateKey).optional(),
});

export const GET = apiHandler(async (request: NextRequest) => {
  // v1.37.0 — MANAGE-level read: a generated assessment over the whole
  // record, which is not a section a scoped grant can name. The miss behind it
  // enqueues nothing while a delegate is holding the request.
  const auth = await requireRecordAuth("manage", "record");
  const { user } = auth;

  // v1.15.20 — shared analytics-read budget (generous; caps runaway loops).
  const rl = await checkAnalyticsReadRateLimit(user.id);
  if (!rl.allowed) {
    return apiError("Too many analytics requests. Please retry later.", 429);
  }

  // Pure compute over the rollup tier, so no AI gate and no `insights`
  // module gate (the AI analysis opt-out): switching AI off does not blank the
  // derived tiles. Only the model-written assessment below depends on AI.

  const parsed = derivedQuerySchema.safeParse({
    metric: request.nextUrl.searchParams.get("metric"),
    type: request.nextUrl.searchParams.get("type") ?? undefined,
    windowDays: request.nextUrl.searchParams.get("windowDays") ?? undefined,
    day: request.nextUrl.searchParams.get("day") ?? undefined,
  });
  if (!parsed.success) {
    annotate({
      action: { name: "insights.derived.invalid-metric" },
      meta: { issue_count: parsed.error.issues.length },
    });
    return returnAllZodIssues(parsed.error, 422);
  }
  const metric = parsed.data.metric as DerivedMetricId;
  const now = new Date();
  const tz = await resolveStoredTimezone(user.timezone);
  const pickedDay = parsed.data.day ?? null;
  if (pickedDay !== null) {
    const window = scoreDetailWindow(now, tz);
    if (
      !isScoreDetailId(metric) ||
      pickedDay < window.from ||
      pickedDay > window.today
    ) {
      annotate({
        action: { name: "insights.derived.invalid-day" },
        meta: { metric },
      });
      return apiError("day is outside the score's 30-day window", 422);
    }
  }

  // Per-domain gate: a derived score owned by a toggleable module
  // (sleep / recovery) is refused with a 403 module.disabled envelope when
  // the account has that module turned off, and so is the baseline or the
  // trajectory of a vital that module owns.
  const moduleKey = derivedModuleOf(metric, parsed.data.type);
  if (moduleKey) {
    const gate = await requireModuleEnabled(user.id, moduleKey);
    if (!gate.enabled) return gate.response;
  }

  // v1.42 — read-through the per-user derived cache with
  // stale-while-revalidate, like the batch grid beside it. This single-score
  // read was the one derived surface that recomputed on every request: the
  // score detail sheet asks for it on each open, and a composite walks the
  // rollup tier once per input. Same bucket, so the invalidation the batch
  // relies on covers it unchanged (measurement and mood writes delete the
  // `${userId}|` prefix). The module gate
  // above and the AI assessment below stay per request.
  const derived = await readDerivedSingle({
    userId: user.id,
    metric,
    type: parsed.data.type ?? null,
    windowDays: parsed.data.windowDays,
    timeZone: tz,
  });

  annotate({
    action: { name: "insights.derived" },
    meta: {
      metric,
      status: derived.status,
      // Both halves of the window story: what the caller asked for (null when
      // they asked for nothing) and what the engine actually read. They differ
      // for a metric that composes fixed per-pillar windows, and a dashboard
      // that sees them drift apart is looking at a real answer, not a bug.
      window_days_requested: parsed.data.windowDays ?? null,
      window_days_effective: derived.provenance.windowDays,
    },
  });

  // v1.13.2 — additive per-score assessment: a short "why is this score what
  // it is" explanation, keyed to the SAME id the caller passed (READINESS,
  // SLEEP_SCORE, RECOVERY_SCORE, STRAIN_SCORE, STRESS_SCORE). Null for any
  // other id, and null when status !== "ok". Always a non-empty deterministic
  // text when present (the demo + provider-less accounts fill); warmer AI
  // prose overrides it once cached. The warm enqueue is fire-and-forget — this
  // never blocks on an LLM round-trip.
  const localeParam = request.nextUrl.searchParams.get("locale");
  const resolvedLocale = await resolveServerLocale({
    request,
    userLocale: user.locale ?? null,
    override: localeParam,
  });
  // The model-written override is served, and warmed, only while
  // `statusText` is available. Otherwise the deterministic text stands and
  // `ai` says why there is no warmer prose.
  const ai = await aiCapabilityToServe(user.id, "statusText");
  const assessment = await resolveDerivedAssessment({
    metric,
    userId: user.id,
    derived,
    locale: resolvedLocale,
    aiAvailable: ai.available,
    // A score page paging through its days reads `detail` only: a day
    // query serves what is cached and never queues model work.
    warm: pickedDay === null,
  });

  // The score's short name for a tile, from the glossary through the score
  // registry; null for a metric that is not a HealthLog score.
  const { t } = getServerTranslator(resolvedLocale);
  const shortLabel = scoreShortLabelOrNull(metric, t);

  // The parts carry their names, and an app that cannot name the parts 1.51
  // added gets the ones it knows. Per request, after the caches.
  const client = {
    newerParts: readsNewerNames(
      auth,
      request,
      "insights.readiness-night-parts",
    ),
    t,
  };
  const shown = derivedForClient(metric, derived, client);

  // 1.50 — the score page's payload (`insights.score-detail-v2`): the
  // picked day's score, parts, the window's bars and the method as criteria.
  // Read through the same per-user cache bucket, so a measurement or mood
  // write that makes the score stale makes this stale too.
  const detail = isScoreDetailId(metric)
    ? scoreDetailForClient(
        await cachedSwr(
          caches.insightsDerived as unknown as ServerCache<ScoreDetail>,
          dayCellKey(`${user.id}|detail|${metric}|${pickedDay ?? ""}`, tz, now),
          () =>
            readScoreDetail({
              userId: user.id,
              metric,
              day: pickedDay,
              derived,
              now,
              tz,
              profile: () => loadBaselineProfile(prisma, user.id),
            }),
          annotate,
        ),
        client,
      )
    : null;

  // Flatten the discriminated union for the wire: `metric` tags it,
  // `value`/`reason` are nullable so iOS decodes one stable shape.
  return apiSuccess({
    metric,
    status: shown.status,
    value: shown.status === "ok" ? shown.value : null,
    coverage: shown.coverage,
    confidence: shown.status === "ok" ? shown.confidence : null,
    provenance: shown.provenance,
    reason: shown.status === "insufficient" ? shown.reason : null,
    assessment,
    ai,
    shortLabel,
    detail,
  });
});
