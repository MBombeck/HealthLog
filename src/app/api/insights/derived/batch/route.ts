/**
 * v1.10.0 — batched derived-wellness-metric route.
 *
 * `GET /api/insights/derived/batch?metrics=<id,id,…>[&types=<type,…>]`
 * resolves several derived metrics in ONE request and returns a map keyed
 * by the per-request key (`<metric>` or `<metric>:<type>` for a
 * VITALS_BASELINE sub-target). It exists to collapse the Insights cold
 * mount's 14+ independent `GET /api/insights/derived` requests — each
 * sharing one Prisma pool — into a single request that fans out
 * server-side under a bounded `p-limit`, the exact pool-starvation class
 * that bit v1.4.49.1 / v1.4.40 (the "app hangs then recovers" symptom).
 *
 * Honors the same contract as the single route: closed registry enum
 * (unknown id → 422), cookie OR Bearer auth, `userId` narrowed from the
 * session (never a query field), pure compute over the rollup tier (no
 * provider call, no cache table). The profile is loaded ONCE via the
 * shared `loadBaselineProfile` and threaded into every compute, so the
 * batch never re-reads the `User` row per metric.
 *
 * The single-metric route stays for the anatomy detail pages (one metric
 * per page); this route backs the dashboard's one-shot grid read.
 */
import { NextRequest } from "next/server";
import { z } from "zod/v4";
import pLimit from "p-limit";
import { apiSuccess, apiError, returnAllZodIssues } from "@/lib/api-response";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { checkRateLimit } from "@/lib/rate-limit";
import { annotate } from "@/lib/logging/context";
import {
  cachedSwrWithMeta,
  caches,
  dayCellKey,
  hashCacheKey,
  type ServerCache,
} from "@/lib/cache/server-cache";
import { inputsKeyPart } from "@/lib/cache/closed-block";
import { derivedCellInputs } from "@/lib/insights/derived/cell-inputs";
import { prisma } from "@/lib/db";
import { MeasurementType } from "@/generated/prisma/client";
import {
  computeDerivedMetric,
  loadBaselineProfile,
  isDerivedMetricId,
  type DerivedMetricId,
} from "@/lib/insights/derived";
import { resolveDeterministicAssessment } from "@/lib/insights/derived/derived-assessment";
import { derivedForClient } from "@/lib/insights/derived/for-client";
import { readsNewerNames } from "@/lib/http/newer-names";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import { instructionLocale } from "@/lib/ai/prompts/output-language";
import { resolveModuleMap } from "@/lib/modules/gate";
import { DERIVED_MODULE } from "../route";
import { ownRecord } from "@/lib/own-key";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { scoreShortLabelOrNull } from "@/lib/scores/registry";

export const dynamic = "force-dynamic";

// Bounded internal fan-out — matches the W-POOL `p-limit(4)` discipline
// v1.4.40 applied to the per-type analytics walk so a batch of 14 metrics
// never floods the shared Prisma pool.
const BATCH_CONCURRENCY = 4;
// Defensive ceiling — the dashboard requests ~11 metrics + ~6 baseline
// sub-targets; cap the list so a crafted query can't fan out unbounded.
const MAX_METRICS = 24;

/**
 * A single batch request item: a registered metric id with an optional
 * VITALS_BASELINE sub-target. The wire form is `metric` or `metric:type`
 * inside the `metrics` CSV; an entry's `type` is parsed off the colon.
 */
interface BatchItem {
  metric: DerivedMetricId;
  type: string | null;
  /** The map key the response is keyed by (mirrors the request token). */
  key: string;
}

const batchQuerySchema = z.object({
  metrics: z
    .string()
    .min(1)
    .max(1024)
    .describe("CSV of derived-metric tokens (`metric` or `metric:type`)."),
});

/**
 * Parse the `metrics` CSV into validated items. An entry `metric:type`
 * sub-targets a VITALS_BASELINE vital; a bare `metric` carries no type.
 * Unknown ids are returned as `invalid` so the route 422s the whole
 * request rather than silently dropping a metric (the closed-enum rule).
 * The `type` part is held to the SAME closed-enum rule: it must be a
 * member of the `MeasurementType` enum BEFORE it joins the compute
 * dispatch and the cache key — an arbitrary token would otherwise mint
 * unbounded cache cells and be echoed through coverage / provenance.
 * Duplicate keys collapse to one item (last write wins) so a repeated
 * token can't inflate the fan-out.
 */
function parseBatchItems(csv: string): {
  items: BatchItem[];
  invalid: string[];
} {
  const seen = new Map<string, BatchItem>();
  const invalid: string[] = [];
  for (const raw of csv.split(",")) {
    const token = raw.trim();
    if (token === "") continue;
    const colon = token.indexOf(":");
    const metric = colon === -1 ? token : token.slice(0, colon);
    const type = colon === -1 ? null : token.slice(colon + 1) || null;
    if (!isDerivedMetricId(metric)) {
      invalid.push(metric);
      continue;
    }
    if (
      type !== null &&
      !Object.prototype.hasOwnProperty.call(MeasurementType, type)
    ) {
      invalid.push(token);
      continue;
    }
    const key = type ? `${metric}:${type}` : metric;
    seen.set(key, { metric, type, key });
  }
  return { items: [...seen.values()], invalid };
}

