/**
 * Whether a take that band attribution puts on an already-taken slot is
 * another dose or the same one recorded again. Split out of
 * `slot-upsert.ts`; the bulk route reads it for external dose records.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultPrisma } from "@/lib/db";
import { userDayKey } from "@/lib/tz/format";
import { holdsTake } from "./holds-take";

/**
 * How far apart two different external dose records may sit and still be one
 * dose entered twice rather than two doses.
 */
export const DOUBLE_ENTRY_TOLERANCE_MS = 60_000;

/**
 * How far an unscheduled external record may sit from a take recorded in
 * HealthLog and still be that dose. Short on purpose: a dose swallowed here is
 * worse than one shown twice.
 */
export const UNSCHEDULED_SAME_DOSE_MS = 5 * 60_000;

/**
 * Is `held` (the take a slot already carries) a different dose from the
 * incoming external dose record, both attributed to the same slot by band?
 *
 * Band attribution maps a take to the slot whose band contains it, and a
 * weekly schedule's band reaches a day either side of the slot. Without this
 * check an extra dose logged the day after a Tuesday dose landed on the
 * Tuesday slot and overwrote it last-write-wins: the Tuesday time was
 * replaced and the extra dose existed nowhere (#1221). The rule:
 *
 *   - Nothing taken on the slot yet (pending, skipped): not another dose, the
 *     incoming take is the slot's dose.
 *   - The same external record: the same dose.
 *   - A take the person recorded in HealthLog, not yet joined by an external
 *     record. A record that names this slot as its scheduled time is this
 *     slot's dose, however late. One without a scheduled time of its own is
 *     another dose, unless it sits within {@link UNSCHEDULED_SAME_DOSE_MS} of
 *     the take. One the server recorded on its own is replaced by either.
 *   - A take on a different local calendar day (the user's zone): another
 *     dose. A slot is one dose a day; the band only reaches across midnight
 *     so a late take still counts for its slot.
 *   - The same local day, two different external records: the record says
 *     which it is. One that names this slot as its scheduled time is the
 *     slot's dose, recorded again: editing a dose in Health replaces it with
 *     a new record (a new UUID, possibly a new time), and that must move the
 *     slot's dose, not add a second one. One without a scheduled time of its
 *     own (Health logs an extra dose as unscheduled, and the phone then sends
 *     its own time) is another dose, unless it sits within
 *     {@link DOUBLE_ENTRY_TOLERANCE_MS} of the held one, which is one dose
 *     entered twice.
 */
export function isAnotherDose(
  held: Parameters<typeof holdsTake>[0] & { externalId: string | null },
  incoming: {
    takenAt: Date;
    externalId: string | null;
    /** The record's scheduled time is the slot itself. */
    namesSlot: boolean;
  },
  userTz: string,
): boolean {
  if (held.takenAt === null) return false;
  if (held.externalId !== null && held.externalId === incoming.externalId) {
    return false;
  }
  const gap = Math.abs(held.takenAt.getTime() - incoming.takenAt.getTime());
  if (held.externalId === null && holdsTake(held)) {
    return !incoming.namesSlot && gap > UNSCHEDULED_SAME_DOSE_MS;
  }
  if (
    userDayKey(held.takenAt, userTz) !== userDayKey(incoming.takenAt, userTz)
  ) {
    return true;
  }
  if (held.externalId === null || incoming.externalId === null) return false;
  if (incoming.namesSlot) return false;
  return gap > DOUBLE_ENTRY_TOLERANCE_MS;
}

/** The external dose record a slot is asked about. */
export interface ExternalDose {
  canonicalSlot: Date;
  takenAt: Date;
  externalId: string;
  /** The scheduled time the incoming record carries, if any. */
  scheduledFor: Date | null;
  userTz: string;
}

/**
 * {@link isAnotherDose} for one external record and its slot.
 *
 * For an unscheduled dose the phone sends the time it was taken as its
 * scheduled time. Within a minute of the slot that only looks like the slot's
 * name: a dose at 08:01 replaced the one taken at 07:52 on an 08:00 plan. So a
 * time that is merely the dose's own names the slot only if it is the slot.
 */
export function anotherDoseThan(dose: ExternalDose) {
  const named = dose.scheduledFor?.getTime();
  const slot = dose.canonicalSlot.getTime();
  const namesSlot =
    named !== undefined &&
    Math.abs(named - slot) <= DOUBLE_ENTRY_TOLERANCE_MS &&
    (named === slot || named !== dose.takenAt.getTime());
  return (held: Parameters<typeof isAnotherDose>[0]) =>
    isAnotherDose(held, { ...dose, namesSlot }, dose.userTz);
}

/**
 * Does the slot at `canonicalSlot` already carry a recorded take that is a
 * different dose from the incoming one (see {@link isAnotherDose})? The
 * caller records the incoming take as its own unscheduled dose instead of
 * converging onto the slot.
 */
export async function slotHeldByAnotherDose(
  input: ExternalDose & {
    userId: string;
    medicationId: string;
    client?: Pick<PrismaClient, "medicationIntakeEvent">;
  },
): Promise<boolean> {
  const client = input.client ?? defaultPrisma;
  const rows = await client.medicationIntakeEvent.findMany({
    where: {
      userId: input.userId,
      medicationId: input.medicationId,
      scheduledFor: input.canonicalSlot,
      deletedAt: null,
      takenAt: { not: null },
    },
    select: {
      takenAt: true,
      externalId: true,
      skipped: true,
      autoMissed: true,
      autoRecorded: true,
    },
  });
  return rows.some(anotherDoseThan(input));
}

/**
 * The take recorded in HealthLog that an unscheduled external record repeats:
 * the nearest within {@link UNSCHEDULED_SAME_DOSE_MS}, on whatever slot. The
 * band asks only the slot the record falls in, so a tablet of 08:00 taken at
 * 09:12 came back from Apple Health as the injection due at 09:00, and nobody
 * was asked for that one any more.
 *
 * `joined` when each such take has a record of its own already: then this is
 * another dose, and still not surely the open one. Null for a record that names
 * its scheduled time and when no take is near.
 */
export async function takeRepeatedBy(
  dose: Omit<ExternalDose, "canonicalSlot" | "userTz"> & {
    userId: string;
    medicationId: string;
  },
): Promise<{ slot: Date; joined: boolean } | null> {
  const taken = dose.takenAt.getTime();
  if (dose.scheduledFor && dose.scheduledFor.getTime() !== taken) return null;
  const rows = await defaultPrisma.medicationIntakeEvent.findMany({
    where: {
      userId: dose.userId,
      medicationId: dose.medicationId,
      deletedAt: null,
      takenAt: {
        gte: new Date(taken - UNSCHEDULED_SAME_DOSE_MS),
        lte: new Date(taken + UNSCHEDULED_SAME_DOSE_MS),
      },
    },
  });
  const gap = (row: (typeof rows)[number]) =>
    Math.abs((row.takenAt as Date).getTime() - taken);
  const takes = rows
    .filter((row) => holdsTake(row) && row.takenVia !== "APPLE_HEALTH")
    .sort((a, b) => gap(a) - gap(b));
  const free = takes.find(
    (row) => row.externalId === null || row.externalId === dose.externalId,
  );
  const repeated = free ?? takes[0];
  return repeated
    ? { slot: repeated.scheduledFor, joined: free === undefined }
    : null;
}
