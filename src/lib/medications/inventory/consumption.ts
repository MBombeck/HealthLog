/**
 * v1.16.10 — per-intake inventory consumption + restore.
 *
 * The single write path between intake events and inventory items.
 * Every seam that flips an intake event to TAKEN calls
 * `consumeForIntake`; every seam that takes a row OUT of taken
 * (skip toggle, edit, delete, bulk delete)
 * calls `restoreForIntake`. No other module may write
 * `medicationInventoryItem` rows outside the inventory CRUD routes —
 * a convention test pins that.
 *
 * Exactly-once semantics hang off the consumption STAMP — the
 * `MedicationIntakeEvent.inventoryConsumption` Json column holding
 * `[{itemId, units}]`:
 *
 *   - `consumeForIntake` is a no-op on a stamped row, so idempotent
 *     replays (iOS sync, Telegram redelivery, double taps) can call it
 *     freely and the stock only ever moves once per taken event.
 *   - `restoreForIntake` refunds exactly what the stamp recorded and
 *     clears it, so a later re-take consumes afresh. The stamp freezes
 *     history: editing `Medication.unitsPerDose` after the fact never
 *     changes what an already-taken dose consumed or refunds.
 *
 * Consumption is in UNITS (`Medication.unitsPerDose` per dose), pulled
 * from the open container first, then FEFO over unopened stock with
 * auto-open, spilling across containers, flooring at zero when the
 * tracked stock runs out (partial stamp — never negative, never an
 * error).
 *
 * Both run in the transaction that writes the dose, and a failure ends that
 * transaction: swallowed, it left a dose without its stock, or stock given
 * back for a dose that stayed, and nothing ever corrected the count. A
 * deadlock is tried once more by the writer (`slot-lock.ts`); anything else
 * fails the request, which the client sends again.
 */

import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { toJson } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import { isUnmeasuredDose } from "@/lib/medications/dose-units";
import {
  slotDosesAt,
  SLOT_DOSE_MEDICATION_SELECT,
} from "@/lib/medications/scheduling/slot-dose";
import { withRollingTakes } from "@/lib/medications/rolling-takes";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import {
  drawDose,
  packCountsForDose,
  type InventoryConsumptionEntry,
  type StockItem,
} from "./draw";
import { computeExpiresAt, computeInventoryState } from "./state-machine";

/** The Prisma surface the consumption hook needs. A bare transaction
 *  client satisfies it; the base client additionally carries
 *  `$transaction`, which the hook uses to keep the item updates and
 *  the stamp write atomic. */
type ConsumptionClient = Pick<
  PrismaClient,
  "medication" | "medicationIntakeEvent" | "medicationInventoryItem"
> &
  Partial<Pick<PrismaClient, "$transaction">>;

type TxClient = Pick<
  PrismaClient,
  "medication" | "medicationIntakeEvent" | "medicationInventoryItem"
> &
  Partial<Pick<PrismaClient, "$queryRaw">>;

/** First expiry first over unopened packs. */
const UNOPENED_ORDER = [
  { printedExpiry: { sort: "asc", nulls: "last" } },
  { purchasedAt: { sort: "asc", nulls: "last" } },
  { createdAt: "asc" },
  { id: "asc" },
] satisfies Prisma.MedicationInventoryItemOrderByWithRelationInput[];

/**
 * Run `fn` atomically. When the caller hands us the base client we
 * open an interactive transaction; when it hands us a transaction
 * client (no `$transaction` on it) the caller's transaction already
 * provides the atomicity and we run inline.
 */
async function runAtomically<T>(
  client: ConsumptionClient,
  fn: (tx: TxClient) => Promise<T>,
): Promise<T> {
  if (typeof client.$transaction === "function") {
    return client.$transaction((tx) => fn(tx as TxClient));
  }
  return fn(client);
}

/**
 * Serialize every write against one medication's inventory on a
 * transaction-scoped Postgres advisory lock. Intake consumption already
 * takes it; the stock-correction PATCH / DELETE route it through the SAME
 * key so an absolute stock write can no longer race a
 * concurrent dose decrement and clobber it. Exported because the key must
 * be shared verbatim — a re-derived hash elsewhere would be a different
 * lock, i.e. no lock at all.
 */
