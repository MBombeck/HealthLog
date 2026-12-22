/**
 * Withings sync service — handles fetching and storing measurements,
 * and token refresh. Webhook subscriptions live in `webhook-subscription.ts`.
 */
import { prisma } from "@/lib/db";
import type { MeasurementType } from "@/generated/prisma/client";
import { getUnitForType } from "@/lib/validations/measurement";
import {
  fetchMeasurements,
  WITHINGS_MEASTYPES,
  type WithingsMeasure,
} from "./client";
import { measureReadWindow } from "./measure-window";
import {
  isPlanGatedError,
  isPlanReprobeDue,
  parseWithingsApiPlanState,
  persistWithingsPlanLeg,
  planCheckedAtFor,
  planSkipFor,
  requestWithinPlan,
  shouldPersistPlanLeg,
  WITHINGS_ADVANCED_MEASTYPES,
  WITHINGS_CORE_MEASTYPES,
  WITHINGS_PLAN_GATED_STATUS,
  type WithinPlanResult,
} from "./api-plan";
import { annotate, getEvent } from "@/lib/logging/context";
import { dropImplausibleMeasurements } from "@/lib/measurements/plausibility-gate";
import {
  isReauthRequired,
  recordSyncFailure,
  recordSyncSuccess,
  type FailureKind,
} from "@/lib/integrations/status";
import {
  classifyError,
  WithingsApiError,
  type WithingsClassification,
} from "./response-classifier";
import { afterProviderWrite } from "@/lib/integrations/sync-kit/after-write";
import type { SyncWriteResult } from "@/lib/outcome/written-outcome";
import { obtainAccessToken } from "@/lib/integrations/oauth-kit/token";
import { withingsTokenDescriptor } from "./oauth-descriptor";

export interface WithingsValidToken {
  accessToken: string;
  connection: { id: string; withingsUserId: string };
}

export interface GetValidWithingsTokenOptions {
  throwOnRefreshFailure?: boolean;
}

/**
 * Get a valid access token for a user, refreshing it through the shared OAuth
 * token lifecycle (`src/lib/integrations/oauth-kit/token.ts`) when it is
 * within five minutes of its expiry.
 */
export async function getValidToken(
  userId: string,
  options: GetValidWithingsTokenOptions = {},
): Promise<WithingsValidToken | null> {
  const connection = await prisma.withingsConnection.findUnique({
    where: { userId },
    select: { id: true, withingsUserId: true },
  });
  if (!connection) return null;

  try {
    const result = await obtainAccessToken(withingsTokenDescriptor, userId);
    if (result.kind === "token") {
      return { accessToken: result.accessToken, connection };
    }
    if (result.kind === "no_credentials") {
      getEvent()?.addWarning(
        `No credentials found for user ${userId} during token refresh`,
      );
      await recordSyncFailure({
        userId,
        integration: "withings",
        kind: "reauth_required",
        message: "Withings credentials missing — token refresh skipped",
        errorCode: "credentials_missing",
      });
    }
    return null;
  } catch (err) {
    getEvent()?.addWarning(`Token refresh failed for user ${userId}`);
    await recordWithingsSyncFailure(userId, err, WITHINGS_LEG_MEASURES);
    if (options.throwOnRefreshFailure) throw err;
    return null;
  }
}

/**
 * Incremental overlap (ms) under `lastSyncedAt`, our clock when the last good
 * run began its read, not its end (advances even on a 200-with-0). It absorbs
 * the skew to Withings' clock and a group committed while that run read.
 */
export const WITHINGS_INCREMENTAL_OVERLAP_MS = 10 * 60 * 1000;

/**
 * Sync measurements from Withings for a given user.
 * Fetches data since last sync (or last 30 days if first sync).
 *
 * Returns what was written AND whether any part of the run did not land, so
 * the caller can tell a quiet week apart from a run that refused every row.
 *
 * Status-tracking contract:
 *   - On any failure (refresh failure, fetch failure, downstream
 *     measurement-upsert that fails ALL items) we call
 *     `recordSyncFailure` so the IntegrationStatus row + audit log
 *     reflect the burst, and so the persistent-failure threshold can
 *     trip an admin alert.
 *   - On full success we call `recordSyncSuccess` to clear the streak.
 *   - If the connection is parked at `error_reauth` we short-circuit
 *     immediately — the user has to reconnect first.
 */
