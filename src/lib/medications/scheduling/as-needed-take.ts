/**
 * When a second dose is the same tap as the one before. Doses taken when needed
 * have no slot that could tell, and two of them close together are common: only
 * within a minute is one the same again, whatever key it carries.
 */
import type { MedicationIntakeEvent } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { holdsTake } from "@/lib/medications/scheduling/holds-take";
import { isTakenAsNeeded } from "@/lib/medications/scheduling/take-among-plans";

/**
 * A second dose less than this after a recorded one is the same tap. From a
 * full minute on it is its own: the form enters whole minutes, and 14:00 and
 * 14:01 typed by hand are two.
 */
export const REPEAT_TAP_MS = 60_000;

/** The instants less than {@link REPEAT_TAP_MS} from `at`, as a query. */
export const sameTapAs = (at: Date) => ({
  gt: new Date(at.getTime() - REPEAT_TAP_MS),
  lt: new Date(at.getTime() + REPEAT_TAP_MS),
});

/**
 * The planned dose a tap that names none repeats, beside a plan for as needed.
 * The first tap went to the 08:00 dose and the second, two seconds later, was a
 * dose taken when needed. One on no slot is found by `findReplayedIntake`.
 */
export async function plannedDoseOfSameTap(
  tap: { userId: string; medicationId: string; takenAt: Date },
  client: Pick<typeof prisma, "medicationIntakeEvent"> = prisma,
): Promise<MedicationIntakeEvent | null> {
  const { userId, medicationId, takenAt } = tap;
  const rows = await client.medicationIntakeEvent.findMany({
    where: {
      userId,
      medicationId,
      deletedAt: null,
      takenAt: sameTapAs(takenAt),
    },
    orderBy: [{ takenAt: "desc" }, { id: "desc" }],
  });
  const row = rows.find(
    (r) => holdsTake(r) && r.scheduledFor.getTime() !== r.takenAt!.getTime(),
  );
  return row && (await isTakenAsNeeded(userId, medicationId)) ? row : null;
}
