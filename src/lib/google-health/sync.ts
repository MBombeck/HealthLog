import { prisma } from "@/lib/db";
import { annotate, getEvent } from "@/lib/logging/context";
import { recordSyncSuccess } from "@/lib/integrations/status";
import { noteBackfillFailure } from "@/lib/integrations/page-walk";
import { afterProviderBackfill } from "@/lib/integrations/sync-kit/after-write";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import {
  runWithGoogleHealthClientOutcome,
  runWithGoogleHealthStop,
  type GoogleHealthClientOutcome,
} from "./budget";
import { syncUserActivity } from "./sync-activity";
import { syncUserMetrics } from "./sync-metrics";
import { syncUserSleep } from "./sync-sleep";
import { syncUserWorkout } from "./sync-workout";
import { withGoogleHealthSyncLock } from "./sync-lock";
import { healUnknownGoogleHealthAccountId } from "./account-id-heal";
import {
  GOOGLE_HEALTH_INTEGRATION_KEY,
  getValidToken,
  incrementalStart,
  intradayOverlapMs,
  markSynced,
  runWithGoogleHealthSyncCycle,
  type GoogleHealthResourceSyncOptions,
} from "./sync-core";
import {
  startGoogleHealthSyncProgress,
  updateGoogleHealthSyncProgress,
  type GoogleHealthReasonCode,
  type GoogleHealthResourceOutcome,
  type GoogleHealthResourceStatus,
  type GoogleHealthSyncState,
} from "./sync-progress";

export interface GoogleHealthSyncResult {
  runId?: string;
  state?: GoogleHealthSyncState;
  imported: number;
  failed: boolean;
  resources?: GoogleHealthResourceOutcome[];
  /**
   * Set when nothing ran because another run for this account holds the
   * account's sync lock (a backfill, the hourly poll, a manual trigger).
   * `failed` is true alongside it so a caller that ignores the flag cannot
   * mistake the skipped run for a clean one.
   */
  busy?: true;
}

/**
 * Whether an account's Google Health connection is parked for a reason no
 * retry can fix, so the run is not attempted.
 *
 * `parked` (a persistent failure older than a day) is one: it waits for the
 * operator or the user to resume it. `error_reauth` is one only when the
 * grant itself was refused: the token endpoint answered `invalid_grant` or
 * 401, which `getValidToken` marks on the connection as `needsReauth`. The
 * ledger also reaches `error_reauth` from a 401 on a data request, and that
 * one says nothing certain about the grant: an access token that expired
 * part-way through a long walk produced it, with a refresh token that was
 * still valid, and the account stayed parked until it was reconnected by
 * hand (#1194). Such a connection is not parked here; the next run refreshes
 * the token first, a refresh that works clears the state when the run
 * completes, and a refresh that is refused marks `needsReauth` and parks it
 * properly.
 */
export async function isGoogleHealthParked(userId: string): Promise<boolean> {
  const state = await ledgerState(userId);
  if (state === "parked") return true;
  if (state !== "error_reauth") return false;
  const connection = await prisma.googleHealthConnection.findUnique({
    where: { userId },
    select: { needsReauth: true },
  });
  return connection?.needsReauth !== false;
}

async function ledgerState(userId: string): Promise<string | null> {
  const row = await prisma.integrationStatus.findUnique({
    where: {
      userId_integration: {
        userId,
        integration: GOOGLE_HEALTH_INTEGRATION_KEY,
      },
    },
    select: { state: true },
  });
  return row?.state ?? null;
}

/** Options for one `syncUserGoogleHealth` run. */
export interface GoogleHealthSyncOptions {
  fullSync?: boolean;
  /**
   * How long to wait for another run of this account to let go of the
   * account's sync lock. Zero (the default) answers `busy` at once.
   */
  waitForLockMs?: number;
  /**
   * The caller's time limit, asked before every request once the run holds
   * the account (the hourly job's expiry). A walk that is told to stop ends
   * there and reports itself truncated: the cycle is not stamped, so the next
   * run reads the rest from the same watermark. Not for the backfill, which
   * sets its own limits around the whole run.
   */
  shouldStop?: () => boolean;
}