export async function syncUserMeasurements(
  userId: string,
  opts: { fullSync?: boolean } = {},
): Promise<SyncWriteResult> {
  // Park: if the last burst said reauth_required, do nothing until
  // the OAuth callback flips state back to "connected". The run wrote
  // nothing AND did not complete, so it reports as a failure — a bare 0
  // read as "nothing new", which is how a parked connection could keep
  // answering with a green tick.
  if (await isReauthRequired(userId, "withings")) {
    getEvent()?.addWarning(
      `withings sync skipped for ${userId}: parked at error_reauth`,
    );
    return { imported: 0, failed: true };
  }

  const tokenInfo = await getValidToken(userId);
  // Note: getValidToken already calls recordSyncFailure on the refresh
  // path, so we don't double-record here.
  if (!tokenInfo) return { imported: 0, failed: true };

  const connection = await prisma.withingsConnection.findUnique({
    where: { userId },
  });
  // No connection row is not a failure — there is nothing to sync.
  if (!connection) return { imported: 0, failed: false };

  const { startDate, updatedSince } = measureReadWindow(
    connection.lastSyncedAt,
    WITHINGS_INCREMENTAL_OVERLAP_MS,
    opts.fullSync,
  );

  // Withings API plans (2026-10-12): a request naming one meastype outside the
  // account's plan is refused whole with 277. Leave out what the plan refused
  // last time (unless the weekly re-probe is due), and let `requestWithinPlan`
  // narrow the request if the plan refuses something new. A refused run never
  // reaches the watermark stamp below, so the run after this fix reads the
  // whole gap since the last good sync.
  const now = new Date();
  const planState = parseWithingsApiPlanState(connection.apiPlanState);
  const reprobed = isPlanReprobeDue(planState.measures, now);
  const skip = planSkipFor(planState.measures, now);
  const requested = WITHINGS_MEASTYPES.filter((t) => !skip.includes(t));

  let plan: WithinPlanResult<number, WithingsMeasure>;
  try {
    plan = await requestWithinPlan({
      keys: requested,
      knownGated: WITHINGS_ADVANCED_MEASTYPES,
      fetch: (measTypes) =>
        fetchMeasurements(tokenInfo.accessToken, startDate, undefined, {
          measTypes,
          updatedSince,
        }),
    });
  } catch (err) {
    await recordWithingsSyncFailure(userId, err, WITHINGS_LEG_MEASURES);
    throw err;
  }
  if (
    shouldPersistPlanLeg({
      gated: plan.gated,
      reprobed,
      acceptedAny: plan.acceptedAny,
    })
  ) {
    try {
      await persistWithingsPlanLeg(userId, "measures", {
        unavailable: [...skip, ...plan.unavailable].sort((a, b) => a - b),
        checkedAt: planCheckedAtFor(planState.measures, reprobed, now),
      });
    } catch (err) {
      // Losing the memory only costs a refused round trip next run.
      getEvent()?.addWarning(`withings: plan state write failed: ${err}`);
    }
  }
  if (plan.gated) {
    annotate({
      action: {
        name: "withings.sync.plan_gated",
        details: {
          unavailable: plan.unavailable,
          unverified: plan.unverified,
          requests: plan.requests,
          acceptedAny: plan.acceptedAny,
        },
      },
    });
  }
  if (!plan.acceptedAny) {
    // Nothing was read: either plan memory left nothing to ask for, or every
    // request was refused. Every plan carries weight and blood pressure, so a
    // run where all of it was refused is a fault upstream, not a plan answer.
    // Nothing is remembered (above), the watermark stays where it is so the
    // next run reads the whole gap, and the run reports that it did not land.
    // It stays off the failure ledger like every other 277: a plan answer must
    // never climb the strike ladder or park the connection.
    getEvent()?.addWarning(
      requested.length === 0
        ? "withings: plan memory left no measure type to request"
        : "withings: every measure request was refused with 277",
    );
    annotate({
      action: {
        name: "withings.sync.plan_nothing_read",
        details: { requested: requested.length, requests: plan.requests },
      },
    });
    return { imported: 0, failed: true };
  }
  const fetched = plan.results;

  // The app's own plausibility band applies to a provider reading exactly as
  // it applies to a typed one. A remote that reports a pulse in the millions
  // is reporting a decode slip, not a heartbeat, and the row would poison
  // every mean and personal band derived from it. Refuse it here, before the
  // update branch below can overwrite a good stored value with it.
  const measures = dropImplausibleMeasurements("withings", fetched, (m) => ({
    type: m.type,
    value: m.value,
  }));

  let imported = 0;
  // v1.4.39.1 — track every (type, measuredAt) we touched so the
  // persistent rollup tier can be re-folded at the end of the sync.
  // Pre-fix, Withings-ingested BP / weight / pulse / body-fat rows
  // skipped the rollup write hook entirely: subsequent dashboard chart
  // fetches with `source=rollup` saw fewer DAY buckets than the live
  // measurements table, painting the "Noch nicht genug Daten" empty
  // state for the 30-day range on accounts whose recent data only came
  // through Withings. We collect first, fold once at the end so a 100-
  // row monthly catch-up costs at most ~N (type, day) recomputes rather
  // than N per-row hooks. Best-effort: a populator hiccup never fails
  // the user's sync. Only readings this run inserted or changed count as
  // touched: a re-read reading that is already stored dirties nothing.
  const touched: Array<{ type: MeasurementType; measuredAt: Date }> = [];
  const insertedArrivals: Array<{
    id: string;
    type: MeasurementType;
    measuredAt: Date;
  }> = [];

  // v1.28.39 — hold-watermark-on-hard-failure (mirrors google-health's
  // `hardFailStorage` verdict). A per-row write that HARD-fails
  // (anything but a benign P2002 idempotent-write collision) must not let
  // `lastSyncedAt` advance past the unpersisted reading — the 10-min overlap
  // window would otherwise never re-cover it and the reading is stranded
  // forever. Track any hard failure so the watermark stamp + `recordSyncSuccess`
  // below are held and the failure is recorded for the next tick to retry.
  let anyRowFailed = false;
  let firstRowError: unknown = null;

  // The run reads a window (the whole history on a full sync) and most of it
  // is usually stored already. One read of the stored rows in that window
  // splits it three ways: unchanged (nothing to write, nothing to refold),
  // changed or tombstoned (an update), and new (one batched insert). The
  // per-row `findFirst` + `update` this replaced cost two round trips per
  // reading and marked every re-read day dirty, which is where a full sync's
  // forty seconds went.
  const latest = new Map<string, (typeof measures)[number]>();
  for (const m of measures) {
    latest.set(`${m.type}|${m.measuredAt.getTime()}`, m);
  }
  const incoming = [...latest.values()];
  const existingByKey = new Map<
    string,
    { id: string; value: number; deletedAt: Date | null }
  >();
  if (incoming.length > 0) {
    let first = incoming[0]!.measuredAt;
    let last = first;
    for (const m of incoming) {
      if (m.measuredAt < first) first = m.measuredAt;
      if (m.measuredAt > last) last = m.measuredAt;
    }
    const stored = await prisma.measurement.findMany({
      where: {
        userId,
        source: "WITHINGS",
        sleepStage: null,
        type: {
          in: [...new Set(incoming.map((m) => m.type as MeasurementType))],
        },
        measuredAt: { gte: first, lte: last },
      },
      select: {
        id: true,
        type: true,
        measuredAt: true,
        value: true,
        deletedAt: true,
      },
    });
    for (const row of stored) {
      existingByKey.set(`${row.type}|${row.measuredAt.getTime()}`, row);
    }
  }

  const toCreate: typeof incoming = [];
  for (const m of incoming) {
    const measType = m.type as MeasurementType;
    const existing = existingByKey.get(`${m.type}|${m.measuredAt.getTime()}`);
    if (!existing) {
      toCreate.push(m);
      continue;
    }
    // Unchanged and live: nothing written, nothing counted.
    if (existing.value === m.value && existing.deletedAt === null) continue;
    try {
      await prisma.measurement.update({
        where: { id: existing.id },
        // `deletedAt: null` is a no-op on a live row, a deliberate
        // RESURRECTION on a tombstoned one — Withings is the source of
        // truth for its own rows, so a re-fetched measure brings the row
        // back (mirrors Google / Fitbit).
        data: { value: m.value, deletedAt: null },
      });
      touched.push({ type: measType, measuredAt: m.measuredAt });
      imported++;
    } catch (err) {
      // A genuine write failure strands this reading. Flag the cycle so the
      // watermark is held and the next scheduled tick refetches the overlap
      // window and retries.
      anyRowFailed = true;
      if (firstRowError === null) firstRowError = err;
      getEvent()?.addWarning(`Failed to update measure: ${err}`);
    }
  }

  // New readings in one statement per chunk. `skipDuplicates` absorbs the
  // idempotent-write race the unique index serialises (a concurrent webhook
  // run inserting the same reading): that row is present and nothing is lost,
  // exactly the P2002 the per-row path caught and ignored.
  for (let i = 0; i < toCreate.length; i += 1_000) {
    const chunk = toCreate.slice(i, i + 1_000);
    try {
      const created = await prisma.measurement.createManyAndReturn({
        data: chunk.map((m) => ({
          userId,
          type: m.type as MeasurementType,
          value: m.value,
          unit: getUnitForType(m.type),
          measuredAt: m.measuredAt,
          source: "WITHINGS" as const,
        })),
        skipDuplicates: true,
        select: { id: true, type: true, measuredAt: true },
      });
      for (const row of created) {
        insertedArrivals.push(row);
        touched.push({ type: row.type, measuredAt: row.measuredAt });
      }
      imported += created.length;
      if (created.length < chunk.length) {
        getEvent()?.addWarning(
          `Withings measure insert skipped ${chunk.length - created.length} rows already present (idempotent race)`,
        );
      }
    } catch (err) {
      anyRowFailed = true;
      if (firstRowError === null) firstRowError = err;
      getEvent()?.addWarning(`Failed to insert measures: ${err}`);
    }
  }

  // The shared tail: arrivals, the rollup fold, the read caches back to the
  // earliest touched reading and the touched status cards. The dashboard
  // snapshot is evicted too: this server-side sync produces no client
  // mutation event, so its cached body would otherwise outlive the import.
  await afterProviderWrite({
    userId,
    provider: "withings",
    touched,
    arrivals: { rows: insertedArrivals, source: "withings" },
    evictDashboard: true,
  });

  // v1.28.39 — HOLD the watermark on any hard row failure. Implements the
  // documented status-tracking contract above ("downstream measurement-upsert
  // that fails ALL items → recordSyncFailure"), extended to a partial hard
  // failure: a single hard-failed row must not advance `lastSyncedAt` past the
  // reading it failed to persist, or the 10-min overlap window loses it. Record
  // the failure (classified transient by default → the connection stays live
  // and the next tick retries from the un-advanced watermark) and return
  // WITHOUT stamping the watermark or success. The rows that DID write kept
  // their rollup recompute above.
  if (anyRowFailed) {
    annotate({
      action: {
        name: "withings.sync.watermark_held",
        details: { imported },
      },
    });
    await recordWithingsSyncFailure(
      userId,
      firstRowError ?? new Error("Withings measure row write failed"),
      WITHINGS_LEG_MEASURES,
    );
    return { imported, failed: true };
  }

  // Types the probe budget could not resolve were not read this run. Moving
  // the watermark past them would drop their readings in this window for
  // good, so it stays put until a run reads (or proves refused) every type.
  // Re-reading the accepted types is idempotent.
  // The same holds for a core type left out on the strength of plan memory:
  // that memory may be wrong, and the re-probe must find the window intact.
  const skippedCore = skip.filter((t) => WITHINGS_CORE_MEASTYPES.includes(t));
  const holdWatermark = plan.unverified.length > 0 || skippedCore.length > 0;
  if (holdWatermark) {
    annotate({
      action: {
        name: "withings.sync.plan_watermark_held",
        details: { unverified: plan.unverified, skippedCore },
      },
    });
  } else {
    await prisma.withingsConnection.update({
      where: { userId },
      data: { lastSyncedAt: now },
    });
  }

  // Record success — even when measures.length === 0, completing the
  // round-trip is the signal "the connection is healthy". A user who
  // doesn't weigh themselves for a week shouldn't see "error" on
  // their settings page.
  await recordSyncSuccess(userId, "withings", {
    leg: WITHINGS_LEG_MEASURES,
  });

  return { imported, failed: false };
}

