/**
 * One batch of the Android Health Connect sync: records, aggregates and
 * deletes onto rows, through the export import's own mapper and write path
 * (`@/lib/import/health-connect/{records,sink}`).
 *
 * Every item answers one result at its index. A record that becomes several
 * rows (a blood-pressure pair, a heart-rate series, a sleep session's stages)
 * answers once: `inserted` when any row was new, else `updated`, else
 * `unchanged`, else `skipped` with the first reason. Rows of it that were not
 * usable are counted beside that (`refusedRows`), or `inserted` would hide
 * them.
 */
import type { MeasurementType, PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultPrisma } from "@/lib/db";
import {
  HealthConnectSink,
  HC_SOURCE,
  type PendingRow,
  type RowOutcome,
} from "@/lib/import/health-connect/sink";
import {
  refusedRowsOf,
  type RefusedRows,
} from "@/lib/import/health-connect/pending";
import {
  DAILY_METRIC_TYPE,
  isPhoneFoldedHourly,
  mapHourlyPulse,
  mapLiveRecord,
  mapPhoneFoldedHour,
  type HcCycleDay,
  type HcCycleDetail,
} from "@/lib/import/health-connect/records";
import type { LeavesOut } from "@/lib/import/health-connect/skip-packages";
import { importValue } from "@/lib/integrations/import-value";
import { sentComputedAt } from "@/lib/measurements/computed-at";
import {
  storedReplaces,
  type ReplacedTotal,
} from "@/lib/measurements/day-total-replaces";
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
import { parseHcRecord } from "./parse-record";
import type { WorkoutPart } from "@/lib/workouts/omit-invalid-parts";
import { writeHydration, type SentWaterDay } from "./batch-water";
import { inPhoneTurn, type SendingPhone } from "./phone-figures";
import { invalidateUserHealthContext } from "@/lib/cache/invalidate";
import {
  HC_SYNC_RECORD_TYPES,
  hcAggregateSchema,
  hcRecordId,
  type HcItemStatus,
} from "@/lib/validations/health-connect-sync";
import { isContentRefusal, UNWRITABLE_REASON } from "@/lib/prisma-errors";
import { ownValue } from "@/lib/own-key";
import type { MealWriteEntry } from "@/lib/nutrition/meals/write";
import { isCycleAvailableForUser } from "@/lib/cycle/gate";
import { DELETED_IN_HEALTHLOG_ENTRY } from "@/lib/sync/tombstone-repost";
import { HcCycleWriter } from "@/lib/import/health-connect/cycle-days";
import { retireHcFlowDays } from "@/lib/cycle/health-connect-details";
import {
  deleteRecords,
  nightsDeletedByPerson,
  retireDroppedStages,
  rowsOfRecords,
} from "./batch-deletes";
import {
  sentRecord,
  withoutPurgedCycleRecords,
  writeCycleDetailRecords,
  writeHeights,
  writeMealRecords,
  type SentCycleRecord,
} from "./batch-details";
import { writeWorkoutRecords, type WorkoutRecord } from "./batch-workouts";
import { SCREEN_TIME_DAY_METRIC } from "@/lib/screen-time/categories";
import { writeScreenTimeDays } from "@/lib/screen-time/write";
import type { HcScreenTimeDay } from "@/lib/validations/screen-time-sync";
import { describeError } from "@/lib/logging/describe-error";

/** Rows per write statement batch, as the export import writes them. */
const WRITE_BATCH = 500;

export interface HcItemResult {
  kind: "record" | "aggregate" | "delete";
  index: number;
  status: HcItemStatus;
  reason?: string;
  /** The parts of a stored exercise session that could not be read. */
  omitted?: WorkoutPart[];
  /** A stored meal's state, for a phone that sent `replaces` with it. */
  state?: string;
  /** Of an item of several rows: those not taken for what they hold. */
  refusedRows?: RefusedRows;
}

export interface HcBatchInput {
  userId: string;
  /** The phone that sent it: an account may have several (`phone-figures.ts`). */
  phone: SendingPhone;
  timezone: string;
  records: readonly unknown[];
  aggregates: readonly unknown[];
  deletes: readonly unknown[];
  /** The records that arrive through a direct integration. */
  leavesOut: LeavesOut;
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
  const reasons = outcomes
    .flatMap((o) => (o.status === "skipped" ? o.reason : []))
    .concat(extraSkips);
  const several = outcomes.length + extraSkips.length > 1;
  return {
    ...verdictOf(outcomes, reasons),
    ...(several && refusedRowsOf(reasons)),
  };
}

