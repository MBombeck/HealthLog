/**
 * The per-workout Activity Insight worker.
 *
 * Dispatched by the data-arrival spine when a workout genuinely LANDS. There is
 * no other trigger and there is deliberately no regenerate button: a per-workout
 * provider button is a saturation surface, and a read path that could generate
 * would turn opening the workout list on a fresh install into a bill.
 *
 * The consequence is worth stating because it looks like a bug and is not: every
 * workout that predates this feature, and every workout re-synced from a
 * provider backfill, renders NO card, forever. That is the design. The spine's
 * recency classifier drops historical samples before anything is enqueued, the
 * upsert seams only emit for rows they actually created, and nothing on the read
 * side ever writes here.
 *
 * Five gates stand in front of the provider, in ascending cost order, and each
 * is a claim on its own rather than a layer of one claim:
 *
 *   1. modules   — `workouts` AND `insights` on
 *   2. duration  — at least ten minutes of session
 *   3. daily cap — at most four paragraphs generated today
 *   4. inputHash — the evidence is unchanged since the last paragraph
 *   5. budget    — the token ledger, inside `runStatusCompletion`
 *
 * Gate 3 and gate 4 both independently stop a device double-post, which is why
 * they are both here: the singleton queue key that would normally collapse a
 * burst is best-effort, and a lost singleton race is an ordinary event.
 *
 * Every business refusal RETURNS a status. It does not throw. pg-boss retries a
 * failed job, and retrying against a daily cap that does not move until midnight
 * is an unbounded loop. Only a genuine transient fault escapes to earn its
 * backed-off retries.
 */
import { randomUUID } from "node:crypto";

import type { Job } from "pg-boss";

