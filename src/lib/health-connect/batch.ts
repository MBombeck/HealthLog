/**
 * One batch of the Android Health Connect sync: records, aggregates and
 * deletes onto rows, through the export import's own mapper and write path
 * (`@/lib/import/health-connect/{records,sink}`).
 *
 * Every item answers one result at its index. A record that becomes several
 * rows (a blood-pressure pair, a heart-rate series, a sleep session's stages)
 * answers once: `inserted` when any row was new, else `updated`, else
 * `unchanged`, else `skipped` with the first reason.
 */
import type { MeasurementType, PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultPrisma } from "@/lib/db";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import {
  HealthConnectSink,
  HC_SOURCE,
  type PendingRow,
  type RowOutcome,
} from "@/lib/import/health-connect/sink";
import {
  DAILY_METRIC_TYPE,
  mapHourlyOxygenSaturation,
  mapHourlyPulse,
  mapLiveRecord,
} from "@/lib/import/health-connect/records";
import { importValue } from "@/lib/integrations/import-value";
import {
  hcExternalId,
  hcHydrationMl,
  hcMealNutrients,
  hcMealType,
  isHeavierFlow,
} from "@/lib/import/health-connect/mapper";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import { collapseToTypeDayKeys } from "@/lib/rollups/measurement-rollups";
import { StageTimer, type HcBatchStats } from "./batch-timings";
import {
  invalidateUserHealthContext,
  invalidateUserMeasurements,
} from "@/lib/cache/invalidate";
import {
  refreshHealthConnectDayTotals,
  writeHealthConnectDayTotals,
} from "@/lib/nutrition/meals/day-totals";
import { userDayKey } from "@/lib/tz/format";
import {
  HC_SYNC_RECORD_TYPES,
  hcAggregateSchema,
  hcRecordId,
  hcRecordSchema,
  type HcItemStatus,
} from "@/lib/validations/health-connect-sync";
import { deleteSourceWorkouts } from "@/lib/workouts/delete-by-external-ids";
import { isModuleEnabled } from "@/lib/modules/gate";
import { isContentRefusal, UNWRITABLE_REASON } from "@/lib/prisma-errors";
import { ownValue } from "@/lib/own-key";
import { MEAL_SOURCE } from "@/lib/nutrition/meals/shared";
import {
  deleteMealsByExternalId,
  type MealWriteEntry,
} from "@/lib/nutrition/meals/write";
import { isCycleAvailableForUser } from "@/lib/cycle/gate";
import { DELETED_IN_HEALTHLOG_ENTRY } from "@/lib/sync/tombstone-repost";
import { HcCycleWriter } from "@/lib/import/health-connect/cycle-days";
import type {
  HcCycleDay,
  HcCycleDetail,
} from "@/lib/import/health-connect/records";
import {
  releaseHcCycleDetails,
  retireHcFlowDays,
} from "@/lib/cycle/health-connect-details";
import {
  writeCycleDetailRecords,
  writeHeights,
  writeMealRecords,
} from "./batch-details";
import { SCREEN_TIME_DAY_METRIC } from "@/lib/screen-time/categories";
import { writeScreenTimeDays } from "@/lib/screen-time/write";
import type { HcScreenTimeDay } from "@/lib/validations/screen-time-sync";

/** Rows per write statement batch, as the export import writes them. */
const WRITE_BATCH = 500;

export interface HcItemResult {
  kind: "record" | "aggregate" | "delete";
  index: number;
  status: HcItemStatus;
  reason?: string;
}

export interface HcBatchInput {
  userId: string;
  timezone: string;
  records: readonly unknown[];
  aggregates: readonly unknown[];
  deletes: readonly unknown[];
  /** Packages whose records arrive through a direct integration. */
  skipPackages: ReadonlySet<string>;
}

export interface HcBatchOutcome {
  results: HcItemResult[];
  accepted: number;
  rejected: number;
  /** Whether a row of a type the stall rule counts landed or was confirmed. */
  delivered: boolean;
  stats: HcBatchStats;
}