function verdictOf(
  outcomes: readonly RowOutcome[],
  reasons: readonly string[],
) {
  if (outcomes.some((o) => o.status === "inserted"))
    return { status: "inserted" as const };
  if (outcomes.some((o) => o.status === "updated"))
    return { status: "updated" as const };
  if (outcomes.some((o) => o.status === "unchanged"))
    return { status: "unchanged" as const };
  return { status: "skipped" as const, reason: reasons[0] ?? "no_value" };
}

/** What a day total says besides its figure, `replaces` as the row stores it. */
interface SentTotal {
  computedAt?: Date;
  replaces?: ReplacedTotal;
}

function sentTotal(
  agg: { computedAt?: string; replaces?: ReplacedTotal },
  stored: (total: number) => number,
): SentTotal {
  return {
    ...(agg.computedAt && { computedAt: sentComputedAt(agg.computedAt) }),
    replaces: storedReplaces(agg.replaces, stored),
  };
}

/** One batch's shared state while its three parts are written. */
export interface BatchRun {
  prisma: PrismaClient;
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
    sink: new HealthConnectSink(prisma, input.userId, "sync", input.phone),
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
  // Deletions first: an app revises a record by deleting it and writing it
  // again under the same id, and the phone sends both in one batch (#2358).
  // Health Connect hands over only records it still holds, so of the two the
  // record stands. A night the person deleted is kept out, and then the delete
  // that came with it says nothing either: what is shown of it stays.
  await writeRecords(run, (keptOut) =>
    run.timer.time("deletes", () => writeDeletes(run, prisma, keptOut)),
  );
  await run.timer.time("aggregates", () =>
    input.aggregates.length === 0
      ? Promise.resolve()
      : inPhoneTurn(prisma, input.userId, input.phone, () =>
          writeAggregates(run),
        ),
  );
}