import { AI_BUDGETS } from "@/lib/ai/ai-budgets";
import { encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import { openerArchetypeHint } from "@/lib/ai/prompts/opener-archetype";
import {
  getWorkoutInsightSystemPrompt,
  getWorkoutInsightUserPrompt,
  WORKOUT_INSIGHT_PROMPT_VERSION,
} from "@/lib/ai/prompts/workout-insight";
import { prisma } from "@/lib/db";
import { resolveUnitPreference } from "@/lib/measurements/display-transform";
import {
  canonicalWorkoutsInRange,
  readWorkoutsAroundRange,
} from "@/lib/workouts/canonical-read";
import type { Locale } from "@/lib/i18n/config";
import { resolveJobLocale } from "@/lib/i18n/job-locale";
import { finalizeStatusSummary } from "@/lib/insights/status-shared";
import { runStatusCompletion } from "@/lib/insights/status-provider";
import { jobDone, type JobOutcome } from "@/lib/jobs/job-outcome";
import { annotate } from "@/lib/logging/context";
import { withBackgroundEvent } from "@/lib/logging/background";
import { trackAiJob } from "@/lib/ai/job-failure/report";
import { aiCapabilityForJob } from "@/lib/ai/capabilities/gate";
import { userDayKey } from "@/lib/tz/format";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { buildWorkoutHrSeries } from "@/lib/workouts/hr-series";
import {
  buildWorkoutInsightEvidence,
  OWN_HISTORY_LOOKBACK_DAYS,
  OWN_HISTORY_MAX_ROWS,
} from "@/lib/workouts/insight-evidence";
import {
  MAX_INSIGHTS_PER_DAY,
  meetsDurationFloor,
  workoutInsightInputHash,
} from "@/lib/workouts/insight-gates";
import { ageInYears } from "@/lib/tz/date-only";
import { computeZones, parseWhoopZoneDurations } from "@/lib/workouts/zones";
import { userHrMax } from "@/lib/workouts/measured-hr-max";
import { isExcludedFromModels } from "@/lib/ai/model-exclusions";
import { readModelExclusions } from "@/lib/ai/coach/history-reach-read";

import {
  WORKOUT_INSIGHT_GENERATE_CONCURRENCY,
  WORKOUT_INSIGHT_GENERATE_QUEUE,
  type WorkoutInsightGeneratePayload,
} from "./workout-insight-generate-shared";
import { caughtAs, logCaught } from "@/lib/logging/signal";

export { WORKOUT_INSIGHT_GENERATE_CONCURRENCY, WORKOUT_INSIGHT_GENERATE_QUEUE };
export type { WorkoutInsightGeneratePayload };

const MS_PER_DAY = 86_400_000;
const WORKOUT_INSIGHT_CLAIM_LEASE_MS = 10 * 60_000;

type WorkoutInsightClaimResult =
  | { status: "claimed"; claimId: string; claimRowId: string }
  | {
      status: "skipped";
      reason: "already_claimed" | "already_attempted" | "daily_cap";
    };

type ClaimWorkoutInsightGenerationArgs = {
  userId: string;
  workoutId: string;
  localDate: string;
  now: Date;
};

/**
 * Which claim rows spend one of the day's slots.
 *
 * The claim row is the ledger. A slot is spent by every attempt that reached
 * the provider (completed or not, and whether or not its workout still exists:
 * deleting a workout nulls the claim's `workout_id` instead of removing the
 * row, so the delete cannot buy the slot back) plus every live lease that may
 * still reach the provider. A lease past its expiry that never invoked the
 * provider spent nothing and is reclaimable. Rows older than a week are
 * dropped by `workout-insight-claim-cleanup`.
 */
export function workoutInsightCapWhere({
  userId,
  localDate,
  staleBefore,
  excludeClaimRowId,
}: {
  userId: string;
  localDate: string;
  staleBefore: Date;
  excludeClaimRowId?: string;
}) {
  return {
    userId,
    localDate,
    ...(excludeClaimRowId ? { id: { not: excludeClaimRowId } } : {}),
    OR: [
      { providerInvokedAt: { not: null } },
      { claimId: { not: null }, claimedAt: { gte: staleBefore } },
    ],
  };
}

/**
 * Serialize the local-day capacity check with the durable claim insert.
 * PostgreSQL advisory transaction locks keep the count and write atomic across
 * every worker process; the unique workout key independently protects a
 * same-workout race that crosses a local-day boundary.
 */
export async function claimWorkoutInsightGeneration({
  userId,
  workoutId,
  localDate,
  now,
}: ClaimWorkoutInsightGenerationArgs): Promise<WorkoutInsightClaimResult> {
  const claimId = randomUUID();
  const staleBefore = new Date(now.getTime() - WORKOUT_INSIGHT_CLAIM_LEASE_MS);

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT pg_advisory_xact_lock(
        hashtext('workout-insight-workout'),
        hashtext(${workoutId})
      )::text AS locked
    `;
    await tx.$queryRaw`
      SELECT pg_advisory_xact_lock(
        hashtext(${userId}),
        hashtext(${localDate})
      )::text AS locked
    `;

    const existing = await tx.workoutInsightGenerationClaim.findUnique({
      where: { workoutId },
      select: {
        id: true,
        claimId: true,
        claimedAt: true,
        providerInvokedAt: true,
        completedAt: true,
      },
    });
    if (existing?.providerInvokedAt != null || existing?.completedAt != null) {
      return { status: "skipped", reason: "already_attempted" };
    }
    if (
      existing?.claimId != null &&
      existing.claimedAt != null &&
      existing.claimedAt >= staleBefore
    ) {
      return { status: "skipped", reason: "already_claimed" };
    }

    const spentToday = await tx.workoutInsightGenerationClaim.count({
      where: workoutInsightCapWhere({
        userId,
        localDate,
        staleBefore,
        excludeClaimRowId: existing?.id,
      }),
    });
    if (spentToday >= MAX_INSIGHTS_PER_DAY) {
      return { status: "skipped", reason: "daily_cap" };
    }

    if (existing) {
      const reclaimed = await tx.workoutInsightGenerationClaim.updateMany({
        where: {
          id: existing.id,
          userId,
          workoutId,
          providerInvokedAt: null,
          completedAt: null,
        },
        data: { localDate, claimId, claimedAt: now },
      });
      if (reclaimed.count !== 1) {
        return { status: "skipped", reason: "already_claimed" };
      }
      return { status: "claimed", claimId, claimRowId: existing.id };
    }

    const created = await tx.workoutInsightGenerationClaim.create({
      data: { userId, workoutId, localDate, claimId, claimedAt: now },
      select: { id: true },
    });
    return { status: "claimed", claimId, claimRowId: created.id };
  });
}

/**
 * The profile fields the evidence reads. `unitPreference` is there so lengths
 * reach the model in the reader's units, the same miles or kilometres the page
 * shows; the unit rides the evidence and therefore the input hash.
 */
const PROFILE_SELECT = {
  dateOfBirth: true,
  locale: true,
  sourcePriorityJson: true,
  unitPreference: true,
} as const;

/** The fields of an earlier same-sport session the own-history median reads. */
const HISTORY_SELECT = {
  id: true,
  source: true,
  startedAt: true,
  sportType: true,
  durationSec: true,
  avgHeartRate: true,
  totalDistanceM: true,
  totalEnergyKcal: true,
} as const;

/**
 * What one run did. `skipped` is a SUCCESS — the distinction is observability.
 */
export type WorkoutInsightOutcome =
  | { status: "skipped"; reason: string }
  | { status: "generated"; providerType: string; length: number };

/**
 * The session's heart rate for the evidence. With pulse kept from models
 * (`model-exclusions.ts`) there is no pulse-window curve and no HRmax; the
 * session's own stored series stays, it is part of the workout. The age
 * behind a predicted HRmax follows `anthropometrics`.
 */
async function workoutHrEvidence(
  userId: string,
  row: {
    startedAt: Date;
    endedAt: Date;
    durationSec: number;
    samples: { samples: unknown } | null;
  },
  now: Date,
  age: () => number | null,
) {
  const exclusions = await readModelExclusions(userId);
  const pulseKept = !isExcludedFromModels("pulse", exclusions);
  const hrSeries = await buildWorkoutHrSeries({
    userId,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    durationSec: row.durationSec,
    storedSamples: row.samples?.samples ?? null,
    now,
    pulseWindow: pulseKept,
  });
  const hrMax = pulseKept
    ? await userHrMax(
        userId,
        exclusions.tokens.has("anthropometrics") ? null : age(),
      )
    : null;
  return { hrSeries, hrMax };
}

/**
 * Generate one workout's paragraph. Owner-scoped throughout: `userId` comes
 * from the queue payload the spine wrote from an authenticated ingest, and it
 * is in the `where` of every read and every write below. There is no path here
 * that resolves a workout by id alone.
 */
export async function runWorkoutInsightGenerate(
  payload: WorkoutInsightGeneratePayload,
  now: Date = new Date(),
): Promise<WorkoutInsightOutcome> {
  const { userId, workoutId } = payload;
  if (!userId || !workoutId)
    return { status: "skipped", reason: "bad_payload" };

  // ── Gate 1: the `workoutInsights` capability ─────────────────────────────
  // The operator's switches (the master included, which this job never read
  // before), both owning modules (`workouts` is the domain, `insights` the
  // person's AI analysis switch), provider presence and consent, in one
  // answer, before any evidence is built. The chokepoint re-checks at the wire.
  const capability = await aiCapabilityForJob(userId, "workoutInsights");
  if (!capability.available) {
    const reason = capability.reason ?? "check_failed";
    annotate({
      action: { name: "workouts.insight.skipped" },
      meta: { workoutId, reason },
    });
    return { status: "skipped", reason };
  }

  const row = await prisma.workout.findFirst({
    where: { id: workoutId, userId },
    select: {
      id: true,
      sportType: true,
      startedAt: true,
      endedAt: true,
      durationSec: true,
      totalDistanceM: true,
      totalEnergyKcal: true,
      avgHeartRate: true,
      maxHeartRate: true,
      minHeartRate: true,
      elevationM: true,
      metadata: true,
      samples: { select: { samples: true } },
    },
  });
  // Gone between the emit and the run (a hard delete), or never ours.
  if (!row) return { status: "skipped", reason: "not_found" };

  // ── Gate 2: duration floor ───────────────────────────────────────────────
  // A four-minute walk has no zone distribution, no front/back-half story and
  // nothing to compare. Silence is the honest output.
  if (!meetsDurationFloor(row.durationSec)) {
    annotate({
      action: { name: "workouts.insight.skipped" },
      meta: { workoutId, reason: "too_short", durationSec: row.durationSec },
    });
    return { status: "skipped", reason: "too_short" };
  }

  const tz = await resolveUserTimezone(userId);

  // ── Gate 3: atomic ownership and hard daily cap ──────────────────────────
  // The capacity check and durable claim write are one serialized PostgreSQL
  // transaction. A count performed before the write would let concurrent
  // workouts all observe the same free slot and exceed the cap.
  const localDate = userDayKey(now, tz);
  const claim = await claimWorkoutInsightGeneration({
    userId,
    workoutId,
    localDate,
    now,
  });
  if (claim.status === "skipped") {
    annotate({
      action: { name: "workouts.insight.skipped" },
      meta: { workoutId, reason: claim.reason },
    });
    return { status: "skipped", reason: claim.reason };
  }

  const releaseClaim = async () => {
    await prisma.workoutInsightGenerationClaim.deleteMany({
      where: {
        id: claim.claimRowId,
        userId,
        workoutId,
        claimId: claim.claimId,
        providerInvokedAt: null,
        completedAt: null,
      },
    });
  };
  const finishTerminalAttempt = async () => {
    await prisma.workoutInsightGenerationClaim.updateMany({
      where: {
        id: claim.claimRowId,
        userId,
        workoutId,
        claimId: claim.claimId,
        providerInvokedAt: { not: null },
      },
      data: { claimId: null, claimedAt: null },
    });
  };

  const prepared = await (async () => {
    // ── Evidence: deterministic, numbers-only, no free text ────────────────
    const profile = await prisma.user.findUnique({
      where: { id: userId },
      select: PROFILE_SELECT,
    });

    const { hrSeries, hrMax } = await workoutHrEvidence(userId, row, now, () =>
      ageInYears(profile?.dateOfBirth, tz),
    );
    const zones = computeZones({
      hrMax,
      series: hrSeries?.points ?? [],
      bucketSec: hrSeries?.bucketSec ?? 0,
      whoopZoneDurations: parseWhoopZoneDurations(row.metadata),
    });

    // The canonical sessions of the sport before this one, without this
    // session's duplicate cluster: a twin a second source recorded a minute
    // earlier is not the previous session.
    const historyRows = await readWorkoutsAroundRange(
      {
        from: new Date(
          row.startedAt.getTime() - OWN_HISTORY_LOOKBACK_DAYS * MS_PER_DAY,
        ),
        to: row.startedAt,
      },
      (bounds) =>
        prisma.workout.findMany({
          where: { userId, sportType: row.sportType, startedAt: bounds },
          orderBy: [{ startedAt: "desc" }, { id: "asc" }],
          take: OWN_HISTORY_MAX_ROWS,
          select: HISTORY_SELECT,
        }),
    );
    const history = canonicalWorkoutsInRange(
      historyRows,
      profile?.sourcePriorityJson ?? null,
      { excludeClusterOf: row.id },
    );

    const evidence = buildWorkoutInsightEvidence({
      row,
      tz,
      hrSeries,
      zones,
      history,
      unitPreference: resolveUnitPreference(profile?.unitPreference),
    });
    const inputHash = workoutInsightInputHash(
      evidence,
      WORKOUT_INSIGHT_PROMPT_VERSION,
    );
    const existing = await prisma.workoutInsight.findFirst({
      where: { workoutId, userId },
      select: { id: true, inputHash: true },
    });
    if (existing && existing.inputHash === inputHash) {
      return { status: "unchanged" as const };
    }

    const locale: Locale = await resolveJobLocale(profile?.locale);
    return { status: "ready" as const, evidence, inputHash, locale };
  })().catch(async (err) => {
    // Nothing could have reached a provider. Delete the reservation so a
    // backed-off retry can safely reclaim both ownership and daily capacity.
    await releaseClaim().catch(caughtAs("workouts.insight.cleanup_failed"));
    throw err;
  });

  if (prepared.status === "unchanged") {
    await releaseClaim().catch(caughtAs("workouts.insight.cleanup_failed"));
    annotate({
      action: { name: "workouts.insight.skipped" },
      meta: { workoutId, reason: "unchanged" },
    });
    return { status: "skipped", reason: "unchanged" };
  }

  // This is the last durable boundary before the accounting/provider
  // chokepoint. Once written, a crash or an ambiguous persistence failure is
  // terminal: the provider may have received the request, so retrying could
  // spend twice.
  const providerClaim = await prisma.workoutInsightGenerationClaim.updateMany({
    where: {
      id: claim.claimRowId,
      userId,
      workoutId,
      claimId: claim.claimId,
      providerInvokedAt: null,
      completedAt: null,
      claimedAt: {
        gte: new Date(now.getTime() - WORKOUT_INSIGHT_CLAIM_LEASE_MS),
      },
    },
    data: { providerInvokedAt: now, claimedAt: now },
  });
  if (providerClaim.count !== 1) {
    return { status: "skipped", reason: "claim_lost" };
  }

  // The existing status chokepoint owns reserve → provider → reconcile. It is
  // called exactly once for the durable attempt; this worker never reserves or
  // reconciles separately.
  let outcome;
  try {
    outcome = await runStatusCompletion({
      userId,
      cacheAction: "insights.workout-insight",
      capability: "workoutInsights",
      systemPrompt: getWorkoutInsightSystemPrompt(prepared.locale),
      userPrompt: getWorkoutInsightUserPrompt(
        JSON.stringify(prepared.evidence),
        localDate,
        prepared.locale,
        openerArchetypeHint(`${userId}:workout:${workoutId}`, prepared.locale),
      ),
      temperature: AI_BUDGETS.workoutInsight.temperature,
      maxTokens: AI_BUDGETS.workoutInsight.maxTokens,
    });
  } catch (err) {
    logCaught("workouts.insight.provider_failed", err, { workoutId });
    await finishTerminalAttempt().catch(
      caughtAs("workouts.insight.cleanup_failed"),
    );
    return { status: "skipped", reason: "provider_uncertain" };
  }

  if (outcome.kind !== "ok") {
    await finishTerminalAttempt().catch(
      caughtAs("workouts.insight.cleanup_failed"),
    );
    annotate({
      action: { name: "workouts.insight.skipped" },
      meta: { workoutId, reason: outcome.kind },
    });
    return { status: "skipped", reason: outcome.kind };
  }

  const screened = finalizeStatusSummary(outcome.content, prepared.locale);
  if (!screened.ok || !screened.text) {
    await finishTerminalAttempt().catch(
      caughtAs("workouts.insight.cleanup_failed"),
    );
    annotate({
      action: { name: "workouts.insight.outbound_blocked" },
      meta: { workoutId, reason: screened.ok ? "empty" : screened.reason },
    });
    return { status: "skipped", reason: "screened" };
  }

  const data = {
    paragraphEncrypted: encryptToBytes(screened.text),
    inputHash: prepared.inputHash,
    promptVersion: WORKOUT_INSIGHT_PROMPT_VERSION,
    providerType: outcome.providerType,
    locale: prepared.locale,
    generatedAt: now,
  };

  try {
    await prisma.$transaction(async (tx) => {
      await tx.workoutInsight.upsert({
        where: { workoutId },
        create: { userId, workoutId, ...data },
        update: data,
      });
      const completed = await tx.workoutInsightGenerationClaim.updateMany({
        where: {
          id: claim.claimRowId,
          userId,
          workoutId,
          claimId: claim.claimId,
          providerInvokedAt: now,
          completedAt: null,
        },
        data: {
          completedAt: now,
          claimId: null,
          claimedAt: null,
        },
      });
      if (completed.count !== 1) {
        throw new Error("Workout insight generation claim was lost");
      }
    });
  } catch (err) {
    logCaught("workouts.insight.persist_failed", err, { workoutId });
    await finishTerminalAttempt().catch(
      caughtAs("workouts.insight.cleanup_failed"),
    );
    return { status: "skipped", reason: "persistence_uncertain" };
  }

  annotate({
    action: { name: "workouts.insight.generated" },
    meta: {
      workoutId,
      providerType: outcome.providerType,
      sportType: prepared.evidence.sportType,
      length: screened.text.length,
    },
  });
  return {
    status: "generated",
    providerType: outcome.providerType,
    length: screened.text.length,
  };
}

export async function handleWorkoutInsightGenerate(
  jobs: Job<WorkoutInsightGeneratePayload>[],
): Promise<JobOutcome> {
  return withBackgroundEvent("job.workout_insight_generate", async (evt) => {
    let generated = 0;
    let skipped = 0;
    for (const job of jobs) {
      // #1404 — why the note did not come is named under Settings, AI.
      const outcome = await trackAiJob(
        { userId: job.data.userId, job: "workoutInsight" },
        () => runWorkoutInsightGenerate(job.data),
      );
      if (outcome.status === "skipped") skipped++;
      else generated++;
      evt.addMeta(
        "workout_insight",
        outcome.status === "skipped"
          ? `skipped:${outcome.reason}`
          : `generated:${outcome.providerType}`,
      );
    }
    // Every gate in front of the provider returns `skipped`, so a pass that
    // wrote no paragraph at all is still a pass that ran. Only a transient
    // fault escapes `runWorkoutInsightGenerate`, and that one throws.
    return jobDone({ total: jobs.length, generated, skipped });
  });
}
