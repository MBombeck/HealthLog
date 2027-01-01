/**
 * Whether the slot the clock finds for a take is that of a dose skipped hours
 * before. The window of a weekly dose is days long, and a plan counted from the
 * last dose goes on from a skip: the tablet of two days later was filed on it,
 * and its own day stood open. Within six hours the take is the dose skipped,
 * taken after all.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { RESOLVE_RADIUS_MS } from "@/lib/medications/scheduling/slot-resolution";

/** More than six hours before the take. */
export const isLongAgo = (slot: Date, takenAt: Date): boolean =>
  +takenAt - +slot > RESOLVE_RADIUS_MS;

export async function isSkippedLongAgo(
  client: Pick<PrismaClient, "medicationIntakeEvent">,
  take: { userId: string; medicationId: string; takenAt: Date; skip?: boolean },
  slot: Date | null,
): Promise<boolean> {
  const { userId, medicationId, takenAt, skip } = take;
  if (skip || !slot || !isLongAgo(slot, takenAt)) return false;
  const row = await client.medicationIntakeEvent.findFirst({
    where: {
      userId,
      medicationId,
      deletedAt: null,
      scheduledFor: slot,
      skipped: true,
      autoMissed: false,
    },
    select: { id: true },
  });
  return row !== null;
}