const WANTED = new Set<string>(HC_SYNC_RECORD_TYPES);

/** The verdict of a record from the verdicts of its rows. */
function combine(outcomes: readonly RowOutcome[], extraSkips: string[]) {
  if (outcomes.some((o) => o.status === "inserted"))
    return { status: "inserted" as const };
  if (outcomes.some((o) => o.status === "updated"))
    return { status: "updated" as const };
  if (outcomes.some((o) => o.status === "unchanged"))
    return { status: "unchanged" as const };
  const reason =
    outcomes.find(
      (o): o is Extract<RowOutcome, { status: "skipped" }> =>
        o.status === "skipped",
    )?.reason ??
    extraSkips[0] ??
    "no_value";
  return { status: "skipped" as const, reason };
}

/** One batch's shared state while its three parts are written. */
export interface BatchRun {
  prisma: PrismaClient;
  /** Local days whose Health Connect meals changed, for their day totals. */
  mealDays: Set<string>;
  sink: HealthConnectSink;
  input: HcBatchInput;
  results: HcItemResult[];
  touched: Array<{ type: MeasurementType; measuredAt: Date }>;
  delivered: boolean;
  timer: StageTimer;
}

export async function ingestHealthConnectBatch(
  input: HcBatchInput,
  prisma: PrismaClient = defaultPrisma,
): Promise<HcBatchOutcome> {
  const run: BatchRun = {
    prisma,
    mealDays: new Set(),
    sink: new HealthConnectSink(prisma, input.userId, "sync"),
    input,
    results: [],
    touched: [],
    delivered: false,
    timer: new StageTimer(),
  };
  // The phone takes every item answer as final and only sends a failed request
  // again, so a write that may land on the next try fails the batch. What did
  // land is settled first: sent again, it reads `unchanged`, and nothing would
  // recompute its days.
  let failure: { cause: unknown } | null = null;
  try {
    await writeParts(run);
    if (run.sink.failure) failure = { cause: run.sink.failure };
  } catch (cause: unknown) {
    failure = { cause };
  }
  const { results, touched, delivered } = run;

  if (touched.length > 0) {
    await run.timer.time("rollup", () =>
      afterMeasurementMutation(input.userId, touched, { source: "sync" }),
    );
  }
  if (failure) {
    invalidateUserHealthContext(input.userId);
    throw failure.cause;
  }

  const order = { record: 0, aggregate: 1, delete: 2 } as const;
  results.sort((a, b) => order[a.kind] - order[b.kind] || a.index - b.index);
  const rejected = results.filter((r) => r.status === "rejected").length;
  return {
    results,
    accepted: results.length - rejected,
    rejected,
    delivered,
    stats: {
      timingsMs: run.timer.timings,
      rowsWritten: touched.length,
      typeDaysTouched: collapseToTypeDayKeys(touched).length,
    },
  };
}

async function writeParts(run: BatchRun): Promise<void> {
  const { prisma, input } = run;
  await writeRecords(run);
  await run.timer.time("aggregates", () => writeAggregates(run));
  await run.timer.time("deletes", () => writeDeletes(run, prisma));
  // The sync sends meals, not nutrient day totals: derive those from the
  // meals (`@/lib/nutrition/meals/day-totals`).
  if (run.mealDays.size > 0) {
    const changed = await run.timer.time("dayTotals", () =>
      refreshHealthConnectDayTotals(
        prisma,
        input.userId,
        input.timezone,
        run.mealDays,
      ),
    );
    if (changed > 0) invalidateUserHealthContext(input.userId);
  }
}

