/**
 * The parts of a Health Connect batch that land outside the measurement
 * table: a meal through the meal write path, a cycle-detail record onto its
 * field of the day's cycle log, and a height onto the profile. Called by `ingestHealthConnectBatch` with the
 * batch's shared state.
 */
import { invalidateUserHealthContext } from "@/lib/cache/invalidate";
import { afterIdentityFieldsChanged } from "@/lib/auth/identity-change";
import type { DeletionMark } from "@/lib/cycle/deletion-guard";
import { isCycleAvailableForUser } from "@/lib/cycle/gate";
import {
  claimHcCycleDetail,
  releaseHcCycleDetails,
} from "@/lib/cycle/health-connect-details";
import {
  cycleDataDeletedAt,
  cycleDeletionMark,
  predatesCyclePurge,
} from "@/lib/cycle/stored-data";
import { HcCycleWriter } from "@/lib/import/health-connect/cycle-days";
import type { HcCycleDetail } from "@/lib/import/health-connect/records";
import { isModuleEnabled } from "@/lib/modules/gate";
import { isContentRefusal, UNWRITABLE_REASON } from "@/lib/prisma-errors";
import { MEAL_SOURCE } from "@/lib/nutrition/meals/shared";
import { refreshHealthConnectDayTotals } from "@/lib/nutrition/meals/day-totals";
import { writeMeals, type MealWriteEntry } from "@/lib/nutrition/meals/write";
import { DELETED_IN_HEALTHLOG_ENTRY } from "@/lib/sync/tombstone-repost";
import { userDayKey } from "@/lib/tz/format";

import type { BatchRun } from "./batch";
import { describeError } from "@/lib/logging/describe-error";

/**
 * Meals (#1116), through the one meal write path. The opt-in nutrients module
 * refuses them while off, the day-total import's rule; the item answers
 * `skipped` then, so the phone moves on.
 */
export async function writeMealRecords(
  run: BatchRun,
  meals: ReadonlyArray<{ index: number; meal: MealWriteEntry }>,
): Promise<void> {
  if (!(await isModuleEnabled(run.input.userId, "nutrients"))) {
    for (const { index } of meals) {
      run.results.push({
        kind: "record",
        index,
        status: "skipped",
        reason: "nutrients_module_off",
      });
    }
    return;
  }
  const { userId, timezone } = run.input;
  let changed = 0;
  const outcomes = await writeMeals(
    run.prisma,
    userId,
    MEAL_SOURCE.HEALTH_CONNECT,
    meals.map((m) => m.meal),
    {
      // The app keeps nothing of a batch it got an answer to: a failed write
      // fails the request, as the day totals do, and the phone sends it again.
      onFailure: "throw",
      // The sync sends no nutrient day totals: they are added up from the
      // meals, together with them, or a meal that left a day would leave the
      // old total behind for good.
      alongside: async (tx, results) => {
        const days = new Set<string>();
        results.forEach((o, i) => {
          if (o.status === "skipped") return;
          // Every delivered meal's day, an unchanged one included: the
          // refresh is idempotent and puts an older gap right.
          days.add(userDayKey(meals[i]!.meal.occurredAt, timezone));
          if (o.status === "updated" && o.previousOccurredAt) {
            days.add(userDayKey(o.previousOccurredAt, timezone));
          }
        });
        changed = await refreshHealthConnectDayTotals(
          tx,
          userId,
          timezone,
          days,
        );
      },
    },
  );
  if (changed > 0) invalidateUserHealthContext(userId);
  meals.forEach(({ index, meal }, i) => {
    const o = outcomes[i]!;
    if (o.status === "skipped") {
      run.results.push({
        kind: "record",
        index,
        status: "skipped",
        reason: o.reason,
      });
      return;
    }
    // Only an app that sent the field can use the answer.
    const named = meal.replaces !== undefined;
    run.results.push({
      kind: "record",
      index,
      status: o.status,
      ...(named && { state: o.state }),
    });
  });
}

/** A cycle record as the batch holds it: its place, its id, its last change. */
export interface SentCycleRecord {
  index: number;
  uuid: string;
  lastModified?: string;
}

export function sentRecord(
  index: number,
  record: { id: string; lastModified?: string },
): SentCycleRecord {
  return { index, uuid: record.id, lastModified: record.lastModified };
}

/**
 * The records the person's "delete all cycle data" did not cover. One
 * unchanged since before it is a day they deleted: it answers
 * `deleted_in_healthlog` and stays out. `mark` is for the writes that follow:
 * a deletion that lands while they run stops the rest the same way.
 */
export async function withoutPurgedCycleRecords<T extends SentCycleRecord>(
  run: BatchRun,
  records: readonly T[],
): Promise<{ records: T[]; mark: DeletionMark }> {
  const mark = await cycleDeletionMark(run.prisma, run.input.userId);
  const deletedAt = await cycleDataDeletedAt(run.prisma, run.input.userId);
  const kept = records.filter(({ index, lastModified }) => {
    if (!predatesCyclePurge(lastModified, deletedAt)) return true;
    run.results.push({ kind: "record", index, ...DELETED_IN_HEALTHLOG_ENTRY });
    return false;
  });
  return { records: kept, mark };
}

