/**
 * The write phase of `POST /api/nutrients/batch`: land validated day totals
 * as one source's rows.
 *
 * Upsert key = the composite PK (userId, day, nutrient, source). The caller
 * picks the source from the credential (APPLE_HEALTH for the native client,
 * EXTERNAL for a bridge token) and this module writes only that source's rows,
 * so a manual water entry, a supplement total and the other day-total source
 * are never touched. A bridge's write wakes the owner's iOS devices with a
 * `nutrition` DATA_CHANGED (`push-relay/data-changed.ts`).
 *
 * Perf (measurements/batch shape): ONE indexed existence read splits the
 * entries into genuinely new (day, nutrient) pairs, landed by a single insert,
 * and existing ones, compared and updated in one transaction that holds the
 * rows' locks: a total another device writes meanwhile is the one compared
 * with. A pair another request inserted first joins the existing ones. A
 * write failure marks its WHOLE group `failed`, for the caller to have it sent
 * again, except a row the database refuses, which is left out by itself
 * ({@link settleFailedGroup}).
 *
 * When a total was computed decides which of two stands
 * (`@/lib/measurements/computed-at`), so one sent again unchanged takes the
 * later time ({@link confirmTotals}).
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { clockHorizon } from "@/lib/measurements/computed-at";
import {
  dayTotalRefusal,
  type DayTotalRefusal,
  type ReplacedTotal,
} from "@/lib/measurements/day-total-replaces";
import { annotate } from "@/lib/logging/context";
import { isContentRefusal } from "@/lib/prisma-errors";
import type { NutrientCode } from "@/lib/nutrients/catalog";
import { NUTRIENT_SOURCE, type NutrientSource } from "@/lib/nutrients/sources";
import { noteDataChanged } from "@/lib/push-relay/data-changed";
import { fireAndForget } from "@/lib/logging/fire-and-forget";
import { describeError } from "@/lib/logging/describe-error";

export interface ValidNutrientEntry {
  /** Position in the request, echoed in the per-entry result. */
  index: number;
  day: string;
  nutrient: NutrientCode;
  amount: number;
  unit: string;
  externalSourceVersion: string | null;
  /** When the client computed the total; an earlier one never replaces it. */
  computedAt?: Date | null;
  /** The total the device last sent for the day (`day-total-replaces.ts`). */
  replaces?: ReplacedTotal;
  /** Take the stored row away instead of storing this total of 0. */
  removes?: boolean;
  /**
   * From an export, which may have been written before the day was over. A
   * total a phone computed is only raised by it, and keeps its time.
   */
  fromExport?: boolean;
}

export interface NutrientWriteOutcome {
  inserted: number;
  updated: number;
  /**
   * Per entry: `inserted`, `updated` (a removal too), why the stored total
   * stays (`dayTotalRefusal`), or a failed write; `refused` when the database
   * does not take the row (`isContentRefusal`), so no other try will.
   */
  statuses: Array<{
    index: number;
    status: "inserted" | "updated" | "failed" | DayTotalRefusal;
    refused?: true;
  }>;
}

/** A batch writes up to 500 rows, updates one by one, while it holds their locks. */
const UPDATE_TIMEOUT_MS = 30_000;

const keyOf = (e: { day: string; nutrient: string }) =>
  `${e.day}::${e.nutrient}`;

/**
 * Overwrite the stored totals of `entries`, in order, under their rows' locks,
 * so nothing lands between the comparison and the write. A row that is gone
 * (its insert failed, or it was removed meanwhile) answers `failed`, and the
 * client sends the total again.
 */
