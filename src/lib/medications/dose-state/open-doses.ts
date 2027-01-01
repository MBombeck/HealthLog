/**
 * The doses of `GET /api/medications/{id}/dose-history` that stand on no
 * ledger row and are open all the same. The ledger lists the dose of a plan
 * counted from the last one only once it is answered, and a day's window ends
 * before a dose somebody still owes. A form that reads only the rows files the
 * take of such a dose as an extra one, and the dose is asked for again.
 */
import { doseInstantsOfBand } from "@/lib/medications/dose-state/resolve";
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

/**
 * The row as its state is read: the dose of a plan counted from the last one
 * counts as missed once its window is over, and a take still answers it. It is
 * overdue until then, as on the list, the card and in Today; the row's own
 * `status` and with it the adherence rate stay.
 */
export function stillOpenRow(
  row: DoseHistoryRow,
  ledger: Pick<DoseLedger, "stillOpenRollingBands">,
): DoseHistoryRow {
  if (row.kind !== "slot" || row.status !== "missed") return row;
  const band = ledger.stillOpenRollingBands.find(({ at }) =>
    isSameSlot(at, row.at),
  );
  return band ? { ...row, band, intake: null } : row;
}

/**
 * The doses a take in the window can still answer, from whatever day: a fixed
 * one whose time has come and whose own window reaches into this one, and the
 * open dose of each plan counted from the last one. `ledger` has to reach back
 * further than the window by the widest late tail.
 */
export function openDosesFor(
  ledger: DoseLedger,
  medication: DoseLedgerMedication,
  { from, to }: Window,
  now: Date,
): SlotBand[] {
  const rolling = openRolling(ledger, medication).filter(({ at }) => at <= to);
  const fixed = ledger.rows.flatMap(({ band, status }) => {
    if (!band || band.at > to || band.at > now) return [];
    if (doseInstantsOfBand(band).missedAfter < from) return [];
    const plan = medication.schedules.find((s) => s.id === band.scheduleId);
    const isOpen =
      status === "upcoming" ||
      // Missed by now; a take from before that still answers it. The slots of
      // a plan counted from the last dose are its takes and end with the next.
      (status === "missed" && plan?.rollingIntervalDays === null);
    return isOpen && !rolling.some((b) => isSameSlot(b.at, band.at))
      ? [band]
      : [];
  });
  return [...rolling, ...fixed].sort((a, b) => +a.at - +b.at);
}
