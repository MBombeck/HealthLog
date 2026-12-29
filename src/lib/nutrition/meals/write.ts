/**
 * The one write path for meal entries (#1116): the batch route, the Health
 * Connect sync and the Health Connect export import { describeError } from "@/lib/logging/describe-error";
import all land here, so a meal
 * reads the same whichever way it arrived.
 *
 * Per entry, in request order:
 *   - checked against the nutrient catalog (code, canonical unit, the per-day
 *     plausibility cap as a ceiling) and the clock; a failure skips the entry;
 *   - matched on `(userId, source, externalId)`: new → `inserted`; a live row
 *     with any field different → `updated` (the entry replaces it whole);
 *     everything equal → `unchanged`;
 *   - an entry that names no stored state and would take nutrients out of the
 *     meal → `skipped would_lose_nutrients` (`./state`);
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
import { underMeasurementLock } from "@/lib/export/restore-lock";
import { ownRecord } from "@/lib/own-key";
import { UNWRITABLE_REASON } from "@/lib/prisma-errors";
import { refusedAmong } from "@/lib/stored-or-refused";
import { ENTRY_INSTANT_FAR_PAST } from "@/lib/validations/entry-instant";
import {
  MEAL_NAME_MAX,
  WOULD_LOSE_NUTRIENTS,
  isMealType,
  type MealNutrientAmount,
  type MealSource,
  type MealType,
} from "@/lib/nutrition/meals/shared";
import { heldMealKeys } from "@/lib/nutrition/meals/import-keys";
import {
  mealState,
  nutrientKey,
  wouldLoseNutrients,
  type NamedState,
} from "@/lib/nutrition/meals/state";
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
  /** The stored state a part of the meal may replace (`./state`). */
  replaces?: NamedState;
}

export type MealWriteResult =
  | {
      status: "inserted" | "updated" | "unchanged";
      id: string;
      /** What the meal holds after the batch, for the next `replaces`. */
      state: string;
      /** On `updated`: when the stored meal was eaten before this write. */
      previousOccurredAt?: Date;
    }
  | { status: "skipped"; reason: MealSkipReason };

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
    occurred < ENTRY_INSTANT_FAR_PAST.getTime() ||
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
  /**
   * What the meal held before `value`, oldest first: the stored version, then
   * those sent before it in this batch. The last is what a refused one falls
   * back to.
   */
  earlier: Normal[];
  /** Whether the row is new in this batch, or changed and owed an update. */
  pending: "insert" | "update" | null;
  /** The versions the database does not take. */
  refused: Set<Normal>;
}

interface CheckedEntry {
  index: number;
  externalId: string;
  value: Normal;
  replaces: NamedState;
}

/** What became of one entry, before the rows it concerns are written. */
type Verdict =
  | {
      status: "inserted" | "updated" | "unchanged";
      slot: Slot;
      /** The version of the meal this entry stands for. */
      version: Normal;
      previousOccurredAt?: Date;
    }
  | { status: "skipped"; reason: MealSkipReason };

interface WriteOptions {
  now?: Date;
  origin?: RecordWriteOrigin;
  /**
   * What a failed write does. `answer`: every entry is `upsert_failed`, for a
   * caller whose client sends those again. `throw`: for one whose client takes
   * any answer as final and repeats only a failed request.
   */
  onFailure?: "answer" | "throw";
  /**
   * What belongs to the same moment as the meals, run in their transaction
   * with the results: a day total added up from them. If it fails, no meal is
   * stored, so the next send finds the same change to make.
   */
  alongside?: (
    tx: Prisma.TransactionClient,
    results: readonly MealWriteResult[],
  ) => Promise<void>;
}

/**
 * Write a batch of meals for one user and source. Answers one result per
 * entry, index-aligned. The stored meals are read, compared and written under
 * the account's write lock, so what another device sends meanwhile is either
 * compared with or waits. A meal whose content the database refuses is
 * `unwritable` by itself; any other failed write stores nothing of the batch.
 */