async function writeRecords(run: BatchRun): Promise<void> {
  // ── Records ───────────────────────────────────────────────────────────
  // Rows of every record, written in two streams (spot readings take the
  // cross-source check, dense rows do not), each remembered by its record.
  const spot: Array<{ row: PendingRow; record: number }> = [];
  const dense: Array<{ row: PendingRow; record: number }> = [];
  const workouts: Array<{
    index: number;
    workout: Parameters<HealthConnectSink["writeWorkouts"]>[0][number];
  }> = [];
  const meals: Array<{ index: number; meal: MealWriteEntry }> = [];
  const cycle: Array<{ index: number; uuid: string; days: HcCycleDay[] }> = [];
  const details: Array<{
    index: number;
    uuid: string;
    detail: HcCycleDetail;
  }> = [];
  const heights: Array<{ index: number; heightCm: number; at: Date }> = [];
  const pendingRecords = new Map<number, string[]>();
  run.input.records.forEach((raw, index) => {
    const type =
      typeof raw === "object" && raw !== null && "type" in raw
        ? (raw as { type: unknown }).type
        : undefined;
    if (typeof type === "string" && !WANTED.has(type)) {
      run.results.push({
        kind: "record",
        index,
        status: "skipped",
        reason: "type_not_wanted",
      });
      return;
    }
    const parsed = hcRecordSchema.safeParse(raw);
    if (!parsed.success) {
      run.results.push({
        kind: "record",
        index,
        status: "rejected",
        reason: "malformed",
      });
      return;
    }
    const record = parsed.data;
    if (record.package && run.input.skipPackages.has(record.package)) {
      run.results.push({
        kind: "record",
        index,
        status: "skipped",
        reason: "skipped_package",
      });
      return;
    }
    if (record.type === "NutritionRecord") {
      const start = new Date(record.start);
      const end = new Date(record.end);
      meals.push({
        index,
        meal: {
          externalId: hcExternalId(record.id),
          occurredAt: start,
          endedAt: end > start ? end : null,
          name: record.name ?? null,
          mealType: hcMealType(record.mealType ?? null),
          sourceApp: record.package ?? null,
          nutrients: hcMealNutrients((column) => {
            const v = ownValue(record.fields, column);
            if (typeof v === "number") return v;
            if (typeof v === "string" && v.trim() !== "") {
              const n = Number(v);
              return Number.isFinite(n) ? n : null;
            }
            return null;
          }),
        },
      });
      return;
    }
    const mapped = mapLiveRecord(record, run.input.timezone);
    if (mapped.kind === "cycle") {
      cycle.push({ index, uuid: record.id, days: mapped.days });
      return;
    }
    if (mapped.kind === "cycleDetail") {
      details.push({ index, uuid: record.id, detail: mapped.detail });
      return;
    }
    if (mapped.kind === "height") {
      heights.push({ index, heightCm: mapped.heightCm, at: mapped.at });
      return;
    }
    if (mapped.kind === "workout") {
      if (mapped.workout.end <= mapped.workout.start) {
        run.results.push({
          kind: "record",
          index,
          status: "rejected",
          reason: "malformed",
        });
        return;
      }
      workouts.push({ index, workout: mapped.workout });
      return;
    }
    pendingRecords.set(index, mapped.skipped);
    const target = mapped.sameReadingCheck ? spot : dense;
    for (const row of mapped.rows) target.push({ row, record: index });
  });

  const rowOutcomes = new Map<number, RowOutcome[]>();
  const note = (record: number, outcome: RowOutcome, row: PendingRow) => {
    const list = rowOutcomes.get(record) ?? [];
    list.push(outcome);
    rowOutcomes.set(record, list);
    if (outcome.status === "inserted" || outcome.status === "updated") {
      run.touched.push({ type: row.type, measuredAt: row.measuredAt });
    }
    if (outcome.status !== "skipped") run.delivered = true;
  };
  await run.timer.time("records", async () => {
    for (const [stream, sameReadingCheck] of [
      [spot, true],
      [dense, false],
    ] as const) {
      for (let at = 0; at < stream.length; at += WRITE_BATCH) {
        const chunk = stream.slice(at, at + WRITE_BATCH);
        const outcomes = await run.sink.writeRows(
          chunk.map((c) => c.row),
          { sameReadingCheck, hourlyPulse: false },
        );
        chunk.forEach((c, i) => note(c.record, outcomes[i]!, c.row));
      }
    }
  });
  for (const [index, skipped] of pendingRecords) {
    run.results.push({
      kind: "record",
      index,
      ...combine(rowOutcomes.get(index) ?? [], skipped),
    });
  }
  if (meals.length > 0) {
    await run.timer.time("meals", () => writeMealRecords(run, meals));
  }
  if (cycle.length > 0) {
    await run.timer.time("cycle", () => writeCycleRecords(run, cycle));
  }
  if (details.length > 0) {
    await run.timer.time("cycleDetails", () =>
      writeCycleDetailRecords(run, details),
    );
  }
  if (heights.length > 0) {
    await run.timer.time("heights", () => writeHeights(run, heights));
  }
  if (workouts.length > 0) {
    const sessions = workouts.map((w) => w.workout);
    const outcomes = await run.timer.time("workouts", () =>
      run.sink.writeWorkouts(sessions, "androidx"),
    );
    workouts.forEach((w, i) => {
      const o = outcomes[i]!;
      run.results.push({
        kind: "record",
        index: w.index,
        status: o.status as HcItemStatus,
        ...(o.status === "skipped" ? { reason: o.reason } : {}),
      });
      if (o.status !== "skipped") run.delivered = true;
    });
    // A session sent again with new totals, curve or route reads anew too.
    if (
      outcomes.some((o) => o.status === "inserted" || o.status === "updated")
    ) {
      invalidateUserMeasurements(run.input.userId);
    }
  }
}

