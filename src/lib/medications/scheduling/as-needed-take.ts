/**
 * A dose taken when needed is recorded beside a planned dose that holds a take
 * already. Two taps without a key within a minute are one dose, as everywhere.
 */
import { prisma } from "@/lib/db";
import { holdsTake } from "@/lib/medications/scheduling/holds-take";

/**
 * A second dose less than this after a recorded one is the same tap. From a
 * full minute on it is its own: the form enters whole minutes, and 14:00 and
 * 14:01 typed by hand are two.
 */
export const REPEAT_TAP_MS = 60_000;

interface Medication {
  userId: string;
  medicationId: string;
}

/** Whether the medication, or one plan of it, is taken when needed. */
export async function isTakenAsNeeded({
  userId,
  medicationId,
}: Medication): Promise<boolean> {
  const medication = await prisma.medication.findFirst({
    where: {
      id: medicationId,
      userId,
      OR: [
        { asNeeded: true },
        { schedules: { some: { scheduleType: "PRN" } } },
      ],
    },
    select: { id: true },
  });
  return medication !== null;
}

/**
 * Whether a take that names no dose is one taken when needed: the clock puts it
 * on a dose that holds a take already, and a plan for as needed explains it.
 * `tapAt` is the time of a tap without a key, which may repeat that take.
 */
export async function isAsNeededBeside(
  input: Medication & { slot: Date; tapAt?: Date },
): Promise<boolean> {
  const { userId, medicationId, slot, tapAt } = input;
  if (!(await isTakenAsNeeded(input))) return false;
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: { userId, medicationId, scheduledFor: slot, deletedAt: null },
  });
  const taken = rows.filter(holdsTake);
  const isSameTap = taken.some(
    (row) =>
      tapAt !== undefined &&
      Math.abs(row.takenAt!.getTime() - tapAt.getTime()) < REPEAT_TAP_MS,
  );
  return taken.length > 0 && !isSameTap;
}
