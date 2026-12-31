/**
 * v1.10.0 — computed scores (WX-C). The Recovery score ENGINE + persistence.
 *
 * This is the PERSISTING counterpart to the compute-on-read `READINESS`
 * derived engine (`src/lib/insights/derived/readiness.ts`). The derived
 * engine answers a live request with a `Derived<T>`; this module reuses that
 * exact math and writes the result as a queryable / chartable /
 * iOS-readable `Measurement` row so the score has the same first-class
 * storage shape as a vital — a daily 0–100 series the dashboard, charts, and
 * the native client can read without recomputing.
 *
 * The row is:
 *   - `type   = RECOVERY_SCORE`
 *   - `source = COMPUTED`        (server-owned; a client can never POST it)
 *   - `unit   = "score"`         (the canonical unit; see `validations/measurement`)
 *   - `value  = 0..100`          (plausibility-pinned to {min:0, max:100})
 *   - `externalId = recovery:YYYY-MM-DD` (the per-day idempotency key)
 *
 * Idempotent per user per day: a re-run upserts on
 * `(userId, type, source, externalId)` rather than minting a duplicate, so
 * the nightly job is safe to re-fire and a same-day re-compute (e.g. after a
 * late watch sync) overwrites the day's score in place.
 *
 * Honest confidence: the score is only stored when the underlying readiness
 * blend reaches its minimum-component floor (`READINESS_MIN_COMPONENTS`).
 * Below that the engine returns `insufficient` and NO row is written — the
 * series never carries a headline derived from 1-of-N signals.
 *
 * Standard / framing: RHR elevation + HRV (SDNN) suppression as recovery
 * markers — Plews et al. 2013, Sports Medicine 43(9):773–781; Buchheit 2014,
 * Frontiers in Physiology 5:73 (same lineage as the READINESS derived
 * engine). The score is descriptive — a daily wellness proxy, NOT a clinical
 * or training-recovery assessment.
 *
 * Same formula as the live READINESS and, for a day that has ended, the same
 * number its score page works out: the night of the wake day against the
 * person's baselines at the end of that day. A night that syncs after the
 * nightly pass, or is corrected later, scores its day again
 * (`daily-results/refresh.ts`); until its night is in, a day has no row. It
 * is HealthLog's own readiness, never a device's recovery (`isProxyRecovery`
 * in `derived/recovery-resolve.ts`). The doctor report, the clinician view
 * and the FHIR export list it as its own row, "Readiness (HealthLog)", apart
 * from any device's recovery for the same window, and never average the two.
 *
 * The row of a wake day is filed under the day before it (`wakeDayKeyOf`).
 *
 * Server-only — never call this on a page visit. It runs from the worker
 * (`src/lib/jobs/recovery-score.ts`, `src/lib/jobs/daily-results.ts`).
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { computeReadiness } from "@/lib/insights/derived/readiness";
import { loadBaselineProfile } from "@/lib/insights/derived/baseline";
import { DAILY_RESULT_INPUTS } from "@/lib/insights/daily-results/inputs";
import {
  inputWasTouched,
  keepScoreRow,
  scoreDayOf,
  scoreStamp,
  storeScoreRow,
  type ScoreRowOutcome,
} from "@/lib/insights/score-row";
import { MS_PER_DAY } from "@/lib/time-constants";
import { shiftDateKey } from "@/lib/tz/format";

/** The per-day idempotency-key prefix for a stored Recovery score row. */
export const RECOVERY_SCORE_EXTERNAL_ID_PREFIX = "recovery:";

export interface PersistRecoveryResult {
  outcome: ScoreRowOutcome;
  /** The persisted score, or null when insufficient. */
  score: number | null;
}

/**
 * Compute + store the readiness of one wake day, read at the end of that day
 * or at `now` while it lasts. Only a blend whose inputs are all of that day is
 * its readiness; anything else is no score, and one stored earlier is taken
 * back when a reading of that night or day was deleted.
 *
 * `loadLost` says that the training load before this day cannot be read any
 * more (a restore on another server brings the strain scores and not the
 * impulses behind them). A blend without it is another number, so a stored one
 * stays until a reading of its own night or day changes.
 */
export async function persistRecoveryScore(
  prisma: PrismaClient,
  userId: string,
  wakeDay: string,
  tz: string,
  now: Date,
  opts: { loadLost?: boolean } = {},
): Promise<PersistRecoveryResult> {
  const readAt = new Date();
  const wake = scoreDayOf(wakeDay, tz);
  const readings = {
    userId,
    types: DAILY_RESULT_INPUTS.readiness,
    // The night began on the evening before.
    from: new Date(wake.start.getTime() - MS_PER_DAY),
    to: wake.end,
  };
  const row = {
    userId,
    type: "RECOVERY_SCORE" as const,
    externalIdPrefix: RECOVERY_SCORE_EXTERNAL_ID_PREFIX,
    day: { key: shiftDateKey(wakeDay, -1), tz },
    readAt,
  };
  if (opts.loadLost) {
    const live = await prisma.measurement.findFirst({
      where: {
        userId,
        type: row.type,
        source: "COMPUTED",
        externalId: `${row.externalIdPrefix}${row.day.key}`,
        deletedAt: null,
      },
      select: { value: true, statsComputedAt: true, updatedAt: true },
    });
    if (
      live &&
      !(await inputWasTouched(prisma, {
        ...readings,
        since: scoreStamp(live),
        or: "changed",
      }))
    ) {
      await keepScoreRow(prisma, row);
      return { outcome: "kept", score: live.value };
    }
  }
  const profile = await loadBaselineProfile(prisma, userId);
  const dayEnd = wake.end.getTime() - 1;
  // The readiness blend of resting pulse, HRV, sleep and respiratory rate IS
  // the recovery model, so the two surfaces cannot drift apart.
  const readiness = await computeReadiness(userId, profile, {
    now: new Date(Math.min(dayEnd, now.getTime())),
    tz,
    untilNow: true,
    toStore: true,
  });
  const score =
    readiness.status === "ok" && readiness.value.fresh
      ? readiness.value.score
      : null;
  const outcome = await storeScoreRow(prisma, {
    ...row,
    score,
    mayRemove: (since) => inputWasTouched(prisma, { ...readings, since }),
  });
  return { outcome, score };
}
