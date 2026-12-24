/**
 * The exercise minutes correlation channel reads a day's exercise minutes by
 * the one definition (`device-exercise-minutes.ts`), against a real Postgres:
 * a Garmin account's moderate and vigorous minutes make the channel, and the
 * channel's day is the activity calendar's day.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { assembleDiscoveryMatrix } from "@/lib/insights/discovery-matrix";
import { EXERCISE_MINUTES_CHANNEL_KEY } from "@/lib/insights/correlation-channels";
import { readActivityDays } from "@/lib/activity/calendar-read";
import { invalidateUserTimezone } from "@/lib/tz/resolver";
import { userDayKey } from "@/lib/tz/format";

const prisma = getPrismaClient();
const TZ = "Europe/Berlin";
const USER = "exercise-channel";
const DAY = 86_400_000;
const NOW = new Date();
const DAYS = 25;

function daysAgo(n: number, hourUtc = 10): Date {
  const d = new Date(NOW.getTime() - n * DAY);
  d.setUTCHours(hourUtc, 0, 0, 0);
  return d;
}

beforeAll(async () => {
  await truncateAllTables(prisma);
  await prisma.user.create({
    data: { id: USER, username: USER, timezone: TZ },
  });
  invalidateUserTimezone(USER);
  const rows = [];
  for (let n = 1; n <= DAYS; n += 1) {
    rows.push(
      {
        userId: USER,
        type: "MODERATE_ACTIVITY_MINUTES" as const,
        value: 20 + n,
        unit: "minutes",
        source: "GARMIN" as const,
        measuredAt: daysAgo(n),
      },
      {
        userId: USER,
        type: "VIGOROUS_ACTIVITY_MINUTES" as const,
        value: 10,
        unit: "minutes",
        source: "GARMIN" as const,
        measuredAt: daysAgo(n),
      },
    );
  }
  await prisma.measurement.createMany({ data: rows });
});

describe("the exercise minutes channel", () => {
  it("is a Garmin day's moderate and vigorous minutes, the calendar's figure", async () => {
    const { series } = await assembleDiscoveryMatrix(USER, {
      tz: TZ,
      since: daysAgo(40),
      fetchMode: "raw",
      modules: {},
    });
    const channel = series.find(
      (s) => s.key === EXERCISE_MINUTES_CHANNEL_KEY && s.role === "behaviour",
    );
    expect(channel?.points).toHaveLength(DAYS);

    const { days } = await readActivityDays({
      userId: USER,
      tz: TZ,
      fromKey: userDayKey(daysAgo(40), TZ),
      toKey: userDayKey(NOW, TZ),
      includeWorkouts: false,
    });
    const calendar = new Map(days.map((d) => [d.date, d.exerciseMinutes]));
    for (const point of channel?.points ?? []) {
      expect(point.value).toBe(calendar.get(point.day));
    }
    expect(
      channel?.points.find((p) => p.day === userDayKey(daysAgo(3), TZ))?.value,
    ).toBe(33);
  });
});
