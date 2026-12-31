/**
 * SparkyFitness read-only nutrition sync.
 *
 * Because SparkyFitness carries no `updated_at` watermark, corrections and
 * deletions are discovered by re-reading date ranges:
 *   - First sync (no completed full pass yet): last 90 days, month by month.
 *   - Later syncs: last 14 days, plus one full 90-day month-by-month pass once
 *     every 24 hours.
 *
 * Meals always write through `src/lib/nutrition/meals/write.ts` (`writeMeals`
 * and `deleteMealsByExternalId`). Rows missing from a completely and validly
 * fetched window are tombstoned with source-deletion semantics
 * (`sourceDeletedAt`), while rows the person deleted in HealthLog stay deleted.
 * A failed, truncated, or malformed window never deletes any stored meals or
 * water totals.
 */
import pLimit from "p-limit";

import { invalidateUserHealthContext } from "@/lib/cache/invalidate";
import { prisma } from "@/lib/db";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import {
  isReauthRequired,
  markSyncFailureRecorded,
  recordSyncFailure,
  recordSyncSuccess,
  type FailureKind,
} from "@/lib/integrations/status";
import { annotate, getEvent } from "@/lib/logging/context";
import { isModuleEnabled } from "@/lib/modules/gate";
import { MEAL_SOURCE } from "@/lib/nutrition/meals/shared";
import {
  deleteMealsByExternalId,
  writeMeals,
} from "@/lib/nutrition/meals/write";
import type { SyncWriteResult } from "@/lib/outcome/written-outcome";
import { SafeFetchError } from "@/lib/safe-fetch";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { localDayWindow } from "@/lib/tz/local-day";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { adoptEarlierStamps } from "./adopt-stamp";

import {
  fetchCustomNutrientUnits,
  fetchFoodEntriesRange,
  fetchWaterIntakeDay,
  SparkyFitnessApiError,
  SparkyFitnessPolicyError,
  type ParsedFoodEntriesResult,
} from "./client";
import {
  getUserSparkyFitnessCredentials,
  type SparkyFitnessCredentials,
} from "./credentials";
import type { CustomNutrientUnits } from "./custom-nutrients";
import {
  refreshSparkyFitnessMealDayTotals,
  writeSparkyFitnessWaterDayTotals,
} from "./day-totals";

/** Initial backfill and daily reconciliation window in local calendar days. */
export const SPARKYFITNESS_FULL_WINDOW_DAYS = 90;

/** Incremental hourly re-read window in local calendar days. */
export const SPARKYFITNESS_RECENT_WINDOW_DAYS = 14;

/** Minimum interval between full 90-day passes. */
export const SPARKYFITNESS_FULL_PASS_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * How soon a full pass that could not read some days or months runs again.
 * Under a day, so the note of it never ages into an operator incident.
 */
export const SPARKYFITNESS_PARTIAL_PASS_RETRY_MS = 12 * 60 * 60 * 1000;

/** Gentle concurrency ceiling for per-day water fetches against self-hosted instances. */
const WATER_FETCH_CONCURRENCY = 4;

export interface MonthRange {
  from: string;
  to: string;
}

/**
 * Split `[fromDate, toDate]` (inclusive `YYYY-MM-DD`) into contiguous
 * calendar-month chunks so the 90-day pass reads month by month.
 */
export function splitRangeByMonth(
  fromDate: string,
  toDate: string,
): MonthRange[] {
  if (fromDate > toDate) return [];
  const chunks: MonthRange[] = [];
  let cursor = fromDate;
  while (cursor <= toDate) {
    const year = Number(cursor.slice(0, 4));
    const month = Number(cursor.slice(5, 7));
    const lastDayNum = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const monthEnd = `${cursor.slice(0, 7)}-${String(lastDayNum).padStart(2, "0")}`;
    const end = monthEnd < toDate ? monthEnd : toDate;
    chunks.push({ from: cursor, to: end });
    cursor = shiftDateKey(end, 1);
  }
  return chunks;
}

