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
 * Same formula as the live READINESS, not the same number: the job runs at
 * 04:45, usually before the night's sleep has synced, so the stored row often
 * rests on the previous night. It is HealthLog's own readiness, never a
 * device's recovery (`isProxyRecovery` in `derived/recovery-resolve.ts`).
 * The doctor report, the clinician view and the FHIR export list it as its
 * own row, "Readiness (HealthLog)", apart from any device's recovery for the
 * same window, and never average the two.
 *
 * Server-only — never call this on a page visit. It runs from the nightly
 * pg-boss job in `src/lib/jobs/recovery-score.ts`.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { computeReadiness } from "@/lib/insights/derived/readiness";
import { loadBaselineProfile } from "@/lib/insights/derived/baseline";
import {
  scoreExternalId,
  scoreMeasuredAt,
  upsertScoreRow,
} from "@/lib/insights/score-row";

/** The per-day idempotency-key prefix for a stored Recovery score row. */
export const RECOVERY_SCORE_EXTERNAL_ID_PREFIX = "recovery:";

/** The full `externalId` for a given run's Recovery score row. */
export function recoveryExternalId(now: Date): string {
  return scoreExternalId(RECOVERY_SCORE_EXTERNAL_ID_PREFIX, now);
}

/** The canonical timestamp a stored Recovery row carries (noon UTC, scored day). */
export function recoveryMeasuredAt(now: Date): Date {
  return scoreMeasuredAt(now);
}

export interface PersistRecoveryResult {
  /** "stored" when a row was upserted; "insufficient" when the blend gated. */
  outcome: "stored" | "insufficient";
  /** The persisted score, or null when insufficient. */
  score: number | null;
}

/**
 * Compute + persist one user's Recovery score for the `now` day. Upserts on
 * the `(userId, type, source, externalId)` key so a re-run overwrites the
 * day's row in place rather than duplicating it. Writes NOTHING when the
 * readiness blend is insufficient — no phantom score from too few signals.
 */
export async function persistRecoveryScore(
  prisma: PrismaClient,
  userId: string,
  now: Date,
): Promise<PersistRecoveryResult> {
  const profile = await loadBaselineProfile(prisma, userId);
  // The readiness blend of resting pulse, HRV, sleep and respiratory rate IS
  // the recovery model, so the two surfaces cannot drift apart.
  const readiness = await computeReadiness(userId, profile, {
    now,
    blendOnly: true,
  });
  const score = readiness.status === "ok" ? readiness.value.score : null;

  if (score === null) {
    return { outcome: "insufficient", score: null };
  }

  await upsertScoreRow(prisma, {
    userId,
    type: "RECOVERY_SCORE",
    externalIdPrefix: RECOVERY_SCORE_EXTERNAL_ID_PREFIX,
    score,
    now,
  });

  return { outcome: "stored", score };
}
