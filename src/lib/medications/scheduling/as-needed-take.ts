/**
 * A dose taken when needed is always recorded, also a second one a minute after
 * the first: a rescue spray given twice was stored once. Only the very same
 * request (one key) counts once. A double tap is the button's to stop.
 */
import { prisma } from "@/lib/db";
import { holdsTake } from "@/lib/medications/scheduling/holds-take";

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
 */
export async function isAsNeededBeside(
  input: Medication & { slot: Date },
): Promise<boolean> {
  const { userId, medicationId, slot } = input;
  if (!(await isTakenAsNeeded(input))) return false;
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: { userId, medicationId, scheduledFor: slot, deletedAt: null },
  });
  return rows.some(holdsTake);
}
