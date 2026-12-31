/**
 * Whether a record holds anything the Insights area reads, whenever it was
 * recorded. The overview body looks at 90 days, so its counts cannot tell a
 * record that never had an entry from one that paused for a season; only the
 * first gets the empty state. Asked per request and only when the window is
 * empty, so the first entry shows at once.
 */
import type { ComprehensiveOverviewBody } from "./build";
import { prisma } from "@/lib/db";
import { modulesHoldingRecordData } from "@/lib/modules/domain-data";

export async function overviewHasRecords(
  userId: string,
  body: ComprehensiveOverviewBody,
): Promise<boolean> {
  if (
    body.totalMeasurements > 0 ||
    body.moodSummary !== null ||
    body.medications.length > 0
  )
    return true;
  const [measurement, cycleDay, modules] = await Promise.all([
    prisma.measurement.findFirst({
      where: { userId, deletedAt: null },
      select: { id: true },
    }),
    prisma.cycleDayLog.findFirst({
      where: { userId, deletedAt: null },
      select: { id: true },
    }),
    modulesHoldingRecordData(prisma, userId, [
      "mood",
      "workouts",
      "labs",
      "illness",
      "medications",
      "environment",
      "mentalHealth",
      "nutrients",
      "vaccinations",
      "timeline",
      "seizures",
      "imaging",
    ]),
  ]);
  return measurement !== null || cycleDay !== null || modules.size > 0;
}
