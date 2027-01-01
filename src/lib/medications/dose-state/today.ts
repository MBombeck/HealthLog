/**
 * The resolved state of each intake row of a window, by row id, read from
 * every affected medication's dose ledger. A row the ledger does not place on
 * a slot (an ad-hoc take, a placeholder outside every band) gets no entry.
 */
import {
  SNOOZE_ANCHOR_INCLUDE,
  slotsHeldBySnooze,
  snoozableDoses,
  snoozeAnchor,
} from "@/lib/medications/snooze-scope";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { nearestAnchorBand } from "@/lib/medications/scheduling/dose-history";
import { OVERDUE_LOOKBACK_MS } from "@/lib/medications/scheduling/next-due";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import {
  DOSE_LEDGER_MEDICATION_INCLUDE,
  isLeftoverPlaceholder,
  loadDoseLedgers,
  type DoseLedgerMedication,
} from "./ledger";
import {
  resolveDoseState,
  resolveLedgerSlot,
  type DoseTakenVia,
  type ResolvedDose,
} from "./resolve";

/** A medication with its ledger relations and its snooze's own instant. */
type TodayMedication = DoseLedgerMedication & {
  snooze: { snoozedAt: Date } | null;
};

export interface RowDoses {
  /** The resolved dose of each row the ledger places on a slot. */
  doses: Map<string, ResolvedDose>;
  /**
   * Until when a running snooze holds a row's dose. Also for a row the
   * ledger does not place, the open dose of a rolling cadence.
   */
  snoozedUntil: Map<string, Date>;
  /** Open rows whose dose was answered elsewhere (`isLeftoverPlaceholder`). */
  leftover: Set<string>;
}

/** The medications of `ids` with what their ledgers need. */
export function readLedgerMedications(
  userId: string,
  ids: readonly string[],
): Promise<TodayMedication[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return prisma.medication.findMany({
    where: { id: { in: [...new Set(ids)] }, userId },
    // The snooze's own instant, for the today list's snooze scope.
    include: { ...DOSE_LEDGER_MEDICATION_INCLUDE, ...SNOOZE_ANCHOR_INCLUDE },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

export async function resolveDosesByRow(input: {
  userId: string;
  userTz: string;
  /** The medications, or their ids to read them by. */
  medications: readonly string[] | readonly TodayMedication[];
  /** The rows' takes, for `takenVia` on the resolved state. */
  takenViaByRow: ReadonlyMap<string, DoseTakenVia | null>;
  from: Date;
  to: Date;
  now: Date;
  /**
   * Nothing comes after the open dose of a plan counted from the last one
   * until it is taken: once its window is over it stays overdue, as on the
   * list, the card and in the history. The lock screen lets it go.
   */
  keepsOpenDoses?: boolean;
}): Promise<RowDoses> {
  const out: RowDoses = {
    doses: new Map(),
    snoozedUntil: new Map(),
    leftover: new Set(),
  };
  if (input.medications.length === 0) return out;
  const medications =
    typeof input.medications[0] === "string"
      ? await readLedgerMedications(
          input.userId,
          input.medications as readonly string[],
        )
      : (input.medications as readonly TodayMedication[]);
  // Every medication's ledger from one batched read: the query count does
  // not grow with the number of medications.
  const ledgers = await loadDoseLedgers({
    userId: input.userId,
    userTz: input.userTz,
    now: input.now,
    ledgers: medications.map((medication) => ({
      medication,
      from: new Date(input.from.getTime() - OVERDUE_LOOKBACK_MS),
      to: input.to,
    })),
  });
  for (const medication of medications) {
    const ledger = ledgers.get(medication.id);
    if (!ledger) continue;
    const held = slotsHeldBySnooze({
      snoozedUntil: medication.snoozedUntil,
      snoozedAt: snoozeAnchor(medication),
      doses: snoozableDoses(ledger),
      now: input.now,
    });
    for (const row of ledger.rows) {
      const id = row.intake?.id;
      const resolved = resolveLedgerSlot(
        row,
        input.now,
        id ? (input.takenViaByRow.get(id) ?? null) : null,
      );
      if (id && resolved) out.doses.set(id, resolved);
    }
    for (const intake of ledger.intakes) {
      const { id, scheduledFor } = intake;
      if (!id) continue;
      if (isLeftoverPlaceholder(medication, ledger, { ...intake, id })) {
        out.leftover.add(id);
      } else if (!intake.takenAt && !intake.skipped && !intake.autoMissed) {
        // The open dose of a rolling cadence is on no row of the ledger.
        const band = nearestAnchorBand(scheduledFor, [
          ...(input.keepsOpenDoses ? ledger.stillOpenRollingBands : []),
          ...ledger.openRollingBands,
        ]);
        if (band) out.doses.set(id, resolveDoseState(band, null, input.now));
      }
      if (medication.snoozedUntil && held.has(scheduledFor.getTime())) {
        out.snoozedUntil.set(id, medication.snoozedUntil);
      }
    }
  }
  return out;
}

/**
 * Whether the open row at `slot` stands for a dose that was answered on another
 * row, for a reader that holds a slot
 * and not a day: the lock screen kept a dose taken before its planned minute.
 */
export async function openRowIsLeftover(input: {
  userId: string;
  medicationId: string;
  slot: Prisma.DateTimeFilter | Date;
  now: Date;
}): Promise<boolean> {
  const { userId, medicationId, slot, now } = input;
  const row = await prisma.medicationIntakeEvent.findFirst({
    where: {
      userId,
      medicationId,
      scheduledFor: slot,
      deletedAt: null,
      takenAt: null,
      skipped: false,
      autoMissed: false,
    },
    select: { id: true, scheduledFor: true },
  });
  if (!row) return false;
  const { leftover } = await resolveDosesByRow({
    userId,
    userTz: await resolveUserTimezone(userId),
    medications: [medicationId],
    takenViaByRow: new Map(),
    from: row.scheduledFor < now ? row.scheduledFor : now,
    to: row.scheduledFor > now ? row.scheduledFor : now,
    now,
  });
  return leftover.has(row.id);
}