export const GET = apiHandler(async (request: NextRequest) => {
  // v1.37.0 — MANAGE-level read: the deterministic batch form, no provider on
  // the path.
  const auth = await requireRecordAuth("manage", "record");
  const { user, actor } = auth;
  // Same deterministic compute as the single route: no AI gate, and no
  // `insights` module gate (that module is the AI analysis opt-out). Per-metric
  // module ownership still applies below through `DERIVED_MODULE`.

  // Per-caller limiter, same posture as the compliance routes: the cold
  // build fans out up to 24 rollup walks, so an unthrottled caller could
  // hammer the pool past the cache. 30/min covers the dashboard's one
  // canonical read plus retries with a wide margin.
  //
  // v1.37.0 — the bucket keys on the ACTOR, the frozen precedent from
  // `medications/compliance`: a manager hammering this route burns their own
  // allowance rather than locking the owner out, and cannot collect a fresh
  // one by switching records.
  const rl = await checkRateLimit(
    `insights-derived-batch:${actor.id}`,
    30,
    60_000,
  );
  if (!rl.allowed) {
    return apiError(
      "Too many derived-metric requests. Please retry later.",
      429,
    );
  }

  const parsed = batchQuerySchema.safeParse({
    metrics: request.nextUrl.searchParams.get("metrics"),
  });
  if (!parsed.success) {
    annotate({
      action: { name: "insights.derived.batch.invalid-query" },
      meta: { issue_count: parsed.error.issues.length },
    });
    return returnAllZodIssues(parsed.error, 422);
  }

  const { items, invalid } = parseBatchItems(parsed.data.metrics);
  if (invalid.length > 0) {
    // Mirror the single route's closed-enum rule — an unknown id is a
    // contract violation, not a silent drop. The id name is the caller's
    // own input, never user health data, so it is safe to echo.
    annotate({
      action: { name: "insights.derived.batch.invalid-metric" },
      meta: { invalid_count: invalid.length },
    });
    return apiError(`Unknown derived metric id(s): ${invalid.join(", ")}`, 422);
  }
  if (items.length === 0 || items.length > MAX_METRICS) {
    annotate({
      action: { name: "insights.derived.batch.invalid-count" },
      meta: { requested: items.length, max: MAX_METRICS },
    });
    return apiError(
      items.length === 0
        ? "metrics must name at least one registered derived metric"
        : `metrics must name at most ${MAX_METRICS} entries`,
      422,
    );
  }

  // The deterministic per-score assessment is locale-dependent, so the
  // locale joins the cache key below — a de / en pair never shares a cell.
  const locale = await resolveServerLocale({
    request,
    userLocale: user.locale ?? null,
    override: request.nextUrl.searchParams.get("locale"),
  });
  // This grid only carries the DETERMINISTIC assessment, whose templates ship
  // de/en bodies — so the same instruction-body rule the prompts use applies:
  // German for a German reader, English for everyone else. Deliberately NOT
  // widened to the six; the AI-warm prose (which does carry the full locale)
  // is served lazily by the per-score route.
  const assessmentLocale = instructionLocale(locale);

  // Read-through the per-user derived cache with stale-while-revalidate,
  // one cell per token: the cold build walks the rollup tier once per
  // metric (1–2 s for the overview's grid), and a write rebuilds only the
  // tokens whose inputs it touched. A token whose whole read is a known set
  // of measurement types names them (`derivedCellInputs`), so a sync of steps
  // rebuilds the steps baseline and leaves the blood-pressure band alone; the
  // composites name nothing and go with every measurement write. Mood writes
  // delete the prefix (READINESS reads the mood series). The key names the
  // reader's zone and local day, so a grid read after midnight is never the
  // previous one.
  const map = await buildDerivedBatch({
    userId: user.id,
    timezone: user.timezone,
    items,
    assessmentLocale,
  });

  // v1.18.0 — module gate. A derived score native to a toggleable module
  // (sleep / recovery, per DERIVED_MODULE — the SAME map the single route
  // uses, so the two cannot drift) must not reach the client when that
  // module is disabled for the user. Resolved per request (NOT folded into
  // the SWR key) and applied to a NEW object so the cached map is never
  // mutated; a module toggle takes effect on the next read.
  // The score's short name and its parts' names ride each entry in the
  // reader's full locale, added here rather than in the cached body, whose
  // cell keys on the two-way assessment locale. Which parts an app gets is
  // per request too (`for-client.ts`).
  const moduleMap = await resolveModuleMap(user.id);
  const { t } = getServerTranslator(locale);
  const client = {
    newerParts: readsNewerNames(
      auth,
      request,
      "insights.readiness-night-parts",
    ),
    t,
  };
  const gatedMetrics = Object.fromEntries(
    Object.entries(map)
      .filter(([key]) => {
        const metric = key.includes(":") ? key.slice(0, key.indexOf(":")) : key;
        const mod = DERIVED_MODULE[metric as DerivedMetricId];
        return !(mod && moduleMap[mod] === false);
      })
      .map(([key, entry]) => [
        key,
        {
          ...derivedForClient(entry.metric, entry, client),
          shortLabel: scoreShortLabelOrNull(entry.metric, t),
        },
      ]),
  );

  annotate({
    action: { name: "insights.derived.batch" },
    meta: {
      requested: items.length,
      ok: Object.values(gatedMetrics).filter((entry) => entry.status === "ok")
        .length,
      moduleGated: Object.keys(map).length - Object.keys(gatedMetrics).length,
    },
  });

  // `metrics` is a map keyed by the per-request token so the client reads
  // back exactly what it asked for (`VITALS_BASELINE:WEIGHT`, `READINESS`),
  // minus any metric whose owning module the user disabled.
  return apiSuccess({ metrics: gatedMetrics });
});

