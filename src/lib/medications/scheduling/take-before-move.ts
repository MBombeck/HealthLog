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
 * Far enough west the day comes twice: 08:00 taken in Auckland is ten in the
 * morning of the day before in Honolulu, and the 08:00 that follows 22 hours
 * later is the next tablet. More than half a day apart it is the same dose only
 * when the plan has none on the days beside it, as a weekly one.
 *
 * The zone a dose was planned in is not on its row. The audit trail names each
 * change with the zone before it (`writeUserTimezone`); without an entry
 * nothing is assumed, and the take is stored.
 */
import type { MedicationIntakeEvent } from "@/generated/prisma/client";
import { TIMEZONE_CHANGE_ACTION } from "@/lib/auth/timezone-change";
import { prisma } from "@/lib/db";
import {
  holdsAnswer,
  holdsTake,
} from "@/lib/medications/scheduling/holds-take";
import { resolveForcedSlotBandForWrite } from "@/lib/medications/scheduling/slot-upsert";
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
  /** A skipped dose answers as well: nobody is reminded of it. */
  orSkipped?: boolean;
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
      ...(input.orSkipped
        ? { OR: [{ takenAt: { not: null } }, { skipped: true }] }
        : { takenAt: { not: null } }),
      scheduledFor: {
        gte: from,
        lte: new Date(slot.getTime() + WIDEST_MOVE_MS),
      },
      ...(input.exceptId && { id: { not: input.exceptId } }),
    },
    orderBy: [{ takenAt: "asc" }, { id: "asc" }],
  });
  const holds = input.orSkipped ? holdsAnswer : holdsTake;
  const answer = rows.find((row) => {
    const { scheduledFor } = row;
    const takenAt = row.takenAt ?? row.createdAt;
    if (!holds(row) || +scheduledFor === +slot) return false;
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
  });
  if (!answer) return null;
  if (Math.abs(+slot - +answer.scheduledFor) <= 12 * HOUR_MS) return answer;
  const clock = wallClockInTz(slot, present);
  for (const day of [clock.day - 1, clock.day + 1]) {
    const beside = await resolveForcedSlotBandForWrite({
      userId,
      medicationId,
      userTz: present,
      slotInstant: zonedWallClockToUtc({ ...clock, day }, present),
    });
    if (beside) return null;
  }
  return answer;
}