export async function lockMedicationInventory(
  tx: TxClient,
  medicationId: string,
): Promise<void> {
  if (typeof tx.$queryRaw !== "function") return;
  await tx.$queryRaw(
    Prisma.sql`SELECT 1 AS "locked" FROM (SELECT pg_advisory_xact_lock(hashtextextended(${medicationId}, 0))) AS lock`,
  );
}

/**
 * The packs a dose may draw from, in consumption order:
 *   1. the open container — IN_USE with `unitsRemaining > 0`, earliest
 *      `expiresAt` first (createdAt tiebreak);
 *   2. then FEFO over unopened ACTIVE stock — `printedExpiry` asc with
 *      nulls last, then `purchasedAt` asc (nulls last), then
 *      `createdAt` asc.
 * Which of them count for a dose of a given day is `drawDose`'s to say.
 */
export async function loadOpenStock(
  client: Pick<PrismaClient, "medicationInventoryItem">,
  userId: string,
  medicationId: string,
): Promise<StockItem[]> {
  const inUse = await client.medicationInventoryItem.findMany({
    where: {
      userId,
      medicationId,
      state: "IN_USE",
      unitsRemaining: { gt: 0 },
    },
    orderBy: [
      { expiresAt: { sort: "asc", nulls: "last" } },
      { createdAt: "asc" },
      { id: "asc" },
    ],
  });
  const active = await client.medicationInventoryItem.findMany({
    where: {
      userId,
      medicationId,
      state: "ACTIVE",
      unitsRemaining: { gt: 0 },
    },
    orderBy: UNOPENED_ORDER,
  });
  return [...inUse, ...active].map((item) => ({
    ...item,
    unitsTotal: Number(item.unitsTotal),
    unitsRemaining: Number(item.unitsRemaining),
  }));
}

/** Write the packs the stamps name, each once, as `drawDose` left them. */
async function writeDrawnPacks(
  tx: TxClient,
  items: readonly StockItem[],
  stamps: readonly InventoryConsumptionEntry[][],
): Promise<string[]> {
  const drawn = new Set(stamps.flat().map((entry) => entry.itemId));
  for (const item of items) {
    if (!drawn.has(item.id)) continue;
    await tx.medicationInventoryItem.update({
      where: { id: item.id },
      data: {
        state: item.state,
        unitsRemaining: item.unitsRemaining,
        firstUseAt: item.firstUseAt,
        expiresAt: item.expiresAt,
      },
    });
  }
  return [...drawn];
}

const unitsOf = (stamp: readonly InventoryConsumptionEntry[]) =>
  stamp.reduce((sum, entry) => sum + entry.units, 0);

/**
 * Mark the next pack as open when none is, for a dose that takes no known
 * amount. The count stays; the pack is used up when the person says so.
 */
async function openNextPack(
  tx: TxClient,
  input: {
    userId: string;
    medicationId: string;
    intakeAt: Date;
    timeZone: string;
  },
): Promise<void> {
  const { userId, medicationId, intakeAt, timeZone } = input;
  const packs = await tx.medicationInventoryItem.findMany({
    where: {
      userId,
      medicationId,
      state: { in: ["ACTIVE", "IN_USE"] },
    },
    orderBy: UNOPENED_ORDER,
  });
  // A dose of a day before the pack was there opens nothing (`draw.ts`).
  const usable = packs.filter((pack) =>
    packCountsForDose(pack, intakeAt, timeZone),
  );
  const next = usable[0];
  if (!next || packs.some((item) => item.state === "IN_USE")) return;
  await tx.medicationInventoryItem.update({
    where: { id: next.id },
    data: {
      firstUseAt: intakeAt,
      expiresAt: computeExpiresAt(
        intakeAt,
        next.printedExpiry,
        next.containerType,
      ),
      state: computeInventoryState(
        {
          state: next.state,
          containerType: next.containerType,
          unitsTotal: Number(next.unitsTotal),
          unitsRemaining: Number(next.unitsRemaining),
          firstUseAt: intakeAt,
          printedExpiry: next.printedExpiry,
        },
        Date.now(),
      ),
    },
  });
}

/** Parse a stamp column value defensively — a malformed stamp refunds
 *  nothing rather than throwing. */