/**
 * The cacheable batch body — profile load + bounded per-metric fan-out.
 * Lifted out of the handler so `cachedSwr` can wrap it; everything here
 * is pure compute over the rollup tier (no provider call).
 */
async function buildDerivedBatch(input: {
  userId: string;
  timezone: string | null | undefined;
  items: BatchItem[];
  assessmentLocale: ReturnType<typeof instructionLocale>;
}) {
  const { userId, items, assessmentLocale } = input;

  // Profile read at most ONCE per request, and only when a token misses:
  // the same shared loader the nightly score jobs use, so the batch never
  // re-reads the User row per metric.
  let profile: ReturnType<typeof loadBaselineProfile> | null = null;
  const loadProfile = () => (profile ??= loadBaselineProfile(prisma, userId));

  // Fan out under a bounded limiter so a 17-item dashboard read resolves
  // four computes at a time against the shared pool, not seventeen.
  const limit = pLimit(BATCH_CONCURRENCY);
  const now = new Date();

  // Attach the cheap DETERMINISTIC per-score assessment to the grid read so
  // iOS paints the "Einschätzung" straight off the overview without a second
  // per-id round-trip (the AI-warm prose stays lazy, served by the single
  // route). `resolveDeterministicAssessment` is pure — no DB, no LLM — and
  // null for non-assessable ids / non-`ok` status, so a non-score item still
  // gets `assessment: null`. A best-effort grid extra must NEVER fail the
  // whole batch, so each call is guarded → null on any unexpected shape.
  const safeAssessment = (
    metric: DerivedMetricId,
    derived: Parameters<typeof resolveDeterministicAssessment>[1],
  ) => {
    try {
      return resolveDeterministicAssessment(
        metric,
        derived,
        assessmentLocale,
        now,
      );
    } catch {
      return null;
    }
  };
  const buildItem = async (item: BatchItem) => {
    const derived = await computeDerivedMetric({
      metric: item.metric,
      userId,
      profile: await loadProfile(),
      type: item.type,
      now,
    });
    return {
      key: item.key,
      payload: {
        metric: item.metric,
        status: derived.status,
        value: derived.status === "ok" ? derived.value : null,
        coverage: derived.coverage,
        confidence: derived.status === "ok" ? derived.confidence : null,
        provenance: derived.provenance,
        reason: derived.status === "insufficient" ? derived.reason : null,
        // Deterministic assessment only (cheap, pure). The AI-warm prose
        // stays a single-route concern; here every assessable `ok` score
        // carries its template "why" text, everything else stays null.
        assessment: safeAssessment(item.metric, derived),
      },
    };
  };
  type Cell = Awaited<ReturnType<typeof buildItem>>;
  const cache = caches.insightsDerived as ServerCache<Cell>;

  const results = await Promise.all(
    items.map((item) =>
      limit(async () => {
        const inputs = derivedCellInputs(item.metric, item.type);
        const { value, outcome } = await cachedSwrWithMeta(
          cache,
          dayCellKey(
            `${userId}|token|${item.key}|${assessmentLocale}` +
              (inputs ? `|${inputsKeyPart(inputs)}` : ""),
            input.timezone,
            now,
          ),
          () => buildItem(item),
        );
        return { ...value, outcome };
      }),
    ),
  );

  // One outcome for the grid, under the hash of its token set, as before the
  // split: a miss if any token rebuilt, stale if any was served stale.
  const outcomes = new Set(results.map((r) => r.outcome));
  annotate({
    meta: {
      "cache.insightsDerived.outcome": outcomes.has("miss")
        ? "miss"
        : outcomes.has("stale")
          ? "stale"
          : outcomes.has("stampede")
            ? "stampede"
            : "hit",
      "cache.insightsDerived.key_hash": hashCacheKey(
        `${userId}|batch|${items
          .map((item) => item.key)
          .sort()
          .join(",")}|${assessmentLocale}`,
      ),
    },
  });

  const map = ownRecord<Cell["payload"]>();
  for (const r of results) map[r.key] = r.payload;
  return map;
}
