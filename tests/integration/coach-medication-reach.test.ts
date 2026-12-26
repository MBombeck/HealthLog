/**
 * The Coach's look-back limit holds for a medication's streak as for its
 * rates: with seven days allowed, the features name no more than seven.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";

const { readMedicationFeatures } =
  await import("@/lib/insights/feature-medications");

const DAY = 86_400_000;
const NOW = new Date("2026-07-27T12:00:00Z");

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  await truncateAllTables(getPrismaClient());
});

afterEach(() => {
  vi.useRealTimers();
});

it("names no streak longer than the days the Coach may see", async () => {
  const prisma = getPrismaClient();
  const { id: userId } = await prisma.user.create({
    data: {
      username: "coach-reach",
      email: "coach-reach@example.test",
      timezone: "Europe/Berlin",
      locale: "en",
    },
  });
  const takes = Array.from(
    { length: 100 },
    (_, d) => new Date(Date.parse("2026-07-27T07:00:00Z") - d * DAY),
  );
  await prisma.medication.create({
    data: {
      userId,
      name: "Fixture",
      dose: "1",
      active: true,
      startsOn: new Date("2026-04-19T00:00:00Z"),
      createdAt: new Date("2026-04-19T00:00:00Z"),
      schedules: {
        create: {
          windowStart: "09:00",
          windowEnd: "09:00",
          timesOfDay: ["09:00"],
          scheduleType: "SCHEDULED",
          rrule: "FREQ=DAILY",
        },
      },
      intakeEvents: {
        create: takes.map((at) => ({
          userId,
          scheduledFor: at,
          takenAt: at,
          source: "WEB" as const,
        })),
      },
    },
  });

  const read = async (days: number | null) =>
    (
      await readMedicationFeatures(
        userId,
        days === null ? null : new Date(NOW.getTime() - days * DAY),
      )
    )?.map((m) => [m.compliance7, m.compliance30, m.streak]);

  expect(await read(null)).toEqual([[100, 100, 100]]);
  expect(await read(30)).toEqual([[100, 100, 30]]);
  expect(await read(7)).toEqual([[100, null, 7]]);
});
