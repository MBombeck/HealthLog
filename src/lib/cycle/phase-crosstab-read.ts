/**
 * The phase crosstab's measurement read, shared by the cycle insights route
 * and the Coach's cycle snapshot.
 *
 * Every outcome type but sleep is folded to one row per local day, source
 * and device in SQL (#1023: a year of steps or sensor glucose is too many
 * objects), and `metricDayMap` takes each day's sum and count from it.
 * Sleep is read as its stage rows, a few a night, because a night's time
 * asleep is rebuilt from the stages (`day-series.ts`): a day sum of the rows
 * adds the in-bed and awake minutes and splits a night at midnight.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { readSourceDayAggregates } from "@/lib/measurements/day-aggregates";
import type { CrossMetricMeasurement } from "@/lib/insights/mood-aggregates";

export async function readPhaseCrosstabMeasurements(opts: {
  userId: string;
  types: readonly MeasurementType[];
  since: Date;
  timeZone: string;
}): Promise<CrossMetricMeasurement[]> {
  const withSleep = opts.types.includes("SLEEP_DURATION");
  const [days, sleepRows] = await Promise.all([
    readSourceDayAggregates({
      userId: opts.userId,
      types: opts.types.filter((type) => type !== "SLEEP_DURATION"),
      since: opts.since,
      timeZone: opts.timeZone,
    }),
    withSleep
      ? prisma.measurement.findMany({
          where: {
            userId: opts.userId,
            type: "SLEEP_DURATION",
            deletedAt: null,
            measuredAt: { gte: opts.since },
          },
          orderBy: { measuredAt: "asc" },
          select: {
            value: true,
            measuredAt: true,
            source: true,
            deviceType: true,
            ingestTokenId: true,
            externalId: true,
            sleepStage: true,
            timeZone: true,
          },
        })
      : Promise.resolve([]),
  ]);
  // Each day row stands for its day's readings: `value` is their sum and
  // `count` their number, so `metricDayMap` gets the readings' day mean.
  const measurements: CrossMetricMeasurement[] = days.map((m) => ({
    type: m.type,
    value: m.sum,
    count: m.n,
    measuredAt: m.firstAt,
    day: m.day,
    source: m.source,
    deviceType: m.deviceType,
  }));
  for (const row of sleepRows) {
    measurements.push({ type: "SLEEP_DURATION", ...row });
  }
  return measurements;
}
