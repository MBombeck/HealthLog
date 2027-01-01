/**
 * The insert of a take no slot answers, and whether it is the tap before once
 * more. Within a minute of each other two such takes are one dose, whatever
 * keys they carry: an app gives each tap a key of its own. From a full minute
 * on they are two (`as-needed-take.ts`).
 *
 * Asked and stored under one lock, or two taps sent at once found nothing and
 * both were stored. An external dose event has its own identity and does not
 * come here.
 */
import type { MedicationIntakeEvent, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  createAdHocIntake,
  type AdHocIntakeData,
} from "@/lib/medications/ad-hoc-intake";
import {
  plannedDoseOfSameTap,
  sameTapAs,
} from "@/lib/medications/scheduling/as-needed-take";
import { withSlotLock } from "@/lib/medications/scheduling/slot-lock";

type Client = Prisma.TransactionClient | typeof prisma;

export interface Tap {
  userId: string;
  medicationId: string;
  takenAt: Date;
  /**
   * The person said whether it is an extra dose: beside a planned dose an extra
   * one repeats only an extra one, a plain one only a plain one. Absent, or a
   * medication with no planned dose at all: either.
   */
  isExtra?: boolean;
}

/** Whether any plan of the medication has a dose with a time of its own. */
const hasPlannedDoses = async (
  client: Client,
  userId: string,
  medicationId: string,
): Promise<boolean> =>
  (await client.medicationSchedule.count({
    where: {
      medicationId,
      medication: { userId, asNeeded: false },
      scheduleType: { not: "PRN" },
    },
  })) > 0;

/** The take on no slot that `tap` is once more. */
export async function takeOfSameTap(
  client: Client,
  { userId, medicationId, takenAt, isExtra }: Tap,
): Promise<MedicationIntakeEvent | null> {
  const rows = await client.medicationIntakeEvent.findMany({
    where: {
      userId,
      medicationId,
      deletedAt: null,
      skipped: false,
      takenAt: sameTapAs(takenAt),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const onNoSlot = rows.filter(
    (row) => row.takenAt?.getTime() === row.scheduledFor.getTime(),
  );
  const same = onNoSlot.find(
    (row) =>
      isExtra === undefined ||
      (row.attributionSource === "USER_PIN") === isExtra,
  );
  if (same || !onNoSlot[0]) return same ?? null;
  const isPlanned = await hasPlannedDoses(client, userId, medicationId);
  return isPlanned ? null : onNoSlot[0];
}

export async function createAdHocTake(
  client: Client,
  data: AdHocIntakeData & { takenAt: Date },
  tap: Pick<Tap, "isExtra"> & {
    /** It names a dose, too far ahead to count for it: never a neighbour's. */
    namesDose?: boolean;
  } = {},
): Promise<{ row: MedicationIntakeEvent; isRepeat: boolean }> {
  const { userId, medicationId, takenAt } = data;
  const key = `intake-tap|${userId}|${medicationId}`;
  return withSlotLock<
    Client,
    { row: MedicationIntakeEvent; isRepeat: boolean }
  >(client, key, async (tx) => {
    const same = tap.namesDose
      ? null
      : ((await takeOfSameTap(tx, { ...data, isExtra: tap.isExtra })) ??
        (tap.isExtra
          ? null
          : await plannedDoseOfSameTap({ userId, medicationId, takenAt }, tx)));
    return same
      ? { row: same, isRepeat: true }
      : { row: await createAdHocIntake(tx, data), isRepeat: false };
  });
}

/** Whether a write names a dose, and not merely the time it was taken at. */
export const namesDose = (
  scheduledFor: Date | undefined,
  takenAt: Date,
): boolean =>
  scheduledFor !== undefined && scheduledFor.getTime() !== takenAt.getTime();
