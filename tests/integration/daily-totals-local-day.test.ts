/**
 * The last completed day of a step-like metric is the person's own yesterday,
 * in every zone and on the nights the clocks change.
 *
 * The iPhone stamps each Apple Health day total at local midnight. East of UTC
 * that instant lies in the previous UTC day, so a reader of the UTC day
 * rollups took today's running total for yesterday's completed one: the
 * daylight and falls pages called a full day "below your usual range", and
 * the MCP tools averaged the running day in. Every other source stamps local
 * noon now, and rows from before that carry UTC noon. All three are seeded
 * here, with a different total per day, so a shift by a day shows too.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { computeRangeDelta } from "@/lib/analytics/range-delta";
import { readPeriodValues } from "@/lib/analytics/period-values";
import { buildCoachReadStrip } from "@/lib/insights/derived/coach-read";
import { compareMetric, getMetricBaseline } from "@/lib/mcp/rich-reads";
import { canonicalDailyTimestamp } from "@/lib/measurements/consolidation-tz";
import { recomputeUserRollups } from "@/lib/rollups/measurement-rollups";
import { dateOnlyAtNoonUtc } from "@/lib/tz/date-only";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";

const prisma = getPrismaClient();
const DAY = 86_400_000;
const HISTORY_DAYS = 20;
const RUNNING = 300;

const STAMPS = {
  "local midnight": startOfLocalDayKey,
  "local noon": canonicalDailyTimestamp,
  "UTC noon": dateOnlyAtNoonUtc,
} satisfies Record<string, (day: string, tz: string) => Date>;
type Stamp = keyof typeof STAMPS;

const MOMENTS: Array<[string, string, string]> = [
  ["an evening", "Europe/Berlin", "2026-12-23T20:57:00Z"],
  ["the end of the long day", "Europe/Berlin", "2026-10-25T22:30:00Z"],
  ["after the long day", "Europe/Berlin", "2026-10-25T23:30:00Z"],
  ["the end of the short day", "Europe/Berlin", "2026-03-29T21:30:00Z"],
  ["after the short day", "Europe/Berlin", "2026-03-29T22:30:00Z"],
  ["a midday", "America/Los_Angeles", "2026-12-23T20:57:00Z"],
  ["the end of the long day", "America/Los_Angeles", "2026-11-02T07:30:00Z"],
  ["after the long day", "America/Los_Angeles", "2026-11-02T08:30:00Z"],
  ["the end of the short day", "America/Los_Angeles", "2026-03-09T06:30:00Z"],
  ["after the short day", "America/Los_Angeles", "2026-03-09T07:30:00Z"],
  ["a morning", "Pacific/Auckland", "2026-12-23T20:57:00Z"],
  ["the end of the short day", "Pacific/Auckland", "2026-09-27T10:30:00Z"],
  ["after the short day", "Pacific/Auckland", "2026-09-27T11:30:00Z"],
  ["the end of the long day", "Pacific/Auckland", "2026-04-05T11:30:00Z"],
  ["after the long day", "Pacific/Auckland", "2026-04-05T12:30:00Z"],
];

const CASES = MOMENTS.flatMap(([when, tz, iso]) =>
  (Object.keys(STAMPS) as Stamp[]).map(
    (stamp) => [when, tz, stamp, new Date(iso)] as const,
  ),
);

let users = 0;

/** An account with twenty whole days and today's running total. */
async function seed(tz: string, stamp: Stamp, now: Date) {
  const id = `daily-totals-${(users += 1)}`;
  await prisma.user.create({ data: { id, username: id, timezone: tz } });
  const today = userDayKey(now, tz);
  /** Total per local day the row is read on. */
  const byDay = new Map<string, number>();
  const data = Array.from({ length: HISTORY_DAYS + 1 }, (_, ago) => {
    const day = shiftDateKey(today, -ago);
    const measuredAt = STAMPS[stamp](day, tz);
    const value = ago === 0 ? RUNNING : 8000 + ago * 10;
    byDay.set(userDayKey(measuredAt, tz), value);
    return { day, measuredAt, value };
  }).flatMap(({ day, measuredAt, value }) =>
    (["ACTIVITY_STEPS", "TIME_IN_DAYLIGHT"] as const).map((type) => ({
      userId: id,
      type,
      value,
      unit: type === "ACTIVITY_STEPS" ? "steps" : "min",
      source: "APPLE_HEALTH" as const,
      externalId: `stats:${type}:${day}`,
      measuredAt,
    })),
  );
  await prisma.measurement.createMany({ data });
  await recomputeUserRollups(id, { granularities: ["DAY"] });
  return { id, yesterday: shiftDateKey(today, -1), byDay };
}