function daysInRange(fromDate: string, toDate: string): string[] {
  const out: string[] = [];
  for (let d = fromDate; d <= toDate; d = shiftDateKey(d, 1)) {
    out.push(d);
  }
  return out;
}

export interface PlannedSparkySyncWindow {
  fromDate: string;
  toDate: string;
  isFullPass: boolean;
  chunks: MonthRange[];
}

/** Decide whether this tick runs the 90-day pass or the 14-day window. */
export function planSparkySyncWindow(
  lastFullSyncAt: Date | null,
  timezone: string,
  now: Date = new Date(),
  forceFull: boolean = false,
): PlannedSparkySyncWindow {
  const toDate = userDayKey(now, timezone);
  const isFullPass =
    forceFull ||
    lastFullSyncAt === null ||
    now.getTime() - lastFullSyncAt.getTime() >=
      SPARKYFITNESS_FULL_PASS_INTERVAL_MS;
  const windowDays = isFullPass
    ? SPARKYFITNESS_FULL_WINDOW_DAYS
    : SPARKYFITNESS_RECENT_WINDOW_DAYS;
  const fromDate = shiftDateKey(toDate, -(windowDays - 1));
  return {
    fromDate,
    toDate,
    isFullPass,
    chunks: splitRangeByMonth(fromDate, toDate),
  };
}

/** Map a SparkyFitness error onto the shared integration ledger failure kind. */
export function classifySparkyFitnessFailure(error: unknown): FailureKind {
  if (error instanceof SparkyFitnessPolicyError) return "persistent";
  if (error instanceof SparkyFitnessApiError) {
    if (error.status === 401 || error.status === 403) {
      return "reauth_required";
    }
    if (error.status !== null && error.status >= 400 && error.status < 500) {
      if (error.status !== 429) return "persistent";
    }
  }
  return "transient";
}

/** Short safe failure code for the ledger; never carries URLs or API keys. */
export function sparkyFitnessFailureCode(error: unknown): string {
  if (error instanceof SparkyFitnessPolicyError) return error.reasonCode;
  if (error instanceof SparkyFitnessApiError) {
    if (error.status !== null) return String(error.status);
    return error.kind;
  }
  if (error instanceof SafeFetchError && error.kind === "timeout") {
    return "timeout";
  }
  return "unreachable";
}

function isAbortingError(error: unknown): boolean {
  if (error instanceof SparkyFitnessPolicyError) return true;
  if (
    error instanceof SparkyFitnessApiError &&
    (error.status === 401 || error.status === 403)
  ) {
    return true;
  }
  return false;
}

/**
 * Which kind of run left something unread. A clean recent run says nothing
 * about older days, so it does not clear what a full pass noted.
 */
type SparkyFitnessLeg = "full" | "recent";

/** Record a classified failure on the `sparkyfitness` integration ledger. */
export async function recordSparkyFitnessSyncFailure(
  userId: string,
  error: unknown,
  leg?: SparkyFitnessLeg,
): Promise<void> {
  const code = sparkyFitnessFailureCode(error);
  await recordSyncFailure({
    userId,
    integration: "sparkyfitness",
    kind: classifySparkyFitnessFailure(error),
    message: `sparkyfitness ${code}`,
    errorCode: code,
    leg,
  });
}

export interface SparkyFitnessSyncResult extends SyncWriteResult {
  updated: number;
  deletedMeals: number;
  skippedInvalidServing: number;
  skippedInvalidRow: number;
  waterDaysWritten: number;
  isFullPass: boolean;
}

export interface SyncSparkyOptions {
  now?: Date;
  forceFull?: boolean;
  skipWhenParked?: boolean;
  timeoutMs?: number;
}

interface FoodSyncCounters {
  inserted: number;
  updated: number;
  deletedMeals: number;
  skippedInvalidServing: number;
  skippedInvalidRow: number;
  mealTotalsChanged: number;
  failed: boolean;
  firstError: unknown;
  /** At least one month of meals was read and stored. */
  mealsRead: boolean;
  /** At least one day of water was read, and what was read is stored. */
  waterRead: boolean;
}