export async function writeMeals(
  db: Pick<PrismaClient, "$transaction">,
  userId: string,
  source: MealSource,
  entries: readonly MealWriteEntry[],
  {
    now = new Date(),
    origin = "sync",
    onFailure = "answer",
    alongside,
  }: WriteOptions = {},
): Promise<MealWriteResult[]> {
  const results: MealWriteResult[] = new Array(entries.length);
  const checked: CheckedEntry[] = [];
  entries.forEach((entry, index) => {
    const n = normaliseMeal(entry, now);
    if (n.ok) {
      const { externalId, replaces } = entry;
      checked.push({ index, externalId, value: n.value, replaces });
    } else results[index] = { status: "skipped", reason: n.reason };
  });
  if (checked.length === 0) return results;

  const settle = (written: readonly MealWriteResult[]) => {
    checked.forEach(({ index }, i) => {
      results[index] = written[i]!;
    });
  };
  try {
    await underMeasurementLock(db, userId, async (tx) => {
      const slots = await storedSlots(tx, userId, source, checked, origin);
      const verdicts = judge(slots, checked);
      await writeSlots(tx, userId, source, slots);
      settle(verdicts.map(answer));
      await alongside?.(tx, results);
    });
  } catch (err: unknown) {
    if (onFailure === "throw") throw err;
    console.error("[meals] batch write failed", describeError(err));
    settle(checked.map(() => ({ status: "skipped", reason: "upsert_failed" })));
  }
  return results;
}

/** The result of a verdict, once its row has its id. */
function answer(verdict: Verdict): MealWriteResult {
  if (verdict.status === "skipped") return verdict;
  const { slot, version, ...rest } = verdict;
  if (slot.refused.has(version)) {
    return { status: "skipped", reason: UNWRITABLE_REASON };
  }
  const id = slot.id!;
  return { ...rest, id, state: mealState(id, slot.value.nutrients) };
}

/** The stored meals the entries name; "deleted" where a purged one is held. */
async function storedSlots(
  tx: Prisma.TransactionClient,
  userId: string,
  source: MealSource,
  checked: readonly CheckedEntry[],
  origin: RecordWriteOrigin,
): Promise<Map<string, Slot | "deleted">> {
  const wanted = [...new Set(checked.map((c) => c.externalId))];
  const stored = await tx.mealEntry.findMany({
    where: { userId, source, externalId: { in: wanted } },
  });
  const slots = new Map<string, Slot | "deleted">();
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
      earlier: [],
      pending: null,
      refused: new Set(),
    });
  }

  // Read after the rows: a purge in between has moved the key by then.
  const fresh = wanted.filter((id) => !slots.has(id));
  const purged = await heldMealKeys(tx, userId, source, fresh);
  if (purged.size > 0 && !personDeletionHolds(origin)) {
    await tx.mealImportKey.deleteMany({
      where: { userId, source, externalId: { in: [...purged] } },
    });
  } else {
    for (const externalId of purged) slots.set(externalId, "deleted");
  }
  return slots;
}

/**
 * Decide each entry in request order, so an id sent twice in one batch reads
 * as an insert followed by an update, exactly as two batches would. Leaves in
 * `slots` what has to be written.
 */