/**
 * Map a Withings response classification onto the `FailureKind` carried
 * into `recordSyncFailure`. Pure function — no IO, no state.
 *
 *   `success`         → not a failure; callers must not invoke this.
 *   `transient`       → `transient` (retry next sync)
 *   `reauth_required` → `reauth_required` (park at `error_reauth`)
 *   `persistent`      → `persistent` (audited; next sync still runs)
 */
/**
 * v1.4.42 — shared failure-recording shape for the two Withings sync
 * catch-blocks. The typed `WithingsApiError` carries the classification
 * verdict directly; `classifyError`'s regex fallback handles plain
 * `Error` instances (e.g. a pg-boss job retry that lost the prototype
 * during the JSON round-trip).
 */
/**
 * The four Withings sync legs. Each runs on its own cron at its own minute and
 * writes the SAME `(user, withings)` ledger row, so a failure has to say which
 * leg it came from — otherwise the next sibling to succeed clears an error it
 * did not cause, which is what kept a broken leg invisible.
 */
export type WithingsSyncLeg = "measures" | "activity" | "sleep" | "ecg";

export const WITHINGS_LEG_MEASURES: WithingsSyncLeg = "measures";
export const WITHINGS_LEG_ACTIVITY: WithingsSyncLeg = "activity";
export const WITHINGS_LEG_SLEEP: WithingsSyncLeg = "sleep";
export const WITHINGS_LEG_ECG: WithingsSyncLeg = "ecg";