function parseStamp(
  value: Prisma.JsonValue | null,
): InventoryConsumptionEntry[] | null {
  if (value === null || !Array.isArray(value)) return null;
  const entries: InventoryConsumptionEntry[] = [];
  for (const raw of value) {
    if (
      typeof raw === "object" &&
      raw !== null &&
      !Array.isArray(raw) &&
      typeof (raw as { itemId?: unknown }).itemId === "string" &&
      typeof (raw as { units?: unknown }).units === "number" &&
      Number.isFinite((raw as { units: number }).units) &&
      (raw as { units: number }).units > 0
    ) {
      entries.push({
        itemId: (raw as { itemId: string }).itemId,
        // v1.16.12 — the stamp carries FRACTIONAL units (½ tablet per
        // dose), so it is no longer floored: refunding a split-pill dose
        // must return the exact 0.5 it consumed.
        units: (raw as { units: number }).units,
      });
    }
  }
  return entries;
}

/**
 * Consume the medication's `unitsPerDose` units for one taken intake
 * event and stamp the event with what was consumed.
 *
 * No-op unless the event row is live (`deletedAt: null`), taken
 * (`takenAt` set), non-skipped, and UNSTAMPED — the stamp is the
 * exactly-once gate, so replays and re-posts never double-decrement.
 *
 * Containers come in the order of `loadOpenStock` and count for doses of the
 * day they were registered and later (`draw.ts`): a dose of an earlier day,
 * read from a history after the fact, takes nothing and opens nothing, and its
 * empty stamp gives nothing back when it is deleted. Pulling from an ACTIVE
 * container auto-opens it (`firstUseAt = intakeAt`, state via the state
 * machine — a backdated intake can land it straight in EXPIRED when the 30-day
 * window has already lapsed; that is correct).
 *
 * Consumption spills: when the current container holds fewer units
 * than still owed, it drains to zero and the next container covers the
 * rest. When the tracked stock runs out the consumption floors at
 * zero overall — the stamp records the partial amount, no error, no
 * negative counts.
 */
export async function consumeForIntake(input: {
  client: ConsumptionClient;
  userId: string;
  medicationId: string;
  eventId: string;
  intakeAt: Date;
}): Promise<void> {
  const { client, userId, medicationId, eventId, intakeAt } = input;
  await runAtomically(client, async (tx) => {
    await lockMedicationInventory(tx, medicationId);
    // Atomic claim — gate check and stamp reservation in ONE
    // conditional UPDATE. A plain read-then-write gate is not safe
    // under READ COMMITTED: two concurrent consume calls for the same
    // event (a double tap racing an iOS sync replay) both read the
    // NULL stamp and both decrement. The claim takes the event's row
    // lock and re-evaluates the predicate after a blocking peer
    // commits, so exactly one caller wins; the loser sees count 0 and
    // returns. The placeholder `[]` is overwritten with the real
    // stamp below inside the same transaction — and rolls back with
    // it if the consumption fails, so a failed consume never leaves a
    // row stamped.
    const claimed = await tx.medicationIntakeEvent.updateMany({
      where: {
        id: eventId,
        userId,
        medicationId,
        deletedAt: null,
        takenAt: { not: null },
        skipped: false,
        inventoryConsumption: { equals: Prisma.AnyNull },
      },
      data: { inventoryConsumption: [] },
    });
    if (claimed.count === 0) return;

    await consumeClaimedEvents(tx, {
      userId,
      medicationId,
      events: [{ eventId, intakeAt }],
      strict: false,
    });
  });
}

/**
 * Take the units of the claimed events from stock and stamp each event with
 * what it took: the one implementation behind a single dose and an import
 * chunk. The containers are read once, in consumption order (see
 * {@link consumeForIntake}), and each one touched is written once.
 *
 * State derives at the WALL clock, not the intake instant: a backdated take
 * that opens a container starts its in-use window at the past `intakeAt`, so
 * the container can land straight in EXPIRED when that window has lapsed.
 *
 * An event is stamped even when nothing, or only part, could be taken: the
 * stamp is the exactly-once gate, and a dose taken without tracked stock must
 * not draw on containers registered later.
 */
