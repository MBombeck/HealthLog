/**
 * The doctor report reads its day values by the one definition
 * (`day-series.ts`), as every other surface does:
 *
 *   steps  a phone that wrote two chunks a day and a watch with its own
 *          total: the day is the ladder's one source, its chunks summed,
 *          and the period average is the mean of those days
 *   mood   five entries on one day and one on the next: the average is the
 *          mean of the two days' means, as on the mood page
 */
import { beforeAll, describe, expect, it } from "vitest";

import type { Prisma } from "@/generated/prisma/client";
import { collectDoctorReportData } from "@/lib/doctor-report-data";
import { selectionFromLeaves } from "@/lib/report-selection/selection";

import { getPrismaClient, truncateAllTables } from "./setup";

const RANGE = {
  start: new Date("2026-02-15T00:00:00.000Z"),
  end: new Date("2026-05-01T00:00:00.000Z"),
  days: 75,
};

let userId = "";

beforeAll(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  const user = await prisma.user.create({
    data: {
      username: "doctor-report-day-values",
      email: "doctor-report-day-values@example.test",
      timezone: "UTC",
      sourcePriorityJson: {
        metricPriority: { steps: ["APPLE_HEALTH", "GARMIN"] },
      },
    },
  });
  userId = user.id;
  const rows: Prisma.MeasurementCreateManyInput[] = [];
  const steps = (
    iso: string,
    value: number,
    source: "APPLE_HEALTH" | "GARMIN",
  ) =>
    rows.push({
      userId,
      type: "ACTIVITY_STEPS",
      value,
      unit: "steps",
      source,
      measuredAt: new Date(iso),
    });
  steps("2026-03-10T08:00:00.000Z", 3000, "APPLE_HEALTH");
  steps("2026-03-10T18:00:00.000Z", 5000, "APPLE_HEALTH");
  steps("2026-03-10T20:00:00.000Z", 9500, "GARMIN");
  steps("2026-03-11T18:00:00.000Z", 6000, "APPLE_HEALTH");
  await prisma.measurement.createMany({ data: rows });

  const mood = (date: string, hour: number, score: number) =>
    prisma.moodEntry.create({
      data: {
        userId,
        score,
        mood: "GUT",
        moodLoggedAt: new Date(
          `${date}T${String(hour).padStart(2, "0")}:00:00.000Z`,
        ),
        date,
      },
    });
  for (const hour of [8, 10, 12, 14, 16]) await mood("2026-03-10", hour, 5);
  await mood("2026-03-11", 9, 1);
}, 120_000);

describe("doctor report day values", () => {
  it("averages steps per day, one source a day", async () => {
    const data = await collectDoctorReportData(
      userId,
      RANGE,
      selectionFromLeaves(["ACTIVITY_STEPS"]),
    );
    expect(data.stats.ACTIVITY_STEPS).toMatchObject({
      avg: 7000,
      latest: 6000,
      count: 2,
    });
  });

  it("averages mood over its days", async () => {
    const data = await collectDoctorReportData(
      userId,
      RANGE,
      selectionFromLeaves(["MOOD"]),
    );
    expect(data.mood?.avg).toBe(3);
    expect(data.mood?.count).toBe(6);
  });
});
