/**
 * Whether the slot the clock finds for a take is that of a dose skipped hours
 * before. Counted from the last dose, a plan goes on from a skip: the tablet of
 * two days later was filed on it, and its own day stood open. Within hours the
 * take is the dose skipped, taken after all.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { hadRollingPlan } from "@/lib/medications/scheduling/planned-doses";
import { RESOLVE_RADIUS_MS } from "@/lib/medications/scheduling/slot-resolution";

export async function isSkippedLongAgo(
  client: Pick<PrismaClient, "medicationIntakeEvent">,
  take: { userId: string; medicationId: string; takenAt: Date; skip?: boolean },
  { medication }: { medication: Parameters<typeof hadRollingPlan>[0] },
  slot: Date | null,
): Promise<boolean> {
  const { userId, medicationId, takenAt, skip } = take;
  if (
    skip ||
    !slot ||
    +takenAt - +slot <= RESOLVE_RADIUS_MS ||
    !hadRollingPlan(medication)
  ) {
    return false;
  }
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
