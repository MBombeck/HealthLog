/**
 * The take of a dose that was recorded before the person moved to another
 * time zone.
 *
 * A dose is stored on the instant it was planned for, and the plan's slots are
 * read on the clock of the present zone: 08:00 taken in Berlin stands at 09:00
 * in Athens, and the 08:00 of that day can be asked for again. The two are one
 * dose, the same time of the same day, so a tap on it answers "already taken"
 * instead of storing a second one.
 *
 * The zone a dose was planned in is not on its row. The audit trail names each
 * change with the zone before it (`writeUserTimezone`); without an entry
 * nothing is assumed, and the take is stored.
 */
import type { MedicationIntakeEvent } from "@/generated/prisma/client";
import { TIMEZONE_CHANGE_ACTION } from "@/lib/auth/timezone-change";
import { prisma } from "@/lib/db";
import { holdsTake } from "@/lib/medications/scheduling/holds-take";
import { isValidTimezone } from "@/lib/tz/format";
import { wallClockInTz, zonedWallClockToUtc } from "@/lib/tz/wall-clock";

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
/** No two zones are further apart. */
const WIDEST_MOVE_MS = 26 * HOUR_MS;

interface Move {
  at: Date;
  previous: string;
  next: string;
}

function moveOf(row: { createdAt: Date; details: string | null }): Move[] {
  try {
    const { previous, next } = JSON.parse(row.details ?? "{}") as Partial<Move>;
    return previous &&
      next &&
      previous !== next &&
      isValidTimezone(previous) &&
      isValidTimezone(next)
      ? [{ at: row.createdAt, previous, next }]
      : [];
  } catch {
    return [];
  }
}

export async function takeBeforeMove(input: {
  userId: string;
  medicationId: string;
  /** The dose somebody records now, on the present clock. */
  slot: Date;
  /** A row that never answers for itself: the one being edited. */
  exceptId?: string;
}): Promise<MedicationIntakeEvent | null> {
  const { userId, medicationId, slot } = input;
  const from = new Date(slot.getTime() - WIDEST_MOVE_MS);
  const moves = (
    await prisma.auditLog.findMany({
      where: {
        userId,
        action: TIMEZONE_CHANGE_ACTION,
        createdAt: { gte: from },
      },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true, details: true },
    })
  ).flatMap(moveOf);
  const present = moves.at(-1)?.next;
  if (!present) return null;
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: {
      userId,
      medicationId,
      deletedAt: null,
      takenAt: { not: null },
      scheduledFor: {
        gte: from,
        lte: new Date(slot.getTime() + WIDEST_MOVE_MS),
      },
      ...(input.exceptId && { id: { not: input.exceptId } }),
    },
    orderBy: [{ takenAt: "asc" }, { id: "asc" }],
  });
  return (
    rows.find((row) => {
      const { takenAt, scheduledFor } = row;
      if (!holdsTake(row) || !takenAt || +scheduledFor === +slot) return false;
      // An extra dose is no planned one.
      if (row.attributionSource === "USER_PIN" && +takenAt === +scheduledFor) {
        return false;
      }
      const zone = moves.find(({ at }) => at >= takenAt)?.previous;
      if (!zone) return false;
      const planned = zonedWallClockToUtc(
        wallClockInTz(scheduledFor, zone),
        present,
      );
      return Math.abs(+planned - +slot) < MINUTE_MS;
    }) ?? null
  );
}