async function overwriteStored(
  tx: Prisma.TransactionClient,
  userId: string,
  source: NutrientSource,
  entries: readonly ValidNutrientEntry[],
): Promise<NutrientWriteOutcome["statuses"]> {
  const rows = await tx.$queryRaw<
    Array<{
      day: string;
      nutrient: string;
      total: number;
      computedAt: Date | null;
    }>
  >`
    SELECT "day", "nutrient", "amount" AS "total", "computed_at" AS "computedAt"
      FROM "nutrient_intake_days"
     WHERE "user_id" = ${userId}
       AND "source" = ${source}
       AND ("day", "nutrient") IN (
         SELECT * FROM unnest(
           ${entries.map((e) => e.day)}::text[],
           ${entries.map((e) => e.nutrient)}::text[]))
     ORDER BY "day", "nutrient"
       FOR UPDATE`;
  const stored = new Map<string, { total: number; computedAt: Date | null }>(
    rows.map((r) => [keyOf(r), r]),
  );
  const statuses: NutrientWriteOutcome["statuses"] = [];
  for (const e of entries) {
    const held = stored.get(keyOf(e));
    if (!held) {
      const status = e.removes ? "updated" : "failed";
      statuses.push({ index: e.index, status });
      continue;
    }
    // Naming no total, an export cannot lower one a phone computed.
    const ofPhone = e.fromExport === true && held.computedAt !== null;
    const refusal = dayTotalRefusal(held, {
      total: e.amount,
      computedAt: e.computedAt,
      replaces: ofPhone ? null : e.replaces,
    });
    if (refusal) {
      statuses.push({ index: e.index, status: refusal });
      continue;
    }
    const where = {
      userId_day_nutrient_source: {
        userId,
        day: e.day,
        nutrient: e.nutrient,
        source,
      },
    };
    if (e.removes) {
      await tx.nutrientIntakeDay.delete({ where });
      stored.delete(keyOf(e));
    } else {
      // A total sent without `computedAt` leaves no time to compare with.
      const computedAt = e.computedAt ?? (ofPhone ? held.computedAt : null);
      await tx.nutrientIntakeDay.update({
        where,
        data: {
          amount: e.amount,
          unit: e.unit,
          externalSourceVersion: e.externalSourceVersion,
          computedAt,
        },
      });
      stored.set(keyOf(e), { total: e.amount, computedAt });
    }
    statuses.push({ index: e.index, status: "updated" });
  }
  return statuses;
}

/** A day total sent again as it is stored. */
export interface ConfirmedNutrientTotal {
  day: string;
  nutrient: NutrientCode;
  amount: number;
  computedAt: Date;
}

/**
 * Give confirmed totals their later time. `updated_at` stays: nothing a reader
 * sees has changed.
 */
export async function confirmTotals(
  db: PrismaClient | Prisma.TransactionClient,
  userId: string,
  source: NutrientSource,
  totals: readonly ConfirmedNutrientTotal[],
): Promise<void> {
  if (totals.length === 0) return;
  const days = totals.map((t) => t.day);
  const nutrients = totals.map((t) => t.nutrient);
  const amounts = totals.map((t) => t.amount);
  const times = totals.map((t) => t.computedAt.toISOString());
  const horizon = clockHorizon().toISOString();
  await db.$executeRaw`
    UPDATE "nutrient_intake_days" AS n SET "computed_at" = u."at"::timestamptz(3)
      FROM unnest(${days}::text[], ${nutrients}::text[], ${amounts}::float8[], ${times}::text[])
        AS u("day", "nutrient", "amount", "at")
     WHERE n."user_id" = ${userId} AND n."source" = ${source}
       AND n."day" = u."day" AND n."nutrient" = u."nutrient"
       AND n."amount" = u."amount"
       AND (n."computed_at" IS NULL
         OR n."computed_at" < u."at"::timestamptz(3)
         OR n."computed_at" > ${horizon}::timestamptz(3))`;
}

function addOutcome(to: NutrientWriteOutcome, from: NutrientWriteOutcome) {
  to.inserted += from.inserted;
  to.updated += from.updated;
  to.statuses.push(...from.statuses);
}

/**
 * Answer a group whose one write failed. A row the database refuses costs
 * only itself: each entry is written again alone. Any other failure is the
 * whole group's, and the caller has it sent again.
 */
async function settleFailedGroup(
  outcome: NutrientWriteOutcome,
  group: readonly ValidNutrientEntry[],
  err: unknown,
  writeAlone: (e: ValidNutrientEntry) => Promise<NutrientWriteOutcome>,
): Promise<void> {
  const refused = isContentRefusal(err);
  if (!refused || group.length === 1) {
    for (const { index } of group) {
      outcome.statuses.push({
        index,
        status: "failed",
        ...(refused && { refused }),
      });
    }
    return;
  }
  for (const e of group) {
    addOutcome(outcome, await writeAlone(e));
  }
}

/**
 * `db` is the client to write through; a caller passes its transaction so the
 * totals land or roll back with the write they derive from. Inside one,
 * `$transaction` is a savepoint, so a refused write leaves the caller's intact.
 */