/** The outcome of a resource that threw before it could report its counts. */
function failedOutcome(
  resource: string,
  reasonCode: GoogleHealthReasonCode,
  rest: Partial<GoogleHealthResourceOutcome> = {},
): GoogleHealthResourceOutcome {
  return {
    resource,
    pages: 0,
    fetched: 0,
    mapped: 0,
    written: 0,
    status: "failed",
    durationMs: 0,
    truncated: false,
    reasonCode,
    ...rest,
  };
}

function terminalResourceOutcome(
  resource: string,
  imported: number,
  outcome: GoogleHealthClientOutcome,
  durationMs: number,
): GoogleHealthResourceOutcome {
  const written = outcome.written || imported;
  const mapped = outcome.mapped || imported;
  const fetched = outcome.fetched || imported;
  const pages = outcome.pages || (fetched > 0 ? 1 : 0);
  const status: GoogleHealthResourceStatus = outcome.truncated
    ? "truncated"
    : outcome.reasonCode
      ? written > 0
        ? "partial"
        : "failed"
      : fetched === 0 && written === 0
        ? "empty"
        : "complete";
  return {
    resource,
    pages,
    fetched,
    mapped,
    written,
    status,
    durationMs,
    truncated: outcome.truncated,
    reasonCode: outcome.reasonCode,
  };
}

/**
 * Full per-user sync across every Google Health resource. The incremental
 * watermark is snapshotted once, every leaf receives the same lower bound, and
 * the connection is stamped only after a non-degenerate cycle completes.
 */
export async function syncUserGoogleHealth(
  userId: string,
  opts: GoogleHealthSyncOptions = {},
): Promise<GoogleHealthSyncResult> {
  if (await isGoogleHealthParked(userId)) {
    getEvent()?.addWarning(
      `google-health sync skipped for ${userId}: parked at error_reauth`,
    );
    return { state: "failed", imported: 0, failed: true, resources: [] };
  }

  const run = await withGoogleHealthSyncLock(
    userId,
    () => runGoogleHealthSyncCycle(userId, opts),
    { waitMs: opts.waitForLockMs ?? 0 },
  );
  if (!run.ran) {
    annotate({ meta: { "googleHealth.sync.busy": true } });
    return {
      state: "in_progress",
      imported: 0,
      failed: true,
      resources: [],
      busy: true,
    };
  }
  return run.result;
}