export async function recordWithingsSyncFailure(
  userId: string,
  err: unknown,
  leg: WithingsSyncLeg,
): Promise<void> {
  // A plan refusal (277) is a limit on the developer app, not a failure of the
  // connection. It never enters the ledger, so no path that forgets to handle
  // it can climb the strike ladder or park every leg over it.
  if (isPlanGatedError(err)) {
    annotate({
      meta: { withings_plan_gated_unhandled: { leg } },
    });
    return;
  }
  const message = err instanceof Error ? err.message : String(err);
  await recordSyncFailure({
    userId,
    integration: "withings",
    kind: classificationToFailureKind(classifyError(err)),
    message,
    leg,
    errorCode:
      err instanceof WithingsApiError
        ? err.withingsStatus?.toString()
        : extractWithingsStatus(message),
  });
}

export function classificationToFailureKind(
  classification: WithingsClassification,
): FailureKind {
  switch (classification) {
    case "reauth_required":
      return "reauth_required";
    case "persistent":
      return "persistent";
    case "transient":
      return "transient";
    case "success":
      // Defensive: a caller asking for the FailureKind of a success
      // is a contract bug. Default to `transient` so the audit log
      // still surfaces the bug rather than silently ignoring it.
      return "transient";
  }
}

/**
 * Withings status codes that indicate a permanent-revoke condition
 * (the refresh_token will not work again — the user has to redo OAuth).
 *
 * Documented values per
 * https://developer.withings.com/api-reference#tag/oauth2/operation/oauth2-getaccesstoken :
 *
 *   100 → "Authentication failed"
 *   101 → "Invalid token"
 *   102 → "User does not exist"
 *   200..299 → various OAuth/grant failures (treated as reauth-required
 *              by Withings' own libraries)
 *
 * The error message format from `refreshAccessToken()` is
 * "Withings refresh error: <status> - <error>".
 *
 * v1.4.42 — superseded for new code paths by
 * `classifyError`/`classifyWithingsResponse` in `response-classifier.ts`.
 * Kept for the W17b/c sync-activity + sync-sleep catch-blocks that
 * haven't yet been migrated; both paths now also benefit from the
 * typed-error throw upstream because `classifyError` falls back to the
 * same regex.
 */
export function isWithingsRefreshReauthFailure(message: string): boolean {
  const status = extractWithingsStatus(message);
  if (!status) return false;
  const n = Number.parseInt(status, 10);
  if (!Number.isFinite(n)) return false;
  if (n === 100 || n === 101 || n === 102) return true;
  // 277 is the API-plan refusal: a limit on the developer app, not a grant.
  if (n === WITHINGS_PLAN_GATED_STATUS) return false;
  if (n >= 200 && n <= 299) return true;
  return false;
}

export function extractWithingsStatus(message: string): string | undefined {
  // Captures the digit run after "Withings <verb> error:" — same shape
  // exchangeCode and refreshAccessToken use.
  const m = /Withings\s+\w+\s+error:\s*(\d+)/.exec(message);
  return m?.[1];
}
