/**
 * The insight features' step block: one canonical total a day, averaged over
 * the days that have ended. Today's running total is the latest value only;
 * averaged in, it made every morning read as a decline.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { summarize } from "@/lib/analytics/trends";
import { readCompletedDayMeans } from "@/lib/measurements/cumulative-day-totals";
import { readDayValueReadings } from "@/lib/measurements/day-series-read";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { roundStable2 } from "@/lib/stats/central";
import { resolveUserTimezone } from "@/lib/tz/resolver";

const STEPS: MeasurementType = "ACTIVITY_STEPS";

interface ActivityFeature {
  avg7: number | null;
  avg30: number | null;
  latest: number | null;
  /** The canonical day totals behind them, one per day. */
  days: Array<{ measuredAt: Date; value: number }>;
}

/** `rows` are the step rows inside the history the model may see. */
export async function readActivityFeature(
  userId: string,
  rows: Parameters<typeof readDayValueReadings>[2],
  now: Date,
  historyFloor: Date | null,
): Promise<ActivityFeature | undefined> {
  const days = await readDayValueReadings(userId, STEPS, rows);
  if (days.length === 0) return undefined;
  const { latest } = summarize(
    days.map((day) => ({ date: day.measuredAt, value: day.value })),
  );
  const [timeZone, priorityJson] = await Promise.all([
    resolveUserTimezone(userId),
    loadUserSourcePriority(userId),
  ]);
  const means = (
    await readCompletedDayMeans({
      userId,
      types: [STEPS],
      timeZone,
      priorityJson,
      now,
    })
  ).get(STEPS);
  // A window that reaches past the visible history has no mean.
  const within = (window: number, mean: number | null | undefined) =>
    historyFloor && now.getTime() - window * 86_400_000 < historyFloor.getTime()
      ? null
      : roundStable2(mean ?? null);
  return {
    avg7: within(7, means?.avg7),
    avg30: within(30, means?.avg30),
    latest,
    days,
  };
}