async function consumeClaimedEvents(
  tx: ConsumptionClient,
  input: {
    userId: string;
    medicationId: string;
    events: readonly ImportedIntakeConsumption[];
    /** An import refuses a medication whose dose size is not above zero. */
    strict: boolean;
  },
): Promise<void> {
  const { userId, medicationId, events, strict } = input;
  const medication = await tx.medication.findFirst({
    where: { id: medicationId, userId },
    select: {
      ...SLOT_DOSE_MEDICATION_SELECT,
      user: { select: { timezone: true } },
    },
  });
  if (!medication) {
    throw new Error("The medication of a recorded dose no longer exists");
  }
  // An application weighs what it weighs: the pack is open from here on, and
  // the empty stamp of the claim records that nothing was taken from it. An
  // imported history opens no pack.
  if (isUnmeasuredDose(medication.dose)) {
    if (strict) return;
    for (const { intakeAt } of events) {
      await openNextPack(tx, {
        userId,
        medicationId,
        intakeAt,
        timeZone: medication.user.timezone || DEFAULT_TIMEZONE,
      });
    }
    return;
  }
  if (strict && !(Number(medication.unitsPerDose) > 0)) {
    throw new Error("Imported intake medication has an invalid dose size");
  }
  // Each dose binds to its slot by `scheduledFor`, and the plan that has that
  // slot says how many units it takes (`slot-dose.ts`). Load the anchors once.
  const rowById = new Map(
    (
      await tx.medicationIntakeEvent.findMany({
        where: { id: { in: events.map(({ eventId }) => eventId) }, userId },
        select: { id: true, scheduledFor: true, attributionSource: true },
      })
    ).map((row) => [row.id, row]),
  );

  const userTz = medication.user.timezone || DEFAULT_TIMEZONE;
  const slots = [...rowById.values()].map((row) => row.scheduledFor);
  const [withTakes] = await withRollingTakes(tx, userId, [medication], {
    since: slots.reduce((a, b) => (a < b ? a : b), new Date()),
    userTz,
  });
  const doses = slotDosesAt(withTakes ?? medication, userTz, slots);
  let ambiguous = 0;

  const items = await loadOpenStock(tx, userId, medicationId);
  const stamps = new Map<string, InventoryConsumptionEntry[]>();
  const nowMs = Date.now();
  let autoOpened = 0;
  for (const event of events) {
    const row = rowById.get(event.eventId);
    // Two plans that disagree about one instant take the medication's own
    // units: neither their sum nor a pick between them.
    const amount = row
      ? doses.units(row.scheduledFor, {
          takenAt: event.intakeAt,
          attributionSource: row.attributionSource,
        })
      : null;
    if (amount?.ambiguous) ambiguous += 1;
    const { stamp, opened } = drawDose(items, {
      takenAt: event.intakeAt,
      units: amount?.units ?? Number(medication.unitsPerDose),
      timeZone: medication.user.timezone,
      nowMs,
    });
    stamps.set(event.eventId, stamp);
    autoOpened += opened;
  }

  const itemIds = await writeDrawnPacks(tx, items, [...stamps.values()]);
  for (const [eventId, stamp] of stamps) {
    await tx.medicationIntakeEvent.update({
      where: { id: eventId },
      data: { inventoryConsumption: toJson(stamp) },
    });
  }

  annotate({
    action: { name: "medication.inventory.consumed" },
    meta: {
      medication_id: medicationId,
      units: unitsOf([...stamps.values()].flat()),
      item_ids: itemIds,
      auto_opened: autoOpened,
      event_count: events.length,
      ...(ambiguous > 0 && { ambiguous_doses: ambiguous }),
    },
  });
}

export interface ImportedIntakeConsumption {
  eventId: string;
  intakeAt: Date;
}

/**
 * Consume inventory for one bounded import chunk.
 *
 * The caller passes only takes it wrote in its own transaction and that carry
 * no stamp yet (`answerHeldSlots`), so every event is unclaimed. One medication
 * advisory lock serializes chunks for the same medication, one inventory read
 * feeds the entire chunk, and each touched item is written once. Event stamps
 * keep a retry observable exactly once.
 *
 * It throws like the single hook, so the import worker's transaction rolls the
 * event inserts back when the stock cannot be settled.
 */