/** One sync cycle, run while holding the account's sync lock. */
async function runGoogleHealthSyncCycle(
  userId: string,
  opts: GoogleHealthSyncOptions,
): Promise<GoogleHealthSyncResult> {
  const cycleStartedAt = new Date();
  const connection = await prisma.googleHealthConnection.findUnique({
    where: { userId },
    select: { lastSyncedAt: true, googleUserId: true },
  });
  if (!connection) {
    return { state: "failed", imported: 0, failed: true, resources: [] };
  }

  // A connection held at `error_reauth` by a data request's 401 (see
  // `isGoogleHealthParked`) gets a fresh token before anything else: the
  // refresh is the one call that can tell an expired access token from a
  // revoked grant. Refused, it records the reauth and the run stops here.
  if ((await ledgerState(userId)) === "error_reauth") {
    const probe = await runWithGoogleHealthSyncCycle(() =>
      getValidToken(userId, { forceRefresh: true }),
    );
    if (!probe.result) {
      return { state: "failed", imported: 0, failed: true, resources: [] };
    }
  }

  const progress = await startGoogleHealthSyncProgress(userId);
  const persistProgress = async (
    state: GoogleHealthSyncState,
    imported: number,
    failed: boolean,
    resources: GoogleHealthResourceOutcome[],
  ): Promise<void> => {
    await updateGoogleHealthSyncProgress(userId, progress.runId, {
      state,
      startedAt: progress.startedAt,
      imported,
      failed,
      resources,
    }).catch((err) => {
      getEvent()?.addWarning(
        `google-health progress write failed for ${userId}: ${err}`,
      );
    });
  };

  const start = incrementalStart(connection.lastSyncedAt, {
    fullSync: opts.fullSync,
  });
  const intradayStart = incrementalStart(connection.lastSyncedAt, {
    fullSync: opts.fullSync,
    overlapMs: intradayOverlapMs(
      connection.lastSyncedAt,
      await resolveUserTimezone(userId),
    ),
  });
  const resourceOpts: GoogleHealthResourceSyncOptions = {
    fullSync: opts.fullSync,
    start,
    intradayStart,
    deferRollup: opts.fullSync === true,
  };
  const resources = [
    { name: "workout", fn: syncUserWorkout },
    { name: "sleep", fn: syncUserSleep },
    { name: "activity", fn: syncUserActivity },
    { name: "dense-heart-rate", fn: syncUserMetrics },
  ];

  const runResources = async () => {
    let total = 0;
    let anyFailed = false;
    const resourceOutcomes: GoogleHealthResourceOutcome[] = [];
    for (const { name, fn } of resources) {
      const startedAt = performance.now();
      try {
        const tracked = await runWithGoogleHealthClientOutcome(() =>
          fn(userId, resourceOpts),
        );
        total += tracked.result;
        const outcome = terminalResourceOutcome(
          name,
          tracked.result,
          tracked.outcome,
          Math.trunc(performance.now() - startedAt),
        );
        resourceOutcomes.push(outcome);
        if (
          outcome.status === "failed" ||
          outcome.status === "partial" ||
          outcome.status === "truncated"
        ) {
          anyFailed = true;
        }
      } catch (err) {
        anyFailed = true;
        noteBackfillFailure(err);
        const durationMs = Math.trunc(performance.now() - startedAt);
        resourceOutcomes.push(
          failedOutcome(name, "collection_failed", { durationMs }),
        );
        getEvent()?.addWarning(
          `google-health ${name} sync failed for ${userId}: ${err}`,
        );
      }
      await persistProgress("in_progress", total, anyFailed, resourceOutcomes);
    }
    return { total, anyFailed, resources: resourceOutcomes };
  };
  const shouldStop = opts.shouldStop;
  const cycle = await runWithGoogleHealthSyncCycle(() =>
    shouldStop
      ? runWithGoogleHealthStop(shouldStop, runResources)
      : runResources(),
  );

  const total = cycle.result.total;
  let anyFailed = cycle.result.anyFailed || cycle.hardFailures.length > 0;
  const resourceOutcomes = cycle.result.resources;

  if (opts.fullSync && cycle.deferredRollupKeys.length > 0) {
    try {
      await afterProviderBackfill({
        userId,
        provider: "google-health",
        keys: cycle.deferredRollupKeys,
      });
    } catch (err) {
      anyFailed = true;
      const touched = cycle.deferredRollupKeys.length;
      resourceOutcomes.push(
        failedOutcome("rollup", "rollup_failed", {
          fetched: touched,
          mapped: touched,
          written: total,
        }),
      );
      getEvent()?.addWarning(
        `google-health: backfill rollup recompute failed for ${userId}: ${err}`,
      );
    }
  }

  const allSoftSkipped = cycle.softSkipCount >= resources.length && total === 0;
  const truncated = resourceOutcomes.some((resource) => resource.truncated);
  const failed = anyFailed || allSoftSkipped || truncated;

  if (!failed) {
    await markSynced(userId, cycleStartedAt);
    await recordSyncSuccess(userId, GOOGLE_HEALTH_INTEGRATION_KEY);
    await healUnknownGoogleHealthAccountId(userId, connection.googleUserId);
  }

  // Background-sync posture (mirrors the Fitbit tail): mark the per-user
  // analytics / correlations / targets / achievements cells stale so the
  // imported rows reach the cached readers before their TTL lapses — the
  // correlations route documents exactly this invariant. Fires on a
  // partial failure too: rows that DID land must not stay invisible.
  if (total > 0) {
    invalidateUserMeasurements(userId);
  }

  annotate({
    action: { name: "googleHealth.sync", details: { imported: total, failed } },
  });
  const state: GoogleHealthSyncState = truncated
    ? "truncated"
    : failed
      ? total > 0
        ? "partial"
        : "failed"
      : total === 0
        ? "zero"
        : "complete";
  await persistProgress(state, total, failed, resourceOutcomes);
  return {
    runId: progress.runId,
    state,
    imported: total,
    failed,
    resources: resourceOutcomes,
  };
}

/** Bounded fan-out width for the hourly Google Health cohort poll. */
export const GOOGLE_HEALTH_POLL_CONCURRENCY = 4;