/**
 * Menstruation records onto cycle day-logs, through the export import's own
 * write (`HcCycleWriter`): one day-log per day, never over a day the person or
 * another source logged. A flow record owns its day (`hc:<uuid>`); a period
 * record fills each day it covers that no flow record names
 * (`hc:<uuid>:<epoch day>`), as light flow. Of two flow records on one day
 * the heavier flow stands, as the export's per-day maximum. A re-sent record
 * that no longer names a day it wrote takes that day back out.
 *
 * Behind the cycle module: while it is off every cycle record answers
 * `skipped`, reason `cycle_module_off`, and nothing is written.
 */
async function writeCycleRecords(
  run: BatchRun,
  records: ReadonlyArray<{ index: number; uuid: string; days: HcCycleDay[] }>,
): Promise<void> {
  const { prisma, input } = run;
  if (!(await isCycleAvailableForUser(input.userId))) {
    for (const { index } of records) {
      run.results.push({
        kind: "record",
        index,
        status: "skipped",
        reason: "cycle_module_off",
      });
    }
    return;
  }

  // The rows these records wrote before, to take back days they dropped.
  const own = await prisma.cycleDayLog.findMany({
    where: {
      userId: input.userId,
      source: HC_SOURCE,
      deletedAt: null,
      OR: records.flatMap(({ uuid }) => [
        { externalId: hcExternalId(uuid) },
        { externalId: { startsWith: `${hcExternalId(uuid)}:` } },
      ]),
    },
    select: { id: true, date: true, externalId: true, hcRecordRefs: true },
  });
  const named = new Set(
    records.flatMap((r) => r.days.map((d) => `${d.externalId}|${d.dayKey}`)),
  );
  const dropped = own.filter((r) => !named.has(`${r.externalId}|${r.date}`));
  if (dropped.length > 0) {
    await retireHcFlowDays(prisma, input.userId, input.timezone, dropped, {
      releaseExternalId: true,
    });
  }

  const dates = [
    ...new Set(records.flatMap((r) => r.days.map((d) => d.dayKey))),
  ];
  const byDate = new Map(
    (
      await prisma.cycleDayLog.findMany({
        where: { userId: input.userId, date: { in: dates } },
        select: {
          date: true,
          source: true,
          externalId: true,
          flow: true,
          deletedAt: true,
        },
      })
    ).map((r) => [r.date, r]),
  );
  const writer = await HcCycleWriter.load(prisma, input.userId, input.timezone);

  // Flow records first, so a period in the same batch never fills a day a
  // flow record names.
  const ordered = [...records].sort(
    (a, b) =>
      Number(a.days[0]?.fromPeriod ?? true) -
        Number(b.days[0]?.fromPeriod ?? true) || a.index - b.index,
  );
  let wrote = false;
  for (const { index, days } of ordered) {
    const outcomes: RowOutcome[] = [];
    for (const day of days) {
      const prior = byDate.get(day.dayKey);
      if (prior && !HcCycleWriter.mayWrite(prior.source)) {
        outcomes.push({ status: "skipped", reason: "day_logged_elsewhere" });
        continue;
      }
      const ownedByOther =
        prior !== undefined &&
        prior.deletedAt === null &&
        prior.externalId !== day.externalId;
      if (ownedByOther) {
        // A period day under another record: the day already bleeds.
        if (day.fromPeriod) {
          outcomes.push({ status: "unchanged" });
          continue;
        }
        // Another flow record's day (`hc:<uuid>`, no day suffix) keeps the
        // heavier flow; a period-filled or export-written day yields.
        const otherFlow = /^hc:[^:]+$/.test(prior.externalId ?? "");
        if (otherFlow && !isHeavierFlow(day.flow, prior.flow)) {
          outcomes.push({ status: "skipped", reason: "heavier_flow_same_day" });
          continue;
        }
      }
      try {
        const written = await writer.write(
          day.dayKey,
          day.flow,
          day.externalId,
        );
        if (written.refused) {
          // The person deleted this day in HealthLog: it stays deleted.
          outcomes.push(DELETED_IN_HEALTHLOG_ENTRY);
          continue;
        }
        byDate.set(day.dayKey, {
          date: day.dayKey,
          source: HC_SOURCE,
          externalId: day.externalId,
          flow: day.flow,
          deletedAt: null,
        });
        if (!written.existed) outcomes.push({ status: "inserted" });
        else if (written.changed) outcomes.push({ status: "updated" });
        else outcomes.push({ status: "unchanged" });
        if (!written.existed || written.changed) wrote = true;
      } catch (err: unknown) {
        if (!isContentRefusal(err)) throw err;
        console.error("[health-connect] cycle day refused", err);
        outcomes.push({ status: "skipped", reason: UNWRITABLE_REASON });
      }
    }
    run.results.push({
      kind: "record",
      index,
      ...combine(outcomes, days.length === 0 ? ["malformed"] : []),
    });
  }
  if (wrote) invalidateUserHealthContext(input.userId);
}

