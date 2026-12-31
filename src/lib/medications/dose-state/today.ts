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
import { OVERDUE_LOOKBACK_MS } from "@/lib/medications/scheduling/next-due";
import {
  DOSE_LEDGER_MEDICATION_INCLUDE,
  loadDoseLedgers,
  type DoseLedgerMedication,
} from "./ledger";
import {
  resolveLedgerSlot,
  type DoseTakenVia,
  type ResolvedDose,
} from "./resolve";
import { NOT_MERGED_AWAY } from "@/lib/medications/merge/not-merged";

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
}

/** The medications of `ids` with what their ledgers need. */
export function readLedgerMedications(
  userId: string,
  ids: readonly string[],
): Promise<TodayMedication[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return prisma.medication.findMany({
    where: { id: { in: [...new Set(ids)] }, userId, ...NOT_MERGED_AWAY },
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
}): Promise<RowDoses> {
  const out: RowDoses = { doses: new Map(), snoozedUntil: new Map() };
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
    for (const { id, scheduledFor } of ledger.intakes) {
      if (id && medication.snoozedUntil && held.has(scheduledFor.getTime())) {
        out.snoozedUntil.set(id, medication.snoozedUntil);
      }
    }
  }
  return out;
}