export async function writeNutrientDayTotals(
  userId: string,
  source: NutrientSource,
  entries: ReadonlyArray<ValidNutrientEntry>,
  db: PrismaClient | Prisma.TransactionClient = prisma,
): Promise<NutrientWriteOutcome> {
  const outcome: NutrientWriteOutcome = {
    inserted: 0,
    updated: 0,
    statuses: [],
  };
  if (entries.length === 0) return outcome;
  const writeAlone = (e: ValidNutrientEntry) =>
    writeNutrientDayTotals(userId, source, [e], db);

  const existing = await db.nutrientIntakeDay.findMany({
    where: {
      userId,
      source,
      // Lists, not a condition per entry: the client keeps a compiled plan
      // per number of conditions (#2174). The key below decides.
      day: { in: [...new Set(entries.map((e) => e.day))] },
      nutrient: { in: [...new Set(entries.map((e) => e.nutrient))] },
    },
    select: { day: true, nutrient: true },
  });
  const existingKeys = new Set(existing.map(keyOf));

  const toInsert: ValidNutrientEntry[] = [];
  const toUpdate: ValidNutrientEntry[] = [];
  for (const e of entries) {
    const key = keyOf(e);
    (existingKeys.has(key) || e.removes ? toUpdate : toInsert).push(e);
    // The same day again in this batch meets the row the first one wrote.
    existingKeys.add(key);
  }

  if (toInsert.length > 0) {
    try {
      const rows = await db.$transaction(
        (tx) =>
          tx.nutrientIntakeDay.createManyAndReturn({
            data: toInsert.map((e) => ({
              userId,
              day: e.day,
              nutrient: e.nutrient,
              amount: e.amount,
              unit: e.unit,
              source,
              externalSourceVersion: e.externalSourceVersion,
              computedAt: e.computedAt ?? null,
            })),
            skipDuplicates: true,
            select: { day: true, nutrient: true },
          }),
        { timeout: UPDATE_TIMEOUT_MS },
      );
      const landed = new Set(rows.map(keyOf));
      // A concurrent request claimed one of these keys between the existence
      // probe and this insert: its row is there to compare with now.
      const raced = toInsert.filter((e) => !landed.has(keyOf(e)));
      toUpdate.unshift(...raced);
      for (const e of toInsert) {
        if (!landed.has(keyOf(e))) continue;
        outcome.inserted += 1;
        outcome.statuses.push({ index: e.index, status: "inserted" });
      }
      if (raced.length > 0) {
        annotate({
          action: { name: "nutrient.batch.insert_race" },
          meta: { attempted: toInsert.length, stored: landed.size },
        });
      }
    } catch (err: unknown) {
      console.error("[nutrient-batch] bulk insert failed", describeError(err));
      await settleFailedGroup(outcome, toInsert, err, writeAlone);
    }
  }

  if (toUpdate.length > 0) {
    try {
      const statuses = await db.$transaction(
        (tx) => overwriteStored(tx, userId, source, toUpdate),
        { timeout: UPDATE_TIMEOUT_MS },
      );
      for (const [i, status] of statuses.entries()) {
        // The row this entry was to meet is not there: the database refused
        // the entry before it for the same day. This one is written as new.
        if (status.status === "failed" && entries.length > 1) {
          addOutcome(outcome, await writeAlone(toUpdate[i]!));
          continue;
        }
        outcome.statuses.push(status);
        if (status.status === "updated") outcome.updated += 1;
      }
    } catch (err: unknown) {
      // Logged server-side only; the client sees the closed `upsert_failed`
      // reason, never raw exception text.
      console.error("[nutrient-batch] bulk update failed", describeError(err));
      await settleFailedGroup(outcome, toUpdate, err, writeAlone);
    }
  }
  // A bridge's or server-pulled connector's day totals wake the owner's iOS
  // devices (DATA_CHANGED); the phone's own Apple Health totals do not.
  if (
    (source === NUTRIENT_SOURCE.EXTERNAL ||
      source === NUTRIENT_SOURCE.SPARKYFITNESS) &&
    outcome.inserted + outcome.updated > 0
  ) {
    fireAndForget(() => noteDataChanged(userId, ["nutrition"]), {
      action: "notification.data_changed.note",
    });
  }
  return outcome;
}