export async function consumeImportedIntakesBatch(input: {
  client: ConsumptionClient;
  userId: string;
  medicationId: string;
  events: readonly ImportedIntakeConsumption[];
}): Promise<void> {
  const { client, userId, medicationId, events } = input;
  if (events.length === 0) return;

  await runAtomically(client, async (tx) => {
    await lockMedicationInventory(tx, medicationId);

    const claimed = await tx.medicationIntakeEvent.updateMany({
      where: {
        id: { in: events.map(({ eventId }) => eventId) },
        userId,
        medicationId,
        deletedAt: null,
        takenAt: { not: null },
        skipped: false,
        inventoryConsumption: { equals: Prisma.AnyNull },
      },
      data: { inventoryConsumption: [] },
    });
    if (claimed.count !== events.length) {
      throw new Error("Imported intake inventory claim was not exclusive");
    }

    await consumeClaimedEvents(tx, {
      userId,
      medicationId,
      events,
      strict: true,
    });
  });
}

/**
 * Refund the consumption a stamped intake event recorded and clear
 * the stamp.
 *
 * No stamp = no-op (the row never consumed, or was already restored).
 * Each refund is clamped to the item's `unitsTotal` so a stock
 * correction in between can never overfill a container; the state
 * re-derives through the state machine, so a USED_UP container whose
 * units come back flips to IN_USE (or EXPIRED when its clock has
 * lapsed meanwhile). A stamped item that was deleted since is skipped.
 */
export async function restoreForIntake(input: {
  client: ConsumptionClient;
  userId: string;
  eventId: string;
}): Promise<void> {
  const { client, userId, eventId } = input;
  await runAtomically(client, async (tx) => {
    const event = await tx.medicationIntakeEvent.findFirst({
      where: { id: eventId, userId },
      select: {
        id: true,
        medicationId: true,
        inventoryConsumption: true,
      },
    });
    if (!event || event.inventoryConsumption === null) return;
    await lockMedicationInventory(tx, event.medicationId);
    const stampValue = event.inventoryConsumption;

    // Atomic claim — clear the stamp ONLY while it still holds the
    // exact value just read (jsonb structural equality). The claim
    // takes the event's row lock, so two concurrent restores cannot
    // both refund: the loser blocks, re-evaluates against the
    // now-NULL stamp, sees count 0 and returns. The refund below then
    // applies the captured stamp inside the same transaction; a
    // mid-refund failure rolls the clear back with it.
    const claimed = await tx.medicationIntakeEvent.updateMany({
      where: {
        id: eventId,
        userId,
        inventoryConsumption: {
          equals: stampValue as Prisma.InputJsonValue,
        },
      },
      data: { inventoryConsumption: Prisma.DbNull },
    });
    if (claimed.count === 0) return;

    const stamp = parseStamp(stampValue);
    if (stamp === null || stamp.length === 0) {
      // Empty / malformed stamp — the claim already cleared it so a
      // later re-take can consume afresh; nothing to refund.
      return;
    }

    const nowMs = Date.now();
    let refunded = 0;
    const itemIds: string[] = [];
    for (const entry of stamp) {
      const item = await tx.medicationInventoryItem.findFirst({
        where: { id: entry.itemId, userId },
      });
      if (!item) continue; // container deleted since — nothing to refund.

      const nextUnitsRemaining = Math.min(
        Number(item.unitsTotal),
        Number(item.unitsRemaining) + entry.units,
      );
      const refundedHere = nextUnitsRemaining - Number(item.unitsRemaining);
      const nextState = computeInventoryState(
        {
          state: item.state,
          containerType: item.containerType,
          unitsTotal: Number(item.unitsTotal),
          unitsRemaining: nextUnitsRemaining,
          firstUseAt: item.firstUseAt,
          printedExpiry: item.printedExpiry,
        },
        nowMs,
      );
      await tx.medicationInventoryItem.update({
        where: { id: item.id },
        data: {
          state: nextState,
          unitsRemaining: nextUnitsRemaining,
        },
      });
      refunded += refundedHere;
      itemIds.push(item.id);
    }

    annotate({
      action: { name: "medication.inventory.restored" },
      meta: {
        medication_id: event.medicationId,
        units: refunded,
        item_ids: itemIds,
      },
    });
  });
}
