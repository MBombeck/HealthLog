/**
 * The pin-conflict probe of the USER_PIN write paths (the bulk route, the
 * per-medication route, the event edit), with the wire form its refusals
 * answer: the slot and the take that holds it.
 */
import { prisma as defaultPrisma } from "@/lib/db";
import { plansDueAt } from "@/lib/medications/ad-hoc-intake";
import { holdsTake } from "./holds-take";
import { takeBeforeMove } from "./take-before-move";
import { findSlotRows, type SlotIntakeRow } from "./slot-upsert";

type PrismaLike = Parameters<typeof findSlotRows>[0];

interface PinConflictInput {
  userId: string;
  medicationId: string;
  /** The validated canonical slot anchor the pin targets. */
  canonicalSlot: Date;
  /** The incoming row's takenAt (null for a skip-shaped edit). */
  incomingTakenAt: Date | null;
  /** The event being edited (PUT path) — never conflicts with itself. */
  excludeEventId?: string;
  client?: PrismaLike;
}

/** What an occupied pin answers with: the slot and the take that holds it. */
interface PinConflict {
  slotInstant: Date;
  takenAt: Date;
  takenVia: SlotIntakeRow["takenVia"];
}

/**
 * {@link findPinConflictRow} for a new take. Two plans due at one minute are
 * one dose: pinned to the second plan's, the take is that dose again, answered
 * `alreadyTaken` by the slot write. Nobody could act on a refusal there.
 */
export async function findPinConflictOfNewTake(
  input: Omit<PinConflictInput, "excludeEventId" | "client">,
): Promise<PinConflict | null> {
  const held = await findPinConflictRow(input);
  if (!held) return null;
  const { due } = await plansDueAt(
    defaultPrisma,
    input.medicationId,
    input.canonicalSlot,
  );
  return due.length > 1 ? null : held;
}

/**
 * The pin-conflict probe of the USER_PIN write paths. Only a take the person
 * recorded holds a slot against a pin (`holdsTake`): two takes on one slot
 * would lose one of them, so the route refuses the pin with 422
 * `medications.intake.force_slot.occupied`.
 *
 * Not a conflict:
 *   - an open slot, a missed dose, a skip (the person's or an automatic one)
 *     and an automatically recorded take: the slot write replaces them;
 *   - the row being edited itself (`excludeEventId` on the PUT path);
 *   - a take whose `takenAt` equals the incoming instant: that is an
 *     idempotent re-post of the same pinned dose.
 *
 * Returns the take that holds the slot, so the refusal can say when and how
 * it was recorded, the way an `alreadyTaken` does; null when the pin is free.
 */
export async function findPinConflictRow(
  input: PinConflictInput,
): Promise<PinConflict | null> {
  const client = input.client ?? defaultPrisma;
  const rows = await findSlotRows(
    client,
    input.userId,
    input.medicationId,
    input.canonicalSlot,
  );
  const onSlot = rows.find((row) => {
    if (input.excludeEventId && row.id === input.excludeEventId) return false;
    if (!holdsTake(row)) return false;
    return row.takenAt?.getTime() !== input.incomingTakenAt?.getTime();
  });
  // Taken before a move to another time zone, it stands beside its slot.
  const held =
    onSlot ??
    (await takeBeforeMove({
      userId: input.userId,
      medicationId: input.medicationId,
      slot: input.canonicalSlot,
      exceptId: input.excludeEventId,
    }));
  if (!held?.takenAt) return null;
  return {
    slotInstant: input.canonicalSlot,
    takenAt: held.takenAt,
    takenVia: held.takenVia ?? null,
  };
}

/**
 * How a take pinned onto `slot` is bound. `USER_PIN` on a row stored on its
 * own instant is the mark of a dose let go of its slot, so a take at the very
 * minute of the slot is stored as an ordinary dose of it (`AUTO`, which the
 * clock binds there anyway). Marked as a pin it read as an extra dose, and the
 * slot as missed.
 */
export function pinSource(slot: Date, takenAt: Date | null) {
  return slot.getTime() === takenAt?.getTime() ? "AUTO" : "USER_PIN";
}

/** The wire form of an occupied pin, for a 422 `meta` or a bulk entry. */
export function pinConflictWire(conflict: PinConflict) {
  return {
    slotInstant: conflict.slotInstant.toISOString(),
    takenAt: conflict.takenAt.toISOString(),
    takenVia: conflict.takenVia,
  };
}