/**
 * Hydration day totals onto the day's Health Connect `water` row, through the
 * one Health Connect day-total write the meal totals and the export import
 * use (`writeHealthConnectDayTotals`). Health Connect's own aggregate already
 * applied its app priority; the read-time fold (`foldNutrientDay`) weighs the
 * row against the other sources. Behind the opt-in nutrients module, as every
 * nutrient ingest. A failed write throws, so the batch fails and the phone
 * sends it again.
 */
async function writeHydration(
  run: BatchRun,
  days: ReadonlyArray<{ index: number; dayKey: string; litres: number }>,
): Promise<void> {
  if (days.length === 0) return;
  if (!(await isModuleEnabled(run.input.userId, "nutrients"))) {
    for (const { index } of days) {
      run.results.push({
        kind: "aggregate",
        index,
        status: "skipped",
        reason: "nutrients_module_off",
      });
    }
    return;
  }
  let wrote = false;
  for (let at = 0; at < days.length; at += WRITE_BATCH) {
    const chunk = days.slice(at, at + WRITE_BATCH);
    const outcomes = await writeHealthConnectDayTotals(
      run.prisma,
      run.input.userId,
      chunk.map((d) => ({
        day: d.dayKey,
        code: "water",
        amount: hcHydrationMl(d.litres),
      })),
      { zeroRemoves: true },
    );
    chunk.forEach((d, i) => {
      const o = outcomes[i]!;
      run.results.push({ kind: "aggregate", index: d.index, ...o });
      if (o.status === "inserted" || o.status === "updated") wrote = true;
    });
  }
  if (wrote) invalidateUserHealthContext(run.input.userId);
}