function judge(
  slots: Map<string, Slot | "deleted">,
  checked: readonly CheckedEntry[],
): Verdict[] {
  return checked.map(({ externalId, value, replaces }) => {
    const slot = slots.get(externalId);
    if (!slot) {
      const added: Slot = {
        id: null,
        deleted: false,
        tombstone: null,
        revive: null,
        value,
        earlier: [],
        pending: "insert",
        refused: new Set(),
      };
      slots.set(externalId, added);
      return { status: "inserted", slot: added, version: value };
    }
    if (slot === "deleted" || slot.deleted) {
      return { status: "skipped", reason: "deleted" };
    }
    // A meal its source deleted holds nothing a part could take away.
    if (
      slot.tombstone === null &&
      wouldLoseNutrients(
        { id: slot.id, nutrients: slot.value.nutrients },
        { nutrients: value.nutrients, replaces },
      )
    ) {
      return { status: "skipped", reason: WOULD_LOSE_NUTRIENTS };
    }
    if (slot.tombstone === null && same(slot.value, value)) {
      return { status: "unchanged", slot, version: slot.value };
    }
    if (slot.tombstone) {
      slot.revive = slot.tombstone;
      slot.tombstone = null;
    }
    const previousOccurredAt = slot.value.occurredAt;
    slot.earlier.push(slot.value);
    slot.value = value;
    if (slot.pending === null) slot.pending = "update";
    return {
      status: "updated",
      slot,
      version: value,
      ...(slot.id !== null && { previousOccurredAt }),
    };
  });
}

type PendingSlot = readonly [externalId: string, slot: Slot];

/**
 * Write the new and the changed meals, together. One the database refuses
 * because of what it holds is left out (`refused`) and its neighbours land
 * (`refusedAmong`); of one sent twice in the batch the version before is then
 * written, as two batches would have left it. Any other failure (a timeout, a
 * deadlock, a lost connection) goes to the caller and undoes the batch: the
 * same meals may well be stored on the next try.
 */
async function writeSlots(
  tx: Prisma.TransactionClient,
  userId: string,
  source: MealSource,
  slots: ReadonlyMap<string, Slot | "deleted">,
): Promise<void> {
  let pending: PendingSlot[] = [...slots].filter(
    (entry): entry is [string, Slot] =>
      entry[1] !== "deleted" && entry[1].pending !== null,
  );
  while (pending.length > 0) {
    const refused = await refusedAmong(tx, pending, (some) =>
      writeTogether(tx, userId, source, some),
    );
    if (refused.length === 0) return;
    console.error("[meals] the database refused a meal's content", {
      refused: refused.length,
    });
    pending = refused.filter(([, slot]) => fallBack(slot));
  }
}

/** Put a refused meal back one version. True when that one is to be written. */
function fallBack(slot: Slot): boolean {
  slot.refused.add(slot.value);
  const previous = slot.earlier.pop();
  if (!previous) return false;
  slot.value = previous;
  // The first version of a meal that was there is the stored one.
  return slot.pending === "insert" || slot.earlier.length > 0;
}

/** Write these slots in one go; a new meal gets its id. */
async function writeTogether(
  tx: Prisma.TransactionClient,
  userId: string,
  source: MealSource,
  pending: readonly PendingSlot[],
): Promise<void> {
  const columns = ({ value }: Slot) => ({
    occurredAt: value.occurredAt,
    endedAt: value.endedAt,
    nameEncrypted: sealMealName(value.name),
    mealType: value.mealType,
    nutrients: value.nutrients,
    sourceApp: value.sourceApp,
  });
  const inserts = new Map<string, Slot>();
  for (const [externalId, slot] of pending) {
    if (slot.pending === "insert") {
      inserts.set(externalId, slot);
      continue;
    }
    await tx.mealEntry.update({
      // A meal the person deletes in between stays deleted: the revival
      // names the tombstone it lifts.
      where: {
        id: slot.id!,
        ...(slot.revive && { deletedAt: slot.revive }),
      },
      data: {
        ...(slot.revive && {
          deletedAt: null,
          sourceDeletedAt: null,
          deletedByPersonAt: null,
        }),
        ...columns(slot),
      },
    });
  }
  if (inserts.size === 0) return;
  const created = await tx.mealEntry.createManyAndReturn({
    data: [...inserts].map(([externalId, slot]) => ({
      userId,
      source,
      externalId,
      ...columns(slot),
    })),
    select: { id: true, externalId: true },
  });
  for (const row of created) inserts.get(row.externalId)!.id = row.id;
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