/**
 * Cycle-detail records (intermenstrual bleeding, basal body temperature,
 * ovulation test, cervical mucus, sexual activity), each onto its field of
 * the day it names, through the same write and the same rules as flow: never
 * over a day the person or another source logged, never over a day the
 * person deleted. The day keeps which record filled the field
 * (`claimHcCycleDetail`), so a delete takes back that field alone; a record
 * re-sent for another day takes its field back from the old one first.
 * Behind the cycle module, as flow.
 */
export async function writeCycleDetailRecords(
  run: BatchRun,
  sent: ReadonlyArray<SentCycleRecord & { detail: HcCycleDetail }>,
): Promise<void> {
  const { prisma, input } = run;
  if (!(await isCycleAvailableForUser(input.userId))) {
    for (const { index } of sent) {
      run.results.push({
        kind: "record",
        index,
        status: "skipped",
        reason: "cycle_module_off",
      });
    }
    return;
  }
  const { records, mark } = await withoutPurgedCycleRecords(run, sent);
  if (records.length === 0) return;
  await releaseHcCycleDetails(
    prisma,
    input.userId,
    input.timezone,
    records.map((r) => r.uuid),
    new Map(
      records
        .filter((r) => r.detail.values !== null)
        .map((r) => [r.uuid, r.detail.dayKey]),
    ),
  );
  const writer = await HcCycleWriter.load(
    prisma,
    input.userId,
    input.timezone,
    mark,
  );
  let wrote = false;
  for (const { index, uuid, detail } of records) {
    if (detail.values === null) {
      run.results.push({
        kind: "record",
        index,
        status: "skipped",
        reason: "no_value",
      });
      continue;
    }
    const prior = await prisma.cycleDayLog.findUnique({
      where: { userId_date: { userId: input.userId, date: detail.dayKey } },
      select: { source: true },
    });
    if (prior && !HcCycleWriter.mayWrite(prior.source)) {
      run.results.push({
        kind: "record",
        index,
        status: "skipped",
        reason: "day_logged_elsewhere",
      });
      continue;
    }
    try {
      const written = await writer.writeFields(detail.dayKey, detail.values);
      if (written.refused) {
        run.results.push({
          kind: "record",
          index,
          ...DELETED_IN_HEALTHLOG_ENTRY,
        });
        continue;
      }
      await claimHcCycleDetail(
        prisma,
        input.userId,
        written.id,
        detail.field,
        uuid,
      );
      const status = !written.existed
        ? "inserted"
        : written.changed
          ? "updated"
          : "unchanged";
      if (status !== "unchanged") wrote = true;
      run.results.push({ kind: "record", index, status });
    } catch (err: unknown) {
      if (!isContentRefusal(err)) throw err;
      console.error(
        "[health-connect] cycle detail refused",
        describeError(err),
      );
      run.results.push({
        kind: "record",
        index,
        status: "skipped",
        reason: UNWRITABLE_REASON,
      });
    }
  }
  if (wrote) invalidateUserHealthContext(input.userId);
}

/**
 * Heights onto the profile. The profile holds one height, which BMI and the
 * waist-to-height ratio read; Health Connect's newest height fills it when
 * the profile has none, and a height already set is never overwritten
 * (`skipped`, reason `profile_height_set`, or `unchanged` when it matches).
 * No history is kept, so a delete does not take the height back.
 */
export async function writeHeights(
  run: BatchRun,
  heights: ReadonlyArray<{ index: number; heightCm: number; at: Date }>,
): Promise<void> {
  const { prisma, input } = run;
  const plausible = heights.filter(
    (h) => h.heightCm >= HEIGHT_MIN_CM && h.heightCm <= HEIGHT_MAX_CM,
  );
  const newest = plausible.reduce<(typeof heights)[number] | null>(
    (best, h) => (best === null || h.at > best.at ? h : best),
    null,
  );
  let filled = false;
  if (newest) {
    const { count } = await prisma.user.updateMany({
      where: { id: input.userId, heightCm: null },
      data: { heightCm: newest.heightCm },
    });
    filled = count > 0;
    if (filled) {
      await afterIdentityFieldsChanged(input.userId, {
        anthropometrics: true,
        timezone: false,
      });
    }
  }
  const stored = filled
    ? newest!.heightCm
    : (
        await prisma.user.findUnique({
          where: { id: input.userId },
          select: { heightCm: true },
        })
      )?.heightCm;
  for (const h of heights) {
    if (h.heightCm < HEIGHT_MIN_CM || h.heightCm > HEIGHT_MAX_CM) {
      run.results.push({
        kind: "record",
        index: h.index,
        status: "skipped",
        reason: "out_of_range",
      });
    } else if (filled && h === newest) {
      run.results.push({ kind: "record", index: h.index, status: "inserted" });
    } else if (stored != null && Math.abs(stored - h.heightCm) < 0.5) {
      run.results.push({ kind: "record", index: h.index, status: "unchanged" });
    } else {
      run.results.push({
        kind: "record",
        index: h.index,
        status: "skipped",
        reason: "profile_height_set",
      });
    }
  }
}

/** The profile's height bounds (`PUT /api/auth/profile`). */
const HEIGHT_MIN_CM = 50;
const HEIGHT_MAX_CM = 300;
