/**
 * The takes that place a plan counted from the last dose, for
 * `scheduling/slot-dose.ts`: beside another plan at the same time of day they
 * tell on which days both have a slot.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import {
  slotDosesAt,
  type SlotDoseMedication,
} from "@/lib/medications/scheduling/slot-dose";
import type { SlotDose } from "@/lib/medications/slot-dose-text";

const isRolling = (plan: unknown) =>
  Boolean(
    (plan as { rollingIntervalDays?: number | null } | null)
      ?.rollingIntervalDays,
  );

/** Whether a plan counted from the last dose stands, or stood, beside another. */
function mixesRolling(medication: SlotDoseMedication): boolean {
  return [
    medication.schedules,
    ...(medication.scheduleRevisions ?? []).map((r) => r.payload),
  ].some(
    (plans) =>
      Array.isArray(plans) && plans.length > 1 && plans.some(isRolling),
  );
}

/** The medications with their takes where they matter; else no query. */
export async function withRollingTakes<M extends SlotDoseMedication>(
  client: Pick<PrismaClient, "medicationIntakeEvent">,
  userId: string,
  medications: readonly M[],
): Promise<M[]> {
  const ids = medications.filter(mixesRolling).map((m) => m.id);
  if (ids.length === 0) return [...medications];
  const rows = await client.medicationIntakeEvent.findMany({
    where: {
      userId,
      medicationId: { in: ids },
      deletedAt: null,
      skipped: false,
      takenAt: { not: null },
    },
    select: { medicationId: true, takenAt: true },
  });
  return medications.map((m) =>
    ids.includes(m.id)
      ? {
          ...m,
          rollingTakes: rows.flatMap((r) =>
            r.medicationId === m.id && r.takenAt ? [r.takenAt] : [],
          ),
        }
      : m,
  );
}

/**
 * The amount a reminder names: the one of the plan in force that owes the
 * slot, so a dose with a clock time of its own keeps the plan it came from.
 * Another plan with a slot there and another amount leaves both reminders
 * without one.
 */
export async function reminderSlotDose(
  client: Pick<PrismaClient, "medicationIntakeEvent">,
  medication: Omit<SlotDoseMedication, "scheduleRevisions"> & {
    user: { id: string };
  },
  timeZone: string,
  slot: { slotInstant: Date; scheduleId: string },
): Promise<SlotDose | null> {
  const [plans] = await withRollingTakes<SlotDoseMedication>(
    client,
    medication.user.id,
    [{ ...medication, scheduleRevisions: [] }],
  );
  return slotDosesAt(plans!, timeZone, [slot.slotInstant]).publish(
    slot.slotInstant,
    slot.scheduleId,
  );
}