async function writeRecords(
  run: BatchRun,
  deletesFirst: (keptOut: ReadonlySet<string>) => Promise<void>,
): Promise<void> {
  // ── Records ───────────────────────────────────────────────────────────
  // Rows of every record, written in two streams (spot readings take the
  // cross-source check, dense rows do not), each remembered by its record.
  const spot: Array<{ row: PendingRow; record: number }> = [];
  const dense: Array<{ row: PendingRow; record: number }> = [];
  const workouts: WorkoutRecord[] = [];
  const meals: Array<{ index: number; meal: MealWriteEntry }> = [];
  const cycle: Array<SentCycleRecord & { days: HcCycleDay[] }> = [];
  const details: Array<SentCycleRecord & { detail: HcCycleDetail }> = [];
  const heights: Array<{ index: number; heightCm: number; at: Date }> = [];
  const pendingRecords = new Map<number, string[]>();
  const nights: Array<{
    index: number;
    uuid: string;
    rows: readonly PendingRow[];
  }> = [];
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
    const parsed = parseHcRecord(raw);
    if (!parsed) {
      run.results.push({
        kind: "record",
        index,
        status: "rejected",
        reason: "malformed",
      });
      return;
    }
    const { record } = parsed;
    const isWorkout = record.type === "ExerciseSessionRecord";
    if (record.package && run.input.leavesOut(record.package, isWorkout)) {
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
          replaces: record.replaces,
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
      cycle.push({ ...sentRecord(index, record), days: mapped.days });
      return;
    }
    if (mapped.kind === "cycleDetail") {
      details.push({ ...sentRecord(index, record), detail: mapped.detail });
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
      workouts.push({
        index,
        workout: mapped.workout,
        omitted: parsed.omitted,
      });
      return;
    }
    pendingRecords.set(index, mapped.skipped);
    if (record.type === "SleepSessionRecord" && mapped.rows.length > 0) {
      nights.push({ index, uuid: record.id, rows: mapped.rows });
    }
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
  const gone = await run.timer.time("records", () =>
    nightsDeletedByPerson(run.prisma, run.input.userId, nights),
  );
  await deletesFirst(gone);
  await run.timer.time("records", async () => {
    // A night kept out changes nothing, so what is shown of it stays too.
    const written = nights.filter((n) => !gone.has(n.uuid));
    const keptOut = new Set<number>();
    for (const { index, uuid } of nights) {
      if (!gone.has(uuid)) continue;
      keptOut.add(index);
      pendingRecords.set(index, [DELETED_IN_HEALTHLOG_ENTRY.reason]);
    }
    await retireDroppedStages(
      run.prisma,
      run.input.userId,
      written.map((n) => n.uuid),
      written.flatMap((n) => n.rows),
      run.touched,
    );
    for (const [stream, sameReadingCheck] of [
      [spot, true],
      [dense.filter((d) => !keptOut.has(d.record)), false],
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
    await run.timer.time("workouts", () => writeWorkoutRecords(run, workouts));
  }
}

/**
 * Menstruation records onto cycle day-logs, through the export import's own
 * write (`HcCycleWriter`): one day-log per day, never over a day the person or
 * another source logged. A flow record owns its day (`hc:<uuid>`); a period
 * record fills each day it covers that no flow record names
 * (`hc:<uuid>:<epoch day>`), as light flow. Of two flow records on one day
 * the heavier flow stands, as the export's per-day maximum. A re-sent record
 * that no longer names a day it wrote takes that day back out. A record this
 * batch deletes is gone by now: the new one may come with it.
 * Behind the cycle module: while it is off every cycle record answers
 * `skipped`, reason `cycle_module_off`, and nothing is written.
 */
async function writeCycleRecords(
  run: BatchRun,
  sent: ReadonlyArray<SentCycleRecord & { days: HcCycleDay[] }>,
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

  // The rows these records wrote before, to take back days they dropped.
  const own = await prisma.cycleDayLog.findMany({
    where: {
      userId: input.userId,
      source: HC_SOURCE,
      deletedAt: null,
      OR: rowsOfRecords([...new Set(records.map(({ uuid }) => uuid))]),
    },
    select: { id: true, date: true, externalId: true, hcRecordRefs: true },
  });
  const named = new Set(
    records.flatMap((r) => r.days.map((d) => `${d.externalId}|${d.dayKey}`)),
  );
  const dropped = own.filter((r) => !named.has(`${r.externalId}|${r.date}`));
  if (dropped.length > 0) {
    await retireHcFlowDays(
      prisma,
      input.userId,
      input.timezone,
      dropped,
      mark,
      {
        releaseExternalId: true,
      },
    );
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
  const writer = await HcCycleWriter.load(
    prisma,
    input.userId,
    input.timezone,
    mark,
  );

  // Flow first: a period in the same batch never fills a flow record's day.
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
        console.error("[health-connect] cycle day refused", describeError(err));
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

async function writeAggregates(run: BatchRun): Promise<void> {
  // ── Aggregates ────────────────────────────────────────────────────────
  const days = new Map<
    MeasurementType,
    Array<{ index: number; dayKey: string; value: number } & SentTotal>
  >();
  const hourly: Array<{ index: number; row: PendingRow }> = [];
  const hydration: SentWaterDay[] = [];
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
        metric === "HYDRATION_VOLUME_TOTAL" ||
        metric === SCREEN_TIME_DAY_METRIC ||
        (typeof metric === "string" &&
          (isPhoneFoldedHourly(metric) || metric in DAILY_METRIC_TYPE));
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
    if (
      agg.metric === "OXYGEN_SATURATION_PCT" ||
      agg.metric === "RESPIRATORY_RATE_PER_MIN"
    ) {
      hourly.push({ index, row: mapPhoneFoldedHour(agg) });
      return;
    }
    if (agg.metric === "HYDRATION_VOLUME_TOTAL") {
      hydration.push({
        index,
        dayKey: agg.day,
        litres: agg.value,
        ...sentTotal(agg, hcHydrationMl),
      });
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
      ...sentTotal(agg, (total) => importValue(total * factor)),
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
    {
      userId: run.input.userId,
      timezone: run.input.timezone,
      phone: run.input.phone,
    },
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
  keptOut: ReadonlySet<string>,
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
      ids.map((d) => d.id).filter((id) => !keptOut.has(id)),
      run.touched,
      run.input.timezone,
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