async function writeAggregates(run: BatchRun): Promise<void> {
  // ── Aggregates ────────────────────────────────────────────────────────
  const days = new Map<
    MeasurementType,
    Array<{ index: number; dayKey: string; value: number; computedAt?: Date }>
  >();
  const hourly: Array<{ index: number; row: PendingRow }> = [];
  const hydration: Array<{ index: number; dayKey: string; litres: number }> =
    [];
  const screenTime: Array<{ index: number; day: HcScreenTimeDay }> = [];
  run.input.aggregates.forEach((raw, index) => {
    const parsed = hcAggregateSchema.safeParse(raw);
    if (!parsed.success) {
      const metric =
        typeof raw === "object" && raw !== null && "metric" in raw
          ? (raw as { metric: unknown }).metric
          : undefined;
      const known =
        metric === "HEART_RATE_BPM" ||
        metric === "OXYGEN_SATURATION_PCT" ||
        metric === "HYDRATION_VOLUME_TOTAL" ||
        metric === SCREEN_TIME_DAY_METRIC ||
        (typeof metric === "string" && metric in DAILY_METRIC_TYPE);
      run.results.push(
        typeof metric === "string" && !known
          ? {
              kind: "aggregate",
              index,
              status: "skipped",
              reason: "type_not_wanted",
            }
          : {
              kind: "aggregate",
              index,
              status: "rejected",
              reason: "malformed",
            },
      );
      return;
    }
    const agg = parsed.data;
    if (agg.metric === "HEART_RATE_BPM") {
      hourly.push({ index, row: mapHourlyPulse(agg) });
      return;
    }
    if (agg.metric === "OXYGEN_SATURATION_PCT") {
      hourly.push({ index, row: mapHourlyOxygenSaturation(agg) });
      return;
    }
    if (agg.metric === "HYDRATION_VOLUME_TOTAL") {
      hydration.push({ index, dayKey: agg.day, litres: agg.value });
      return;
    }
    if (agg.metric === SCREEN_TIME_DAY_METRIC) {
      screenTime.push({ index, day: agg });
      return;
    }
    const { type, factor } = DAILY_METRIC_TYPE[agg.metric];
    const list = days.get(type) ?? [];
    list.push({
      index,
      dayKey: agg.day,
      value: importValue(agg.value * factor),
      ...(agg.computedAt ? { computedAt: new Date(agg.computedAt) } : {}),
    });
    days.set(type, list);
  });
  for (const [type, list] of days) {
    for (let at = 0; at < list.length; at += WRITE_BATCH) {
      const chunk = list.slice(at, at + WRITE_BATCH);
      const { outcomes, measuredAt } = await run.sink.writeDayTotals(
        type,
        chunk,
        run.input.timezone,
      );
      chunk.forEach((d, i) => {
        const o = outcomes[i]!;
        run.results.push({ kind: "aggregate", index: d.index, ...o });
        if (o.status === "inserted" || o.status === "updated") {
          run.touched.push({ type, measuredAt: measuredAt[i]! });
        }
        if (o.status !== "skipped") run.delivered = true;
      });
    }
  }
  await writeHydration(run, hydration);
  const phone = await writeScreenTimeDays(
    run.prisma,
    run.sink,
    { userId: run.input.userId, timezone: run.input.timezone },
    screenTime,
  );
  // Not a delivery stamp: screen time comes from the phone's usage access,
  // and a phone whose Health Connect source died must still read as stalled.
  for (const r of phone.results) {
    run.results.push({ kind: "aggregate", ...r });
  }
  run.touched.push(...phone.touched);
  for (let at = 0; at < hourly.length; at += WRITE_BATCH) {
    const chunk = hourly.slice(at, at + WRITE_BATCH);
    const outcomes = await run.sink.writeRows(
      chunk.map((h) => h.row),
      { sameReadingCheck: false, hourlyPulse: true },
    );
    chunk.forEach((h, i) => {
      const o = outcomes[i]!;
      run.results.push({ kind: "aggregate", index: h.index, ...o });
      if (o.status === "inserted" || o.status === "updated") {
        run.touched.push({ type: h.row.type, measuredAt: h.row.measuredAt });
      }
    });
  }
}

