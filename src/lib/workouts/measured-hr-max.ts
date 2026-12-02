/**
 * The maximum heart rate a connected device holds for the user.
 *
 * WHOOP keeps one on the member's body profile and the sync stores it on the
 * connection (`WhoopConnection.maxHeartRate`). It stands in for the
 * age-predicted value wherever effort zones are drawn (`resolveHrMax`), and
 * goes away with the connection, so a user who disconnects is back on the
 * age estimate.
 */
import { prisma } from "@/lib/db";
import { resolveHrMax } from "@/lib/workouts/zones";

/**
 * The HRmax a user's effort zones are drawn against: the connected device's
 * when it is plausible, else the one predicted from `ageYears`.
 */
export async function userHrMax(
  userId: string,
  ageYears: number | null,
): Promise<number | null> {
  return resolveHrMax(ageYears, await loadMeasuredHrMax(userId));
}

export async function loadMeasuredHrMax(
  userId: string,
): Promise<number | null> {
  const connection = await prisma.whoopConnection.findUnique({
    where: { userId },
    select: { maxHeartRate: true },
  });
  return connection?.maxHeartRate ?? null;
}
