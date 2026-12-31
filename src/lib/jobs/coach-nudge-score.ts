/**
 * The Coach nudge's score trigger: recovery falling sharply from one week to
 * the next (`coach-nudge.ts`).
 *
 * A device's recovery is compared as stored. HealthLog's own readiness is
 * not: the stored rows keep neither the parts they rest on nor the formula
 * they were worked out with, and a week after an update that changed the scale
 * would read as a fall. When the stored rows show a fall, the days are worked
 * out again with today's formula, and only a fall that is still there speaks.
 * That costs up to two weeks of days, on the rare morning the stored rows ask
 * for it.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { loadBaselineProfile } from "@/lib/insights/derived/baseline";
import { computeReadiness } from "@/lib/insights/derived/readiness";
import {
  isProxyRecovery,
  recoveryLadder,
  resolveCanonicalRecovery,
  wakeDayKeyOf,
  type RecoveryRow,
} from "@/lib/insights/derived/recovery-resolve";
import type { TriggerUser } from "@/lib/jobs/coach-nudge-readings";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { probeRollupCoverage } from "@/lib/rollups/measurement-coverage";
import { mean } from "@/lib/stats/central";
import { MS_PER_DAY } from "@/lib/time-constants";
import { localDayWindow } from "@/lib/tz/local-day";
import { DEFAULT_TIMEZONE } from "@/lib/tz/resolver";

/** Score trigger: minimum recovery-score points the weekly mean must drop. */
export const COACH_NUDGE_SCORE_DROP = 15;
/** Score trigger: minimum samples per weekly window. */
export const COACH_NUDGE_SCORE_MIN_SAMPLES = 3;
/** Fewer weighted parts than this make a day too jumpy to compare. */
const MIN_PARTS = 3;

export function evaluateScoreTrigger(
  recentValues: number[],
  priorValues: number[],
): boolean {
  if (
    recentValues.length < COACH_NUDGE_SCORE_MIN_SAMPLES ||
    priorValues.length < COACH_NUDGE_SCORE_MIN_SAMPLES
  ) {
    return false;
  }
  return mean(priorValues)! - mean(recentValues)! >= COACH_NUDGE_SCORE_DROP;
}

/** The rows, HealthLog's own readiness worked out anew; a thin day drops out. */
async function onOneFormula(
  prisma: PrismaClient,
  userId: string,
  rows: readonly RecoveryRow[],
  tz: string,
  now: Date,
): Promise<RecoveryRow[]> {
  if (!rows.some(isProxyRecovery)) return [...rows];
  const [profile, coverage] = await Promise.all([
    loadBaselineProfile(prisma, userId),
    probeRollupCoverage(userId),
  ]);
  const out: RecoveryRow[] = [];
  // One day after the other: a background job leaves the pool to the pages.
  for (const row of rows) {
    if (!isProxyRecovery(row)) {
      out.push(row);
      continue;
    }
    const wakeDay = wakeDayKeyOf(row.measuredAt, row.source, tz);
    const dayEnd = localDayWindow(wakeDay, tz).dayEnd.getTime() - 1;
    const day = await computeReadiness(userId, profile, {
      now: new Date(Math.min(dayEnd, now.getTime())),
      tz,
      coverage,
      untilNow: true,
    });
    if (day.status !== "ok" || !day.value.fresh) continue;
    const parts = day.value.components.filter(
      (c) => c.value !== null && c.weight > 0,
    );
    if (parts.length >= MIN_PARTS) out.push({ ...row, value: day.value.score });
  }
  return out;
}

/** Whether the last seven days lie far below the seven before. */
export async function scoreTriggered(
  prisma: PrismaClient,
  user: TriggerUser,
  now: Date,
): Promise<boolean> {
  const weekAgo = new Date(now.getTime() - 7 * MS_PER_DAY);
  const rows = await prisma.measurement.findMany({
    where: {
      userId: user.id,
      type: "RECOVERY_SCORE",
      deletedAt: null,
      measuredAt: { gte: new Date(now.getTime() - 14 * MS_PER_DAY), lte: now },
    },
    select: { value: true, measuredAt: true, source: true },
  });
  // Two sources write a night (the device and the computed proxy): one
  // canonical row per night, the rule every recovery tile follows.
  const stored = resolveCanonicalRecovery(
    rows,
    user.timezone ?? null,
    recoveryLadder(await loadUserSourcePriority(user.id)),
  );
  const falls = (scores: readonly RecoveryRow[]) => {
    const valuesOf = (recent: boolean) =>
      scores
        .filter((s) => s.measuredAt >= weekAgo === recent)
        .map((s) => s.value);
    return evaluateScoreTrigger(valuesOf(true), valuesOf(false));
  };
  if (!falls(stored)) return false;
  const tz = user.timezone ?? DEFAULT_TIMEZONE;
  return falls(await onOneFormula(prisma, user.id, stored, tz, now));
}