/**
 * Sync one calendar-month food-entries chunk. A failed, truncated, or
 * malformed read never deletes any stored meals, and nothing before
 * `deleteFrom` is deleted.
 */
async function syncFoodEntryChunk(
  userId: string,
  conn: SparkyFitnessCredentials,
  chunk: MonthRange,
  deleteFrom: string,
  tz: string,
  now: Date,
  timeoutMs: number | undefined,
  customUnits: CustomNutrientUnits,
  acc: FoodSyncCounters,
): Promise<void> {
  let parsed: ParsedFoodEntriesResult;
  try {
    parsed = await fetchFoodEntriesRange(
      conn,
      chunk.from,
      chunk.to,
      tz,
      timeoutMs,
      customUnits,
    );
  } catch (error) {
    if (isAbortingError(error)) {
      await recordSparkyFitnessSyncFailure(userId, error);
      throw markSyncFailureRecorded(error);
    }
    acc.failed = true;
    acc.firstError ??= error;
    getEvent()?.addWarning(
      `sparkyfitness: food entries failed for ${chunk.from}..${chunk.to}: ${sparkyFitnessFailureCode(error)}`,
    );
    return;
  }

  acc.skippedInvalidServing += parsed.skippedInvalidServing;
  acc.skippedInvalidRow += parsed.skippedInvalidRow;

  const affectedDays = new Set<string>(daysInRange(chunk.from, chunk.to));

  if (parsed.entries.length > 0) {
    try {
      await underMeasurementLock(prisma, userId, (tx) =>
        adoptEarlierStamps(tx, userId, conn.stamp, parsed.seenExternalIds),
      );
      const results = await writeMeals(
        prisma,
        userId,
        MEAL_SOURCE.SPARKYFITNESS,
        parsed.entries.map((e) => ({ ...e, sourceApp: conn.stamp })),
        { now, onFailure: "throw" },
      );
      results.forEach((res, i) => {
        if (res.status === "inserted") {
          acc.inserted += 1;
          affectedDays.add(userDayKey(parsed.entries[i]!.occurredAt, tz));
        } else if (res.status === "updated") {
          acc.updated += 1;
          affectedDays.add(userDayKey(parsed.entries[i]!.occurredAt, tz));
          if (res.previousOccurredAt) {
            affectedDays.add(userDayKey(res.previousOccurredAt, tz));
          }
        } else if (res.status === "unchanged") {
          affectedDays.add(userDayKey(parsed.entries[i]!.occurredAt, tz));
        }
      });
    } catch (error) {
      acc.failed = true;
      acc.firstError ??= error;
      getEvent()?.addWarning(
        `sparkyfitness: meal write failed for ${chunk.from}..${chunk.to}`,
      );
      return;
    }
  }

  // Complete, valid window: tombstone live SparkyFitness meals in this window
  // that disappeared upstream using source-deletion semantics, then recompute
  // the meal-derived day totals under the account lock. Only this connection's
  // own: another instance or account knows nothing of the rest.
  try {
    const { dayStart: windowStart } = localDayWindow(deleteFrom, tz);
    const { dayEnd: windowEnd } = localDayWindow(chunk.to, tz);
    await underMeasurementLock(prisma, userId, async (tx) => {
      const liveInWindow = await tx.mealEntry.findMany({
        where: {
          userId,
          source: MEAL_SOURCE.SPARKYFITNESS,
          sourceApp: conn.stamp,
          deletedAt: null,
          occurredAt: { gte: windowStart, lt: windowEnd },
        },
        select: { externalId: true },
      });
      const missingIds = liveInWindow
        .map((row) => row.externalId)
        .filter(
          (extId) =>
            !parsed.unidentifiedRow && !parsed.seenExternalIds.has(extId),
        );
      if (missingIds.length > 0) {
        const removed = await deleteMealsByExternalId(
          tx,
          userId,
          MEAL_SOURCE.SPARKYFITNESS,
          missingIds,
          now,
        );
        acc.deletedMeals += removed.size;
        for (const at of removed.values()) {
          affectedDays.add(userDayKey(at, tz));
        }
      }
      acc.mealTotalsChanged += await refreshSparkyFitnessMealDayTotals(
        tx,
        userId,
        tz,
        affectedDays,
      );
    });
    acc.mealsRead = true;
  } catch (error) {
    acc.failed = true;
    acc.firstError ??= error;
    getEvent()?.addWarning(
      `sparkyfitness: deletion/totals failed for ${chunk.from}..${chunk.to}`,
    );
  }
}

