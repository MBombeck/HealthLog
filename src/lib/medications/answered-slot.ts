/**
 * The slot a take or skip answers, or answered until it was undone, for what
 * is told to other devices: the push of a recorded dose and the lock screen.
 *
 * The phone withdraws the reminder of the slot a push names. The stored time
 * of the row is no answer: a weekly dose taken at 07:30 for 09:00 is stored
 * at 07:30, so the 09:00 reminder rang on, and an additional take beside an
 * open dose must leave that dose's reminder alone. The dose ledger says which
 * slot it is, the same one the list and the card read; null is none.
 *
 * A slot that ledger still holds open is never named as answered. A second
 * take on the day of the last one can put a plan counted from it on the same
 * next date again: whatever dose it was meant for, that date is still due.
 */
import { prisma } from "@/lib/db";
import {
  DOSE_LEDGER_MEDICATION_INCLUDE,
  loadDoseLedger,
  type DoseLedger,
  type DoseLedgerMedication,
  type WindowIntake,
} from "@/lib/medications/dose-state/ledger";
import { nearestAnchorBand } from "@/lib/medications/scheduling/dose-history";
import { resolveUserTimezone } from "@/lib/tz/resolver";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The dose as it was recorded, whatever became of the row since. */
export type AnsweredDose = Pick<
  WindowIntake,
  "id" | "medicationId" | "scheduledFor" | "takenAt" | "skipped"
> &
  Partial<Pick<WindowIntake, "attributionSource">> & {
    /** The row that holds the dose now, after a correction moved it. */
    movedTo?: string;
  };

const sameInstant = (a: Date) => (b: { at: Date }) =>
  a.getTime() === b.at.getTime();

/** Whether nobody answered the slot by now: the list still asks for it. */
async function isSlotOpen(
  window: Parameters<typeof loadDoseLedger>[0],
  slot: Date,
): Promise<boolean> {
  const { openRollingBands, stillOpenRollingBands, rows } =
    await loadDoseLedger(window);
  return (
    [...openRollingBands, ...stillOpenRollingBands].some(sameInstant(slot)) ||
    rows.some(
      (row) =>
        row.kind === "slot" &&
        sameInstant(slot)(row) &&
        !row.intake?.takenAt &&
        !row.intake?.skipped,
    )
  );
}

/** The slot of a dose on a plan counted from the last one. */
function rollingSlotOf(
  medication: DoseLedgerMedication,
  dose: AnsweredDose,
  without: DoseLedger,
  scheduleId: string,
): Date | null {
  const open = without.openRollingBands.find(
    (band) => band.scheduleId === scheduleId,
  );
  // A dose of the plan was taken since: this one no longer places it.
  const anchor =
    without.rollingPlans?.get(scheduleId)?.anchor ?? without.lastIntakeAt;
  const at = dose.takenAt ?? dose.scheduledFor;
  return open && !(anchor && anchor > at) ? open.at : null;
}

/**
 * The slot an undone dose stood on, where another take reads as its answer: a
 * skip beside a time from another app's list. The phone was told of the skip,
 * and heard nothing of the dose that was due again.
 */
function namedSlotOf(
  { scheduledFor, takenAt }: AnsweredDose,
  attributionSource: string,
  { rows }: DoseLedger,
): Date | null {
  const isExtra =
    attributionSource === "USER_PIN" && +scheduledFor === +(takenAt ?? NaN);
  return !isExtra &&
    rows.some((row) => row.kind === "slot" && sameInstant(scheduledFor)(row))
    ? scheduledFor
    : null;
}

export async function answeredSlotOf(
  userId: string,
  dose: AnsweredDose,
  /** The dose was undone: only a slot that is open again. */
  { reopened = false }: { reopened?: boolean } = {},
): Promise<Date | null> {
  const medication = await prisma.medication.findFirst({
    where: { id: dose.medicationId, userId },
    include: DOSE_LEDGER_MEDICATION_INCLUDE,
  });
  if (!medication) return null;
  const attributionSource =
    dose.attributionSource ??
    (
      await prisma.medicationIntakeEvent.findFirst({
        where: { id: dose.id, userId },
        select: { attributionSource: true },
      })
    )?.attributionSource ??
    "AUTO";
  const at = dose.takenAt ?? dose.scheduledFor;
  const interval = Math.max(
    0,
    ...medication.schedules.map((s) => s.rollingIntervalDays ?? 0),
  );
  const window = {
    medication,
    userId,
    userTz: await resolveUserTimezone(userId),
    from: new Date(Math.min(+at, +dose.scheduledFor) - (interval + 6) * DAY_MS),
    // A dose of a rolling plan may be taken well before it is due.
    to: new Date(Math.max(+at, +dose.scheduledFor) + (interval + 2) * DAY_MS),
    now: new Date(),
  };
  // The corrected row is the same dose: left in, it would answer the slot
  // itself, and the plan would name the one after it.
  const { movedTo, ...stored } = dose;
  const ids = movedTo ? [dose.id, movedTo] : [dose.id];
  const [without, recorded] = await Promise.all([
    loadDoseLedger({ ...window, instead: { ids, row: null } }),
    loadDoseLedger({
      ...window,
      instead: {
        ids,
        row: {
          autoMissed: false,
          doseTaken: null,
          source: "WEB",
          autoRecorded: false,
          ...stored,
          attributionSource,
        },
      },
    }),
  ]);
  const band = recorded.rows.find(
    (row) => row.kind === "slot" && row.intake?.id === dose.id,
  )?.band;
  const rolling = medication.schedules.some(
    (s) => s.id === band?.scheduleId && s.rollingIntervalDays !== null,
  );
  const slot =
    // Once taken, a plan counted from the last dose has its slot at the take;
    // the phone knows the dose by the slot that was due.
    band && rolling
      ? rollingSlotOf(medication, dose, without, band.scheduleId!)
      : (band?.at ??
        (reopened ? namedSlotOf(dose, attributionSource, without) : null) ??
        nearestAnchorBand(dose.scheduledFor, without.openRollingBands)?.at ??
        null);
  return slot && (await isSlotOpen(window, slot)) === reopened ? slot : null;
}
