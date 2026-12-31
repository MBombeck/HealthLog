/**
 * The doses of `GET /api/medications/{id}/dose-history` that stand on no
 * ledger row and are open all the same. The ledger lists the dose of a plan
 * counted from the last one only once it is answered, and a day's window ends
 * before a dose somebody still owes. A form that reads only the rows files the
 * take of such a dose as an extra one, and the dose is asked for again.
 */
import type {
  DoseLedger,
  DoseLedgerMedication,
} from "@/lib/medications/dose-state/ledger";
import type { SlotBand } from "@/lib/medications/scheduling/attribution";
import type { DoseHistoryRow } from "@/lib/medications/scheduling/dose-history";

const SAME_SLOT_MS = 60_000;

const isSameSlot = (a: Date, b: Date) =>
  Math.abs(a.getTime() - b.getTime()) < SAME_SLOT_MS;

type Window = { from: Date; to: Date };

/** The open doses of the plans counted from the last dose, once each. */
function openRolling(
  ledger: DoseLedger,
  medication: DoseLedgerMedication,
): SlotBand[] {
  // The job records them itself.
  if (medication.autoMarkTaken) return [];
  const { stillOpenRollingBands: late, openRollingBands: open } = ledger;
  return [
    ...late,
    ...open.filter((band) => !late.some(({ at }) => isSameSlot(at, band.at))),
  ];
}

/**
 * The ledger's rows, beside another plan with the open dose of each plan
 * counted from the last one, as a dose on fixed days stands there. With one
 * plan the rows stay as they are.
 */
export function rowsWithOpenDoses(
  ledger: DoseLedger,
  medication: DoseLedgerMedication,
  { from, to }: Window,
): DoseHistoryRow[] {
  if (!ledger.rollingPlans) return ledger.rows;
  const open = openRolling(ledger, medication).filter(
    ({ at }) =>
      at >= from &&
      at <= to &&
      !ledger.rows.some((r) => r.kind === "slot" && isSameSlot(r.at, at)),
  );
  if (open.length === 0) return ledger.rows;
  return [
    ...ledger.rows,
    ...open.map((band) => ({
      kind: "slot" as const,
      at: band.at,
      timeOfDay: band.timeOfDay,
      status: "upcoming" as const,
      intake: null,
      band,
    })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
}