/** Fetch and write daily water totals for `[fromDate, toDate]`. */
async function syncWaterIntakeRange(
  userId: string,
  conn: SparkyFitnessCredentials,
  fromDate: string,
  toDate: string,
  timeoutMs: number | undefined,
  acc: Pick<FoodSyncCounters, "failed" | "firstError" | "waterRead">,
): Promise<number> {
  const allDays = daysInRange(fromDate, toDate);
  const waterByDay = new Map<string, number>();
  const limit = pLimit(WATER_FETCH_CONCURRENCY);
  let abortError: unknown = null;
  let daysRead = 0;

  await Promise.all(
    allDays.map((day) =>
      limit(async () => {
        if (abortError) return;
        try {
          const ml = await fetchWaterIntakeDay(conn, day, timeoutMs);
          daysRead += 1;
          if (ml !== null) waterByDay.set(day, ml);
        } catch (error) {
          if (isAbortingError(error)) {
            abortError ??= error;
            return;
          }
          acc.failed = true;
          acc.firstError ??= error;
          getEvent()?.addWarning(
            `sparkyfitness: water fetch failed for ${day}: ${sparkyFitnessFailureCode(error)}`,
          );
        }
      }),
    ),
  );

  if (abortError) {
    await recordSparkyFitnessSyncFailure(userId, abortError);
    throw markSyncFailureRecorded(abortError);
  }

  try {
    const written =
      waterByDay.size === 0
        ? 0
        : await writeSparkyFitnessWaterDayTotals(
            prisma,
            userId,
            waterByDay,
            conn.stamp,
          );
    acc.waterRead = daysRead > 0;
    return written;
  } catch (error) {
    acc.failed = true;
    acc.firstError ??= error;
    getEvent()?.addWarning("sparkyfitness: water day-total write failed");
    return 0;
  }
}

/**
 * Sync one user's SparkyFitness meals and daily water intake.
 *
 * Clean no-op when the `nutrients` module is off or no connection is stored.
 */
