/**
 * The one write path for meal entries (#1116): the batch route, the Health
 * Connect sync and the Health Connect export import all land here, so a meal
 * reads the same whichever way it arrived.
 *
 * Per entry, in request order:
 *   - checked against the nutrient catalog (code, canonical unit, the per-day
 *     plausibility cap as a ceiling) and the clock; a failure skips the entry;
 *   - matched on `(userId, source, externalId)`: new → `inserted`; a live row
 *     with any field different → `updated` (the entry replaces it whole);
 *     everything equal → `unchanged`;
 *   - a tombstone the source itself reported (`deletes`) → `updated`: the
 *     source sending the meal again means it is there again, so its row is
 *     live once more ({@link deletedAtSource}, the measurements' rule in
 *     `@/lib/sync/tombstone-repost`);
 *   - a meal deleted in HealthLog → `skipped deleted`, for good: by its
 *     tombstone, and by its key once that is purged (`./import-keys`). Only a
 *     file the person imports brings it back (`origin`, the measurements'
 *     and workouts' rule `personDeletionHolds`).
 *
 * Nothing here writes a day total. Apple Health and bridges send their own;
 * for Health Connect, which sends none, the callers derive them from the
 * meals afterwards (`./day-totals`).
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { decryptFromBytes, encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import {
  NUTRIENT_CATALOG,
  SYNCABLE_NUTRIENT_CODES,
  type NutrientCode,
} from "@/lib/nutrients/catalog";
import { ownRecord } from "@/lib/own-key";
import {
  MEAL_NAME_MAX,
  isMealType,
  type MealNutrientAmount,
  type MealSource,
  type MealType,
} from "@/lib/nutrition/meals/shared";
import { heldMealKeys } from "@/lib/nutrition/meals/import-keys";
import {
  personDeletionHolds,
  type RecordWriteOrigin,
} from "@/lib/sync/tombstone-repost";
import type { MealSkipReason } from "@/lib/validations/nutrition-meals";

/** How far ahead of the server clock a meal may start. */
const FUTURE_TOLERANCE_MS = 24 * 60 * 60 * 1000;

const SYNCABLE: ReadonlySet<string> = new Set(SYNCABLE_NUTRIENT_CODES);

export interface MealWriteEntry {
  externalId: string;
  occurredAt: Date;
  endedAt: Date | null;
  name: string | null;
  mealType: MealType;
  nutrients: Readonly<Record<string, MealNutrientAmount>>;
  /** The app that logged it, where the source names one. */
  sourceApp?: string | null;
}

export type MealWriteResult =
  | {
      status: "inserted" | "updated" | "unchanged";
      id: string;
      /** On `updated`: when the stored meal was eaten before this write. */
      previousOccurredAt?: Date;
    }
  | { status: "skipped"; reason: MealSkipReason };

type MealDb = Pick<
  PrismaClient,
  "mealEntry" | "mealImportKey" | "$transaction"
>;

/** The stored form of one entry, after the checks. */
interface Normal {
  occurredAt: Date;
  endedAt: Date | null;
  name: string | null;
  mealType: MealType;
  nutrients: Record<string, number>;
  sourceApp: string | null;
}

/** Check one entry; the stored form, or the reason it is skipped. */
export function normaliseMeal(
  entry: MealWriteEntry,
  now: Date,
): { ok: true; value: Normal } | { ok: false; reason: MealSkipReason } {
  const nutrients = ownRecord<number>();
  for (const [code, value] of Object.entries(entry.nutrients)) {
    if (!SYNCABLE.has(code)) return { ok: false, reason: "unknown_nutrient" };
    const def = NUTRIENT_CATALOG[code as NutrientCode];
    if (value.unit !== def.unit) return { ok: false, reason: "unit_mismatch" };
    if (!Number.isFinite(value.amount) || value.amount < 0) {
      return { ok: false, reason: "value_out_of_range" };
    }
    if (value.amount > def.plausibleDailyMax) {
      return { ok: false, reason: "value_out_of_range" };
    }
    nutrients[code] = Math.round(value.amount * 1000) / 1000;
  }
  const occurred = entry.occurredAt.getTime();
  if (
    !Number.isFinite(occurred) ||
    occurred > now.getTime() + FUTURE_TOLERANCE_MS
  ) {
    return { ok: false, reason: "time_invalid" };
  }
  let endedAt = entry.endedAt;
  if (endedAt) {
    if (!Number.isFinite(endedAt.getTime()) || endedAt.getTime() < occurred) {
      return { ok: false, reason: "time_invalid" };
    }
    if (endedAt.getTime() === occurred) endedAt = null;
  }
  const trimmed = entry.name?.trim() ?? "";
  const name = trimmed ? trimmed.slice(0, MEAL_NAME_MAX) : null;
  if (!name && Object.keys(nutrients).length === 0) {
    return { ok: false, reason: "empty" };
  }
  return {
    ok: true,
    value: {
      occurredAt: entry.occurredAt,
      endedAt,
      name,
      mealType: isMealType(entry.mealType) ? entry.mealType : "unknown",
      nutrients,
      sourceApp: entry.sourceApp?.slice(0, 255) || null,
    },
  };
}

