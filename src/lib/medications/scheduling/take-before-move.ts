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
 * After a flight west the clock shows the same time again hours later, and by
 * then the next dose can be due: 08:00 taken in Auckland is ten in the morning
 * of the day before in Honolulu, and the 08:00 of the date comes 22 hours after
 * it. So the take is that dose only while every other time of the plan lies
 * further from it (`standsForAnother`).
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
import { occurrencesBetween } from "@/lib/medications/scheduling/recurrence";
import { loadAttributeMedication } from "@/lib/medications/scheduling/slot-upsert";
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
} from "@/lib/medications/scheduling/worker-helpers";
import { isValidTimezone } from "@/lib/tz/format";
import { wallClockInTz, zonedWallClockToUtc } from "@/lib/tz/wall-clock";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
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
  return (await standsForAnother(input, answer.scheduledFor, present))
    ? null
    : answer;
}

/**
 * Whether a dose taken at `taken` stands, on the clock of the present zone,
 * as near to another time of the plan as to the later `slot`. Halfway between
 * two the dose is open: 08:00 and 20:00, taken at 08:00 in Berlin, is two in
 * the morning in New York.
 */
async function standsForAnother(
  input: { userId: string; medicationId: string; slot: Date },
  taken: Date,
  timeZone: string,
): Promise<boolean> {
  const { slot } = input;
  const ahead = +slot - +taken;
  // A flight east: the slot was over before the dose was taken.
  if (ahead <= 0) return false;
  const loaded = await loadAttributeMedication({
    ...input,
    userTz: timeZone,
    client: prisma,
  });
  if (!loaded) return false;
  const ctx = buildRecurrenceContext({
    medication: loaded.medication,
    userTz: timeZone,
    lastIntakeAt: loaded.lastIntakeAt,
  });
  const { hour, minute } = wallClockInTz(slot, timeZone);
  const clock = [hour, minute].map((n) => String(n).padStart(2, "0")).join(":");
  const isNearer = (at: number) => Math.abs(at - +taken) < ahead + MINUTE_MS;
  return loaded.medication.schedules
    .map(buildCanonicalSchedule)
    .some((plan) => {
      // Counted from the last dose, its times are an interval apart.
      if (plan.rollingIntervalDays) {
        return (
          plan.timesOfDay.includes(clock) &&
          isNearer(+slot - plan.rollingIntervalDays * DAY_MS)
        );
      }
      const times = occurrencesBetween(
        plan,
        new Date(+slot - 2 * DAY_MS),
        new Date(+slot + 2 * DAY_MS),
        ctx,
      ).map(({ at }) => +at);
      const isSlot = (at: number) => Math.abs(at - +slot) < MINUTE_MS;
      if (!times.some(isSlot)) return false;
      // On its first day a plan has no day before: the day after stands in.
      return times
        .flatMap((at) => (at > +slot ? [at, at - 2 * DAY_MS] : [at]))
        .some((at) => !isSlot(at) && isNearer(at));
    });
}