async function writeDeletes(
  run: BatchRun,
  prisma: PrismaClient,
): Promise<void> {
  const ids: Array<{ index: number; id: string }> = [];
  run.input.deletes.forEach((raw, index) => {
    const parsed = hcRecordId.safeParse(raw);
    if (parsed.success) ids.push({ index, id: parsed.data });
    else
      run.results.push({
        kind: "delete",
        index,
        status: "rejected",
        reason: "malformed",
      });
  });
  if (ids.length > 0) {
    const deleted = await deleteRecords(
      prisma,
      run.input.userId,
      ids.map((d) => d.id),
      run.touched,
      { mealDays: run.mealDays, timezone: run.input.timezone },
    );
    for (const { index, id } of ids) {
      run.results.push({
        kind: "delete",
        index,
        status: deleted.has(id) ? "deleted" : "not_found",
      });
    }
  }
}

/**
 * Soft-delete the rows the listed records became: `hc:<uuid>` and every
 * `hc:<uuid>:<n>` row (heart-rate samples, sleep stages) of this source, the
 * cycle days of a flow or period record, and the workout of that id. Answers the ids that removed anything; pushes the
 * removed rows' identities onto `touched` for the rollup tail.
 */
async function deleteRecords(
  prisma: PrismaClient,
  userId: string,
  uuids: readonly string[],
  touched: Array<{ type: MeasurementType; measuredAt: Date }>,
  { mealDays, timezone }: { mealDays: Set<string>; timezone: string },
): Promise<Set<string>> {
  const unique = [...new Set(uuids)];
  const where = {
    userId,
    source: HC_SOURCE,
    deletedAt: null,
    OR: unique.flatMap((uuid) => [
      { externalId: hcExternalId(uuid) },
      { externalId: { startsWith: `${hcExternalId(uuid)}:` } },
    ]),
  };
  const rows = await prisma.measurement.findMany({
    where,
    select: { id: true, type: true, measuredAt: true, externalId: true },
  });
  const hit = new Set<string>();
  if (rows.length > 0) {
    await underMeasurementLock(prisma, userId, (tx) =>
      tx.measurement.updateMany({
        where: { userId, id: { in: rows.map((r) => r.id) }, deletedAt: null },
        data: { deletedAt: new Date(), syncVersion: { increment: 1 } },
      }),
    );
    invalidateUserMeasurements(userId);
    for (const r of rows) {
      touched.push({ type: r.type, measuredAt: r.measuredAt });
      // `hc:<uuid>` or `hc:<uuid>:<n>`: the uuid is the second segment.
      const uuid = r.externalId?.split(":")[1];
      if (uuid) hit.add(uuid);
    }
  }
  const mealIds = await deleteMealsByExternalId(
    prisma,
    userId,
    MEAL_SOURCE.HEALTH_CONNECT,
    unique.map((uuid) => hcExternalId(uuid)),
  );
  for (const [externalId, occurredAt] of mealIds) {
    const uuid = externalId.split(":")[1];
    if (uuid) hit.add(uuid);
    mealDays.add(userDayKey(occurredAt, timezone));
  }
  const days = await prisma.cycleDayLog.findMany({
    where: {
      userId,
      source: HC_SOURCE,
      deletedAt: null,
      OR: where.OR,
    },
    select: { id: true, date: true, externalId: true, hcRecordRefs: true },
  });
  if (days.length > 0) {
    await retireHcFlowDays(prisma, userId, timezone, days);
    for (const d of days) {
      const uuid = d.externalId?.split(":")[1];
      if (uuid) hit.add(uuid);
    }
  }
  for (const uuid of await releaseHcCycleDetails(
    prisma,
    userId,
    timezone,
    unique,
  )) {
    hit.add(uuid);
  }
  const workouts = await deleteSourceWorkouts(
    userId,
    unique.map((uuid) => hcExternalId(uuid)),
    HC_SOURCE,
  );
  for (const externalId of workouts.deletedExternalIds) {
    const uuid = externalId.split(":")[1];
    if (uuid) hit.add(uuid);
  }
  return hit;
}