/** A stable string of the nutrient map, for the equality check. */
function nutrientKey(map: Readonly<Record<string, number>>): string {
  return JSON.stringify(
    Object.keys(map)
      .sort()
      .map((k) => [k, map[k]]),
  );
}

function same(a: Normal, b: Normal): boolean {
  return (
    a.occurredAt.getTime() === b.occurredAt.getTime() &&
    (a.endedAt?.getTime() ?? null) === (b.endedAt?.getTime() ?? null) &&
    a.name === b.name &&
    a.mealType === b.mealType &&
    a.sourceApp === b.sourceApp &&
    nutrientKey(a.nutrients) === nutrientKey(b.nutrients)
  );
}

/** Open a sealed name; null when missing or unreadable. */
export function openMealName(buf: Uint8Array | null): string | null {
  if (!buf || buf.byteLength === 0) return null;
  try {
    return decryptFromBytes(buf);
  } catch {
    return null;
  }
}

/** Seal a name for storage. */
export function sealMealName(
  name: string | null,
): Uint8Array<ArrayBuffer> | null {
  return name ? encryptToBytes(name) : null;
}

/** Read a stored nutrient map back, dropping anything that is not a number. */
export function storedNutrients(
  value: Prisma.JsonValue,
): Record<string, number> {
  const out = ownRecord<number>();
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    }
  }
  return out;
}

/**
 * The source reported this deletion, so the source may bring the meal back.
 * False for a live row, one the person deleted, and a tombstone from before
 * the origin was kept that migration 0727 could not prove.
 */
export function deletedAtSource(row: {
  deletedAt: Date | null;
  sourceDeletedAt: Date | null;
}): boolean {
  return (
    row.deletedAt !== null &&
    row.sourceDeletedAt?.getTime() === row.deletedAt.getTime()
  );
}

interface Slot {
  id: string | null;
  /** Deleted by the person: no re-post brings it back. */
  deleted: boolean;
  /** A deletion this write lifts: the source's own, or any under an import. */
  tombstone: Date | null;
  revive: Date | null;
  value: Normal;
  /** Whether the row is new in this batch, or changed and owed an update. */
  pending: "insert" | "update" | null;
  /** Request positions whose answer waits for the insert's id. */
  waiting: number[];
}

/**
 * Write a batch of meals for one user and source. Answers one result per
 * entry, index-aligned.
 */