beforeAll(async () => {
  await truncateAllTables(prisma);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the last completed day of a daily total", () => {
  it.each(CASES)("%s in %s, stamped at %s", async (_when, tz, stamp, now) => {
    const { id, yesterday, byDay } = await seed(tz, stamp, now);
    // Noon UTC is already the next day in Auckland, as its chart shows too.
    const shifted = tz === "Pacific/Auckland" && stamp === "UTC noon";
    const last = shifted ? 8020 : 8010;
    expect(byDay.get(yesterday)).toBe(last);

    const read = await readPeriodValues(
      id,
      "ACTIVITY_STEPS",
      now.getTime() - 30 * DAY,
      now.getTime(),
      { now: now.getTime() },
    );
    const points = read!.points;
    expect(points.at(-1)).toMatchObject({ day: yesterday, value: last });
    for (const p of points) expect(p.value, p.day).toBe(byDay.get(p.day));
    expect(points.map((p) => p.value)).not.toContain(RUNNING);

    for (const type of ["TIME_IN_DAYLIGHT", "ACTIVITY_STEPS"] as const) {
      const strip = await buildCoachReadStrip(id, type, "en", { tz, now });
      expect(strip.baseline, type).toMatchObject({
        latest: last,
        latestDate: yesterday,
        latestIsToday: false,
        placement: "within",
      });
    }

    const delta = await computeRangeDelta(
      id,
      "ACTIVITY_STEPS",
      "7d",
      now.getTime(),
    );
    expect(delta.current).toMatchObject({
      count: 7,
      min: last,
      mean: last + 30,
    });
  });
});

describe("the assistant's window reads", () => {
  it("leave today's running total out east of UTC", async () => {
    const now = new Date("2026-12-23T20:57:00Z");
    const { id } = await seed("Europe/Berlin", "local midnight", now);
    vi.useFakeTimers({ toFake: ["Date"], now });

    const week = await compareMetric(id, {
      metric: "steps",
      window: "last7days",
      windowB: "last30days",
    });
    expect(week.a).toMatchObject({ count: 7, min: 8010, mean: 8040 });
    expect(week.b).toMatchObject({ count: 20, min: 8010 });

    const baseline = await getMetricBaseline(id, { metric: "steps" });
    expect(baseline).toMatchObject({
      latest: 8010,
      latestDate: "2026-12-22",
      placement: "within",
    });
  });

  it.each(["Europe/Berlin", "America/Los_Angeles", "Pacific/Auckland"])(
    "read a range stated as dates as those dates in %s",
    async (tz) => {
      const now = new Date("2026-12-23T20:57:00Z");
      const { id, byDay } = await seed(tz, "local midnight", now);
      vi.useFakeTimers({ toFake: ["Date"], now });
      const range = {
        from: "2026-12-10T00:00:00.000Z",
        to: "2026-12-14T00:00:00.000Z",
      };
      const { a } = await compareMetric(id, {
        metric: "steps",
        range,
        rangeB: range,
      });
      expect(a).toMatchObject({
        count: 5,
        max: byDay.get("2026-12-10"),
        min: byDay.get("2026-12-14"),
      });
    },
  );
});