export async function syncUserSparkyFitness(
  userId: string,
  opts: SyncSparkyOptions = {},
): Promise<SparkyFitnessSyncResult> {
  const empty: SparkyFitnessSyncResult = {
    imported: 0,
    failed: false,
    updated: 0,
    deletedMeals: 0,
    skippedInvalidServing: 0,
    skippedInvalidRow: 0,
    waterDaysWritten: 0,
    isFullPass: false,
  };

  if (!(await isModuleEnabled(userId, "nutrients"))) {
    return empty;
  }

  const creds = await getUserSparkyFitnessCredentials(userId);
  if (!creds) return empty;

  if (
    opts.skipWhenParked &&
    (await isReauthRequired(userId, "sparkyfitness"))
  ) {
    return empty;
  }

  const now = opts.now ?? new Date();
  const tz = await resolveUserTimezone(userId);
  const plan = planSparkySyncWindow(
    creds.lastFullSyncAt,
    tz,
    now,
    opts.forceFull === true,
  );

  const acc: FoodSyncCounters = {
    inserted: 0,
    updated: 0,
    deletedMeals: 0,
    skippedInvalidServing: 0,
    skippedInvalidRow: 0,
    mealTotalsChanged: 0,
    failed: false,
    firstError: null,
    mealsRead: false,
    waterRead: false,
  };

  // Without the units the meals would lose the custom nutrients they already
  // carry, so a failed read leaves the meals of this run alone.
  let customUnits: CustomNutrientUnits | null = null;
  try {
    customUnits = await fetchCustomNutrientUnits(creds, opts.timeoutMs);
  } catch (error) {
    if (isAbortingError(error)) {
      await recordSparkyFitnessSyncFailure(userId, error);
      throw markSyncFailureRecorded(error);
    }
    acc.failed = true;
    acc.firstError ??= error;
    getEvent()?.addWarning(
      `sparkyfitness: custom nutrient units failed: ${sparkyFitnessFailureCode(error)}`,
    );
  }

  if (customUnits) {
    for (const chunk of plan.chunks) {
      await syncFoodEntryChunk(
        userId,
        creds,
        chunk,
        // The day before the pass was not read. After a move eastwards its
        // evening meals, stored under the old zone, stand on the first day.
        chunk.from === plan.fromDate ? shiftDateKey(chunk.from, 1) : chunk.from,
        tz,
        now,
        opts.timeoutMs,
        customUnits,
        acc,
      );
    }
  }

  const waterDaysWritten = await syncWaterIntakeRange(
    userId,
    creds,
    plan.fromDate,
    plan.toDate,
    opts.timeoutMs,
    acc,
  );

  const totalChanges =
    acc.inserted +
    acc.updated +
    acc.deletedMeals +
    acc.mealTotalsChanged +
    waterDaysWritten;
  if (totalChanges > 0) {
    invalidateUserHealthContext(userId);
  }

  annotate({
    meta: {
      sparkyfitness_full_pass: plan.isFullPass,
      sparkyfitness_inserted: acc.inserted,
      sparkyfitness_updated: acc.updated,
      sparkyfitness_deleted: acc.deletedMeals,
      sparkyfitness_skipped_serving: acc.skippedInvalidServing,
      sparkyfitness_skipped_row: acc.skippedInvalidRow,
      sparkyfitness_water_days: waterDaysWritten,
      sparkyfitness_failed: acc.failed,
    },
  });

  const imported = acc.inserted + acc.updated + waterDaysWritten;

  const firstError = acc.firstError ?? new Error("partial failure");
  // The server answered and only some days or months could not be read. One
  // that never can must not start the 90 days over every hour, nor park a
  // connection that works.
  const partial = acc.failed && acc.mealsRead && acc.waterRead;

  if (acc.failed && !partial) {
    await recordSparkyFitnessSyncFailure(userId, firstError);
  } else {
    if (plan.isFullPass) {
      const retryAhead = partial
        ? SPARKYFITNESS_FULL_PASS_INTERVAL_MS -
          SPARKYFITNESS_PARTIAL_PASS_RETRY_MS
        : 0;
      // Another instance connected meanwhile still needs its own full pass.
      await prisma.user.updateMany({
        where: { id: userId, sparkyfitnessUrlEncrypted: creds.storedUrl },
        data: {
          sparkyfitnessLastFullSyncAt: new Date(now.getTime() - retryAhead),
        },
      });
    }
    if (partial || plan.isFullPass) {
      await recordSyncSuccess(userId, "sparkyfitness");
    } else {
      await recordSyncSuccess(userId, "sparkyfitness", { leg: "recent" });
    }
    // After the success, so the streak starts anew with every run that works.
    if (partial) {
      await recordSparkyFitnessSyncFailure(
        userId,
        firstError,
        plan.isFullPass ? "full" : "recent",
      );
    }
  }

  return {
    imported,
    failed: acc.failed,
    updated: acc.updated,
    deletedMeals: acc.deletedMeals,
    skippedInvalidServing: acc.skippedInvalidServing,
    skippedInvalidRow: acc.skippedInvalidRow,
    waterDaysWritten,
    isFullPass: plan.isFullPass,
  };
}
