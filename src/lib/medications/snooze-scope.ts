/**
 * Which slots a medication-level snooze holds.
 *
 * `snoozedUntil` lives on the medication row, but a snooze answers ONE dose:
 * the one that was due or overdue when it was set, or, set while none was,
 * the next one. The reminder worker, the today list, the navigation count,
 * the asks and the Live Activity all read the rule from here.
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
import type { DoseLedger } from "@/lib/medications/dose-state/ledger";
import { doseInstantsOfBand } from "@/lib/medications/dose-state/resolve";

/** The instants of a dose the snooze rule reads. */
export interface SnoozableDose {
  slotInstant: Date;
  dueAt: Date;
  missedAfter: Date;
}

/** The doses due or overdue at `at`. */
function openAt(doses: readonly SnoozableDose[], at: Date): SnoozableDose[] {
  const t = at.getTime();
  return doses.filter(
    (d) => d.dueAt.getTime() <= t && t <= d.missedAfter.getTime(),
  );
}

/**
 * The slot a snooze answers: of the doses open when it was set (due or
 * overdue), the latest whose time had come, else the first ahead; with none
 * open, the next one. Null when no dose was open and none follows.
 *
 * One dose, so a snooze on the 08:00 tablet leaves the 09:00 one reminded
 * although its window is open too, and a morning snooze that runs to the end
 * of the day does not silence the evening dose.
 */
export function slotAnsweredBySnooze(
  doses: readonly SnoozableDose[],
  snoozedAt: Date,
): Date | null {
  const at = snoozedAt.getTime();
  const byTime = [...doses].sort(
    (a, b) => a.slotInstant.getTime() - b.slotInstant.getTime(),
  );
  const open = openAt(byTime, snoozedAt);
  const answered =
    open.findLast((d) => d.slotInstant.getTime() <= at) ??
    open[0] ??
    byTime.find((d) => d.slotInstant.getTime() > at);
  return answered?.slotInstant ?? null;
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
  const last = slotAnsweredBySnooze(doses, snoozedAt)?.getTime() ?? Infinity;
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
 * The slot instants to remind again once the snooze has run out: every dose
 * it held that was open when it was set. With two windows open at once the
 * snooze silenced both, so both come back.
 */
export function slotsPutOffBySnooze(
  doses: readonly SnoozableDose[],
  snoozedAt: Date,
): Set<number> {
  const last = slotAnsweredBySnooze(doses, snoozedAt)?.getTime() ?? -Infinity;
  return new Set(
    openAt(doses, snoozedAt)
      .map((d) => d.slotInstant.getTime())
      .filter((slot) => slot <= last),
  );
}

/**
 * The doses of a ledger a snooze can answer: the ones nothing is recorded on,
 * the open dose of a rolling cadence included. A morning dose already taken
 * stays inside its window for hours, and "remind me later" near noon means
 * the next one.
 */
export function snoozableDoses(
  ledger: Pick<DoseLedger, "rows" | "openRollingBands"> | undefined,
): SnoozableDose[] {
  if (!ledger) return [];
  const bands = ledger.rows.flatMap((row) =>
    row.kind === "slot" &&
    row.band &&
    !row.intake?.takenAt &&
    !row.intake?.skipped
      ? [row.band]
      : [],
  );
  return [...bands, ...ledger.openRollingBands].map((band) => ({
    slotInstant: band.at,
    ...doseInstantsOfBand(band),
  }));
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
