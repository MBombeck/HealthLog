/**
 * Which slots a medication-level snooze holds.
 *
 * `snoozedUntil` lives on the medication row, but a snooze answers ONE dose:
 * the slot whose dose window was open when it was set, or, set while none
 * was open, the next slot. The reminder worker has always scoped it
 * that way; the today list did not, and showed every open slot of the
 * medication as snoozed, so after a morning "skip" in Telegram the evening dose
 * read as snoozed on the phone while the worker reminded it. Both now read the
 * rule from here.
 *
 * `snoozedAt` is the instant the snooze was set, kept in its own row
 * (`MedicationSnooze`) that every snooze write stamps with `snoozedUntil`
 * ({@link snoozeData}). It used to be the medication row's @updatedAt, which
 * every later write to the row moved: a low-stock notice in the afternoon
 * carried a morning snooze over to the afternoon dose. A snooze without a
 * row (one restored from a backup, or running when the row was introduced)
 * reads @updatedAt as before ({@link snoozeAnchor}).
 *
 * The windows are the dose's own (`dose-state/resolve.ts`), read from the
 * whole ledger: whoever asks about one slot alone cannot tell which dose was
 * open.
 */
import { prisma } from "@/lib/db";
import { doseInstantsOfBand } from "@/lib/medications/dose-state/resolve";
import type { DoseHistoryRow } from "@/lib/medications/scheduling/dose-history";

/** The instants of a dose the snooze rule reads. */
export interface SnoozableDose {
  slotInstant: Date;
  dueAt: Date;
  missedAfter: Date;
}

/**
 * The dose a snooze answers: of the doses open when it was set (due or
 * overdue), the latest whose time had come, else the first ahead; with none
 * open, the next one. `open` says which of the two it was. Null when no dose
 * was open and none follows.
 *
 * One dose, so a snooze on the 08:00 tablet leaves the 09:00 one reminded
 * although its window is open too, and a morning snooze that runs to the end
 * of the day does not silence the evening dose.
 */
export function doseAnsweredBySnooze(
  doses: readonly SnoozableDose[],
  snoozedAt: Date,
): { slotInstant: Date; open: boolean } | null {
  const at = snoozedAt.getTime();
  const byTime = [...doses].sort(
    (a, b) => a.slotInstant.getTime() - b.slotInstant.getTime(),
  );
  const open = byTime.filter(
    (d) => d.dueAt.getTime() <= at && at <= d.missedAfter.getTime(),
  );
  const answered =
    open.findLast((d) => d.slotInstant.getTime() <= at) ?? open[0];
  if (answered) return { slotInstant: answered.slotInstant, open: true };
  const next = byTime.find((d) => d.slotInstant.getTime() > at);
  return next ? { slotInstant: next.slotInstant, open: false } : null;
}

/**
 * The slot instants a running snooze holds: the dose it answers, and doses
 * before it, whose reminders would otherwise come back while the person has
 * asked for quiet. Empty when no snooze runs.
 */
export function slotsHeldBySnooze(input: {
  snoozedUntil: Date | null;
  snoozedAt: Date;
  doses: readonly SnoozableDose[];
  now: Date;
}): Set<number> {
  const { snoozedUntil, snoozedAt, doses, now } = input;
  if (!snoozedUntil || now.getTime() >= snoozedUntil.getTime()) {
    return new Set();
  }
  const answered = doseAnsweredBySnooze(doses, snoozedAt);
  const last = answered?.slotInstant.getTime() ?? Infinity;
  return new Set(
    doses
      .filter(
        (d) =>
          d.slotInstant.getTime() === last ||
          (d.dueAt.getTime() <= snoozedAt.getTime() &&
            d.slotInstant.getTime() < last),
      )
      .map((d) => d.slotInstant.getTime()),
  );
}

/**
 * The doses of a ledger a snooze can answer: the ones nothing is recorded on.
 * A morning dose already taken stays inside its window for hours, and "remind
 * me later" near noon means the next one.
 */
export function snoozableDoses(
  rows: readonly DoseHistoryRow[],
): SnoozableDose[] {
  return rows.flatMap((row) =>
    row.kind === "slot" &&
    row.band &&
    !row.intake?.takenAt &&
    !row.intake?.skipped
      ? [{ slotInstant: row.band.at, ...doseInstantsOfBand(row.band) }]
      : [],
  );
}

/**
 * The medication `data` of a snooze write: `snoozedUntil`, and the instant
 * the snooze was set in its own row, which no other write to the medication
 * moves.
 */
export function snoozeData(until: Date, now: Date = new Date()) {
  return {
    snoozedUntil: until,
    snooze: {
      upsert: { create: { snoozedAt: now }, update: { snoozedAt: now } },
    },
  };
}

/** What a medication read includes for {@link snoozeAnchor}. */
export const SNOOZE_ANCHOR_INCLUDE = {
  snooze: { select: { snoozedAt: true } },
} as const;

/**
 * When the medication's snooze was set. A snooze with no recorded instant
 * reads the medication's `updatedAt`, the reading from before the instant was
 * kept.
 */
export function snoozeAnchor(medication: {
  updatedAt: Date;
  snooze?: { snoozedAt: Date } | null;
}): Date {
  return medication.snooze?.snoozedAt ?? medication.updatedAt;
}

/**
 * `medications` with the snooze record {@link snoozeAnchor} reads, for a
 * read that does not include it: one statement, and none while no snooze
 * runs (the navigation count, read on every page).
 */
export async function withSnoozeRecords<
  T extends { id: string; snoozedUntil: Date | null },
>(
  medications: readonly T[],
  now: Date,
): Promise<Array<T & { snooze: { snoozedAt: Date } | null }>> {
  const running = medications
    .filter((m) => m.snoozedUntil !== null && now < m.snoozedUntil)
    .map((m) => m.id);
  const rows =
    running.length === 0
      ? []
      : await prisma.medicationSnooze.findMany({
          where: { medicationId: { in: running } },
          select: { medicationId: true, snoozedAt: true },
        });
  const byId = new Map(rows.map((r) => [r.medicationId, r]));
  return medications.map((m) => ({ ...m, snooze: byId.get(m.id) ?? null }));
}