export async function writeMeals(
  db: MealDb,
  userId: string,
  source: MealSource,
  entries: readonly MealWriteEntry[],
  {
    now = new Date(),
    origin = "sync",
  }: { now?: Date; origin?: RecordWriteOrigin } = {},
): Promise<MealWriteResult[]> {
  const results: MealWriteResult[] = new Array(entries.length);
  const checked: Array<{ index: number; externalId: string; value: Normal }> =
    [];
  entries.forEach((entry, index) => {
    const n = normaliseMeal(entry, now);
    if (n.ok)
      checked.push({ index, externalId: entry.externalId, value: n.value });
    else results[index] = { status: "skipped", reason: n.reason };
  });
  if (checked.length === 0) return results;

  const stored = await db.mealEntry.findMany({
    where: {
      userId,
      source,
      externalId: { in: [...new Set(checked.map((c) => c.externalId))] },
    },
  });
  const slots = new Map<string, Slot>();
  for (const row of stored) {
    const lifts = deletedAtSource(row) || !personDeletionHolds(origin);
    slots.set(row.externalId, {
      id: row.id,
      deleted: row.deletedAt !== null && !lifts,
      tombstone: lifts ? row.deletedAt : null,
      revive: null,
      value: {
        occurredAt: row.occurredAt,
        endedAt: row.endedAt,
        name: openMealName(row.nameEncrypted),
        mealType: isMealType(row.mealType) ? row.mealType : "unknown",
        nutrients: storedNutrients(row.nutrients),
        sourceApp: row.sourceApp,
      },
      pending: null,
      waiting: [],
    });
  }

  // Read after the rows: a purge in between has moved the key by then.
  const fresh = [...new Set(checked.map((c) => c.externalId))].filter(
    (id) => !slots.has(id),
  );
  let purged = await heldMealKeys(db, userId, source, fresh);
  if (purged.size > 0 && !personDeletionHolds(origin)) {
    await db.mealImportKey.deleteMany({
      where: { userId, source, externalId: { in: [...purged] } },
    });
    purged = new Set();
  }

  // In request order, so an id sent twice in one batch reads as an insert
  // followed by an update, exactly as two batches would.
  for (const { index, externalId, value } of checked) {
    const slot = slots.get(externalId);
    if (purged.has(externalId)) {
      results[index] = { status: "skipped", reason: "deleted" };
      continue;
    }
    if (!slot) {
      slots.set(externalId, {
        id: null,
        deleted: false,
        tombstone: null,
        revive: null,
        value,
        pending: "insert",
        waiting: [index],
      });
      results[index] = { status: "inserted", id: "" };
      continue;
    }
    if (slot.deleted) {
      results[index] = { status: "skipped", reason: "deleted" };
      continue;
    }
    const status =
      slot.tombstone === null && same(slot.value, value)
        ? "unchanged"
        : "updated";
    if (slot.tombstone) {
      slot.revive = slot.tombstone;
      slot.tombstone = null;
    }
    const previousOccurredAt = slot.value.occurredAt;
    if (status === "updated") {
      slot.value = value;
      if (slot.pending === null) slot.pending = "update";
    }
    if (slot.id) {
      results[index] =
        status === "updated"
          ? { status, id: slot.id, previousOccurredAt }
          : { status, id: slot.id };
    } else {
      results[index] = { status, id: "" };
      slot.waiting.push(index);
    }
  }

  const fail = (indices: readonly number[]) => {
    for (const i of indices) {
      results[i] = { status: "skipped", reason: "upsert_failed" };
    }
  };

  const inserts = [...slots.entries()].filter(
    ([, s]) => s.pending === "insert",
  );
  if (inserts.length > 0) {
    try {
      const created = await db.mealEntry.createManyAndReturn({
        data: inserts.map(([externalId, s]) => ({
          userId,
          source,
          externalId,
          occurredAt: s.value.occurredAt,
          endedAt: s.value.endedAt,
          nameEncrypted: sealMealName(s.value.name),
          mealType: s.value.mealType,
          nutrients: s.value.nutrients,
          sourceApp: s.value.sourceApp,
        })),
        // A racing batch for the same id wins; this one answers
        // `upsert_failed` and the retry reads the row it wrote.
        skipDuplicates: true,
        select: { id: true, externalId: true },
      });
      const ids = new Map(created.map((r) => [r.externalId, r.id]));
      for (const [externalId, s] of inserts) {
        const id = ids.get(externalId);
        if (!id) {
          fail(s.waiting);
          continue;
        }
        for (const i of s.waiting) {
          const r = results[i];
          if (r && r.status !== "skipped") results[i] = { ...r, id };
        }
      }
    } catch {
      for (const [, s] of inserts) fail(s.waiting);
    }
  }

  const updates = [...slots.values()].filter(
    (s): s is Slot & { id: string } => s.pending === "update" && s.id !== null,
  );
  if (updates.length > 0) {
    try {
      await db.$transaction(
        updates.map((s) =>
          db.mealEntry.update({
            // A meal the person deletes in between stays deleted: the
            // revival names the tombstone it lifts.
            where: { id: s.id, ...(s.revive && { deletedAt: s.revive }) },
            data: {
              ...(s.revive && {
                deletedAt: null,
                sourceDeletedAt: null,
                deletedByPersonAt: null,
              }),
              occurredAt: s.value.occurredAt,
              endedAt: s.value.endedAt,
              nameEncrypted: sealMealName(s.value.name),
              mealType: s.value.mealType,
              nutrients: s.value.nutrients,
              sourceApp: s.value.sourceApp,
            },
          }),
        ),
      );
    } catch {
      const failed = new Set(updates.map((s) => s.id));
      results.forEach((r, i) => {
        if (r && r.status !== "skipped" && failed.has(r.id)) {
          results[i] = { status: "skipped", reason: "upsert_failed" };
        }
      });
    }
  }
  return results;
}

/**
 * Tombstone the meals a source deleted, as its own deletion, which it may lift
 * again. Answers, by external id, when each live meal of that source it
 * removed was eaten; an unknown or already deleted id is not in it.
 */
export async function deleteMealsByExternalId(
  db: Pick<PrismaClient, "mealEntry">,
  userId: string,
  source: MealSource,
  externalIds: readonly string[],
  now: Date = new Date(),
): Promise<Map<string, Date>> {
  const unique = [...new Set(externalIds)];
  if (unique.length === 0) return new Map();
  const where = {
    userId,
    source,
    externalId: { in: unique },
    deletedAt: null,
  };
  const rows = await db.mealEntry.findMany({
    where,
    select: { externalId: true, occurredAt: true },
  });
  if (rows.length > 0) {
    await db.mealEntry.updateMany({
      where,
      data: { deletedAt: now, sourceDeletedAt: now },
    });
  }
  return new Map(rows.map((r) => [r.externalId, r.occurredAt]));
}
