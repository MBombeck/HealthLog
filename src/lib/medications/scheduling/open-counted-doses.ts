/** The open dose of each plan counted from its last one, read from the record. */
import { prisma } from "@/lib/db";
import {
  loadRollingAnchors,
  openDoseOfEachPlan,
} from "@/lib/medications/scheduling/rolling-anchor";
import { loadAttributeMedication } from "@/lib/medications/scheduling/slot-upsert";

/**
 * The open dose of every plan counted from its last one. Each plan that stood
 * beside another counts from its own takes, also once it is alone: read from
 * the last take of the medication, the noon dose was answered as taken by the
 * morning tablet of a plan removed since.
 */
export async function openCountedDosesOf(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  takenAt: Date;
}) {
  const { userId, medicationId, userTz } = input;
  const loaded = await loadAttributeMedication({
    userId,
    medicationId,
    userTz,
    client: prisma,
  });
  if (loaded?.medication.rollingPlans) return openRollingDosesOf(input);
  if (!loaded || loaded.medication.schedules.length !== 1) return [];
  const anchorOf = await loadRollingAnchors(prisma, {
    userId,
    userTz,
    medications: [loaded.medication],
    lastIntakeAt: () => loaded.lastIntakeAt,
  });
  return openDoseOfEachPlan(loaded.medication, userTz, () =>
    anchorOf(medicationId),
  );
}

/** The open doses of such plans, none for a medication with one plan. */
export async function openRollingDosesOf(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  takenAt: Date;
}) {
  const loaded = await loadAttributeMedication({
    ...input,
    client: prisma,
    until: input.takenAt,
    asOf: input.takenAt,
  });
  const plans = loaded?.medication.rollingPlans;
  if (!loaded || !plans) return [];
  return openDoseOfEachPlan(
    loaded.medication,
    input.userTz,
    (id) => plans.get(id)?.anchor ?? null,
  );
}
