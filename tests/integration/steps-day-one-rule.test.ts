/**
 * One day, one number: every surface that names a day's steps names the same
 * one, and the headline figures are those of the newest day.
 *
 * A phone stamps a day's total on local midnight and a watch service on local
 * noon, so away from UTC the readings of one local day lie in two UTC days,
 * and one UTC day holds two local ones. A reader that cuts the day or picks
 * its source in UTC then files a total under the neighbouring day, adds two
 * sources to one figure, or shows yesterday's as today's.
 *
 * Every scenario is checked against `expectedDays`, a plain fold over the
 * seeded rows written from the rule and not from the code: the reading's own
 * zone names its day, one source counts per day, the person's order picks it,
 * and a source that counted nothing steps behind one that counted something.
 * All data invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as getSummary } from "@/app/api/dashboard/summary/route";
import { GET as getExport } from "@/app/api/export/measurements/route";
import { GET as getList } from "@/app/api/measurements/route";
import { GET as getSeries } from "@/app/api/measurements/series/route";
import type { MeasurementSource, User } from "@/generated/prisma/client";
import { readActivityDays } from "@/lib/activity/calendar-read";
import { readSnapshotMeasurementRows } from "@/lib/ai/coach/snapshot-prelude";
import {
  __resetCoachSnapshotCacheForTests,
  buildCoachSnapshot,
} from "@/lib/ai/coach/snapshot";
import { readActivityDays as readScoreDays } from "@/lib/analytics/score/activity-read";
import { computeSummariesSlice } from "@/lib/analytics/summaries-slice";
import { readWindowMeans } from "@/lib/analytics/window-means";
import { readLocalDailyStats } from "@/lib/day/daily-stats";
import { collectDoctorReportData } from "@/lib/doctor-report-data";
import { normaliseDateRange } from "@/lib/doctor-report-helpers";
import { canonicalWindowAverage } from "@/lib/insights/comparison-snapshot";
import { extractFeatures } from "@/lib/insights/features";
import { readDailySeries } from "@/lib/measurements/daily-series-read";
import { MCP_TOOLS } from "@/lib/mcp/tools";
import { resolveLinkedDayFigures } from "@/lib/mood/linked-context";
import { detectPersonalRecordsForUser } from "@/lib/personal-records/pr-detection-worker";
import {
  readDayProvenance,
  readSourceComparison,
} from "@/lib/provenance/source-provenance";
import { selectionFromLeaves } from "@/lib/report-selection/selection";
import { recomputeUserRollups } from "@/lib/rollups/measurement-rollups";
import { buildTargetsResponse } from "@/lib/targets/build-response";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { localDayWindow, startOfLocalDayKey } from "@/lib/tz/local-day";

import { callRoute } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const HOUR = 3_600_000;
const DAYS = 7;

const PHONE_FIRST = ["APPLE_HEALTH", "GARMIN"] as const;
const WATCH_FIRST = ["GARMIN", "APPLE_HEALTH"] as const;

interface Reading {
  source: MeasurementSource;
  at: Date;
  value: number;
  /** The reading's own zone; absent reads it in the profile's. */
  zone?: string;
  deleted?: boolean;
}

/** The phone's day total, stamped on local midnight. */
const phone = (day: string, zone: string, value: number, own = false) => ({
  source: "APPLE_HEALTH" as const,
  at: startOfLocalDayKey(day, zone),
  value,
  ...(own ? { zone } : {}),
});

/** The watch service's day total, stamped on local noon. */
const watch = (day: string, zone: string, value: number, own = false) => {
  const { dayEnd } = localDayWindow(day, zone);
  return {
    source: "GARMIN" as const,
    // Twelve hours before the next midnight: noon on a 23- and 25-hour day too.
    at: new Date(dayEnd.getTime() - 12 * HOUR),
    value,
    ...(own ? { zone } : {}),
  };
};

/** One reading an hour from local midnight on. */
const hourly = (
  source: MeasurementSource,
  day: string,
  zone: string,
  values: readonly number[],
): Reading[] =>
  values.map((value, i) => ({
    source,
    at: new Date(startOfLocalDayKey(day, zone).getTime() + i * HOUR),
    value,
  }));

interface Day {
  day: string;
  value: number;
  source: string;
}

/** The rule, folded over the seeded rows. */
function expectedDays(
  rows: readonly Reading[],
  order: readonly string[],
  profile: string,
): Day[] {
  const perDay = new Map<string, Map<string, number>>();
  for (const row of rows) {
    if (row.deleted) continue;
    const day = userDayKey(row.at, row.zone ?? profile);
    const sources = perDay.get(day) ?? new Map<string, number>();
    sources.set(row.source, (sources.get(row.source) ?? 0) + row.value);
    perDay.set(day, sources);
  }
  return [...perDay]
    .map(([day, sources]) => {
      const ranked = order.filter((source) => sources.has(source));
      const source =
        ranked.find((name) => sources.get(name)! > 0) ?? ranked[0]!;
      return { day, value: sources.get(source)!, source };
    })
    .sort((a, b) => a.day.localeCompare(b.day));
}

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(async () => {
  await truncateAllTables(prisma);
});

interface Scenario {
  zone: string;
  order: readonly string[];
  /** The clock; the newest day still runs at it. */
  now: Date;
  rows: Reading[];
  /** Skip the DAY rollups, so the slice reads its live aggregate. */
  withoutRollups?: boolean;
}

async function seed(scenario: Scenario): Promise<User> {
  vi.useFakeTimers({ toFake: ["Date"], now: scenario.now });
  const user = await makeUser({
    timezone: scenario.zone,
    sourcePriorityJson: { metricPriority: { steps: [...scenario.order] } },
  });
  await prisma.measurement.createMany({
    data: scenario.rows.map((row, i) => ({
      userId: user.id,
      type: "ACTIVITY_STEPS" as const,
      unit: "steps",
      value: row.value,
      source: row.source,
      measuredAt: row.at,
      timeZone: row.zone ?? null,
      deletedAt: row.deleted ? row.at : null,
      externalId: `${row.source}-${i}`,
    })),
  });
  if (!scenario.withoutRollups) {
    await recomputeUserRollups(user.id, { granularities: ["DAY"] });
  }
  return user;
}

const meanOf = (values: readonly number[]) =>
  values.length === 0
    ? null
    : values.reduce((sum, value) => sum + value, 0) / values.length;

/** The strip's band of a day: in the range, near it (30 % of its span), out. */
function stepsBand(value: number, { min, max }: { min: number; max: number }) {
  if (value >= min && value <= max) return "in";
  const near = (max - min) * 0.3;
  return value >= min - near && value <= max + near ? "near" : "out";
}

/** The readers behind the score, the Coach, the report, the list and the mood. */
async function expectReaders(
  user: User,
  { zone, now, rows }: Scenario,
  expected: readonly Day[],
) {
  const auth = await makeSession(user);
  const perDay = expected.map(({ day, value }) => ({ day, value }));
  const oldestFirst = <T extends { day: string }>(days: T[]) =>
    days.sort((a, b) => a.day.localeCompare(b.day));
  const live = rows.filter((row) => !row.deleted);

  const score = await readScoreDays({
    db: prisma,
    userId: user.id,
    priority: user.sourcePriorityJson,
    timezone: zone,
    asOf: now,
  });
  // A day still running where its source counted is part of a total.
  const sourceOf = new Map(expected.map(({ day, source }) => [day, source]));
  const running = new Set(
    live
      .filter((row) => {
        const there = row.zone ?? zone;
        const day = userDayKey(row.at, there);
        return (
          day === userDayKey(now, there) && sourceOf.get(day) === row.source
        );
      })
      .map((row) => userDayKey(row.at, row.zone ?? zone)),
  );
  const ended = expected.filter(({ day }) => !running.has(day));
  expect
    .soft(oldestFirst(score.days), "score")
    .toEqual(ended.map(({ day, value }) => ({ day, value })));
  expect
    .soft(
      new Map(score.sourceDays.map(({ day, source }) => [day, source])),
      "score sources",
    )
    .toEqual(new Map(ended.map(({ day, source }) => [day, source])));

  const linked = await resolveLinkedDayFigures(
    user.id,
    expected.map(({ day }) => day),
    zone,
  );
  expect
    .soft(
      expected.map(({ day }) => ({ day, value: linked.get(day)?.steps })),
      "mood",
    )
    .toEqual(perDay);

  const list = async (query: Record<string, string | number>) =>
    (
      await callRoute<{
        measurements: Array<{
          dayKey: string;
          value: number;
          source: string;
          sampleCount: number;
        }>;
      }>(getList, {
        method: "GET",
        route: "/api/measurements",
        query: { type: "ACTIVITY_STEPS", limit: 50, ...query },
        auth,
      })
    ).data.measurements;
  const dayRows = (await list({ groupBy: "day" })).map(
    ({ dayKey, value, source }) => ({ day: dayKey, value, source }),
  );
  expect.soft(oldestFirst(dayRows), "day list").toEqual(expected);
  // A page that ends on the day holds the whole day too.
  const newestRow = (await list({ groupBy: "day", limit: 1 }))[0];
  expect.soft(newestRow?.value, "day list, one day").toBe(perDay.at(-1)!.value);
  for (const { day, value, source } of expected) {
    const opened = await list({ dayKey: day });
    expect
      .soft(
        opened
          .filter((row) => row.source === source)
          .reduce((sum, row) => sum + row.value, 0),
        `rows under ${day}`,
      )
      .toBe(value);
    expect
      .soft(opened.length, `row count under ${day}`)
      .toBe(
        live.filter((row) => userDayKey(row.at, row.zone ?? zone) === day)
          .length,
      );
  }

  const report = await collectDoctorReportData(
    user.id,
    { start: new Date(now.getTime() - 30 * 24 * HOUR), end: now, days: 30 },
    selectionFromLeaves(["ACTIVITY_STEPS"]),
  );
  expect
    .soft(
      report.measurements.ACTIVITY_STEPS?.map((row) => ({
        day: userDayKey(new Date(row.measuredAt), zone),
        value: row.value,
      })),
      "doctor report",
    )
    .toEqual(perDay);

  __resetCoachSnapshotCacheForTests();
  const snapshot = await buildCoachSnapshot(user.id, {
    sources: ["steps"],
    window: "last30days",
  });
  const daysOf = (section: unknown) =>
    (
      section as {
        timeline: { recent: Array<{ date: string; value: number }> };
      }
    ).timeline.recent.map(({ date, value }) => ({ day: date, value }));
  expect.soft(daysOf(snapshot.sections.steps), "coach").toEqual(perDay);

  const tool = MCP_TOOLS.find(({ name }) => name === "get_metric_series")!;
  const answer = (await tool.run(
    {
      userId: user.id,
      tokenId: "one-rule",
      scopes: ["health:read"],
      binding: `${user.id}:one-rule`,
      canRead: true,
      canWrite: false,
    },
    { metric: "steps", window: "last30days" },
  )) as { data: { section: unknown } };
  expect.soft(daysOf(answer.data.section), "mcp").toEqual(perDay);

  // The export hands out readings, not days: every live one, once.
  const { body: csv } = await callRoute(getExport, {
    method: "GET",
    route: "/api/export/measurements",
    auth,
  });
  const [head, ...lines] = String(csv).trim().split("\n");
  const column = head!.split(",").indexOf("value");
  expect
    .soft(
      lines
        .map((line) => Number(line.split(",")[column]!.replaceAll('"', "")))
        .sort((a, b) => a - b),
      "export",
    )
    .toEqual(live.map((row) => row.value).sort((a, b) => a - b));

  if (live.length >= 7) {
    await detectPersonalRecordsForUser(user.id, { silent: true, prisma });
    const record = await prisma.personalRecord.findFirst({
      where: { userId: user.id, metricType: "ACTIVITY_STEPS" },
    });
    const best = Math.max(...perDay.map(({ value }) => value));
    expect.soft(record?.value, "record").toBe(best);
  }
}

/** Every surface against the rule; returns the day totals for literals. */
async function agrees(scenario: Scenario): Promise<Day[]> {
  const { zone, order, now, rows } = scenario;
  const user = await seed(scenario);
  const auth = await makeSession(user);
  const priorityJson = user.sourcePriorityJson;
  const expected = expectedDays(rows, order, zone);
  const newest = expected.at(-1)!;
  const today = userDayKey(now, zone);
  const perDay = expected.map(({ day, value }) => ({ day, value }));

  const { data: series } = await callRoute<{
    points: Array<{ at: string; value: number }>;
    dayTotals: Day[];
  }>(getSeries, {
    method: "GET",
    route: "/api/measurements/series",
    query: { kind: "steps", days: DAYS + 1 },
    auth,
  });
  expect.soft(series.dayTotals, "dayTotals").toEqual(expected);

  // An app from before `dayTotals` adds the points of a local day.
  const zoneAt = new Map(
    rows.map((row) => [`${row.at.toISOString()}|${row.value}`, row.zone]),
  );
  const added = new Map<string, number>();
  for (const point of series.points) {
    const own = zoneAt.get(`${point.at}|${point.value}`);
    const day = userDayKey(new Date(point.at), own ?? zone);
    added.set(day, (added.get(day) ?? 0) + point.value);
  }
  expect
    .soft(Object.fromEntries(added), "points added per day")
    .toEqual(Object.fromEntries(perDay.map(({ day, value }) => [day, value])));

  const first = shiftDateKey(today, -DAYS);
  const last = newest.day > today ? newest.day : today;
  const from = startOfLocalDayKey(first, zone);
  const chart = await readDailySeries({
    userId: user.id,
    type: "ACTIVITY_STEPS",
    from,
    to: new Date(Math.max(now.getTime(), ...rows.map((r) => r.at.getTime()))),
    priorityJson,
    timeZone: zone,
  });
  expect
    .soft(
      chart.map((row) => ({
        day: userDayKey(new Date(row.measuredAt), zone),
        value: row.value,
      })),
      "chart",
    )
    .toEqual(perDay);

  const dayPage = await readLocalDailyStats({
    userId: user.id,
    types: ["ACTIVITY_STEPS"],
    from,
    to: new Date(startOfLocalDayKey(shiftDateKey(last, 1), zone)),
    tz: zone,
    priorityJson,
  });
  expect
    .soft(Object.fromEntries(dayPage.get("ACTIVITY_STEPS") ?? []), "day page")
    .toEqual(Object.fromEntries(added));

  const calendar = await readActivityDays({
    userId: user.id,
    tz: zone,
    fromKey: first,
    toKey: last,
    includeWorkouts: false,
  });
  expect
    .soft(
      calendar.days.map(({ date, steps }) => ({ day: date, value: steps })),
      "calendar",
    )
    .toEqual(perDay);

  const slice = await computeSummariesSlice(user.id);
  const tile = slice.summaries.ACTIVITY_STEPS;
  expect.soft(tile.latest, "tile").toBe(newest.value);

  const { data: summary } = await callRoute<{
    metrics: Array<{ kind: string; latestValue: number; sparkline: number[] }>;
  }>(getSummary, { method: "GET", route: "/api/dashboard/summary", auth });
  const card = summary.metrics.find((metric) => metric.kind === "steps")!;
  expect.soft(card.latestValue, "summary card").toBe(newest.value);
  expect
    .soft(card.sparkline, "sparkline")
    .toEqual(expected.slice(-7).map((day) => day.value));

  const { targets } = await buildTargetsResponse({
    id: user.id,
    timezone: zone,
  });
  const target = targets.find((item) => item.type === "ACTIVITY_STEPS");
  expect.soft(target?.current, "target").toBe(newest.value);
  const byDay = new Map(perDay.map(({ day, value }) => [day, value]));
  expect.soft(target?.consistency7d, "target strip").toEqual(
    Array.from({ length: 7 }, (_, i) => {
      const value = byDay.get(shiftDateKey(today, i - 6));
      return value === undefined
        ? null
        : stepsBand(value, target!.range as { min: number; max: number });
    }),
  );

  await expectReaders(user, scenario, expected);

  // The averages the tile compares: finished days, each once.
  const finished = expected.filter(
    ({ day }) => day < today && day !== newest.day,
  );
  const seven = finished.filter(({ day }) => day >= shiftDateKey(today, -7));
  const avg = meanOf(seven.map((day) => day.value));
  const rounded = avg === null ? null : Math.round(avg * 100) / 100;
  expect.soft(tile.avg7, "seven-day mean").toBe(rounded);
  expect.soft(tile.avg30, "thirty-day mean").toBe(rounded);
  const means = (await readWindowMeans(user.id)).ACTIVITY_STEPS;
  expect.soft(means, "target mean").toEqual({ avg7: rounded, avg30: rounded });
  const { activity } = await extractFeatures(user.id, false, { sinceDays: 90 });
  expect
    .soft(activity, "briefing")
    .toMatchObject({ avg7: rounded, avg30: rounded, latest: newest.value });
  const compared = await canonicalWindowAverage(user.id, "ACTIVITY_STEPS", {
    gt: new Date(now.getTime() - 30 * 24 * HOUR),
  });
  if (avg === null) expect.soft(compared, "comparison").toBeNull();
  else expect.soft(compared, "comparison").toBeCloseTo(avg, 6);

  for (const { day, value, source } of expected) {
    const provenance = await readDayProvenance({
      userId: user.id,
      type: "ACTIVITY_STEPS",
      date: day,
    });
    expect.soft(provenance.picked, `source of ${day}`).toBe(source);
    expect
      .soft(
        provenance.sources.find((row) => row.source === source)?.value,
        `value of ${day}`,
      )
      .toBe(value);
  }
  const comparison = await readSourceComparison({
    userId: user.id,
    type: "ACTIVITY_STEPS",
    from: first,
    to: last,
    a: "APPLE_HEALTH",
    b: "GARMIN",
  });
  expect
    .soft(
      comparison.days.map((day) => ({
        day: day.date,
        value: day.picked === "APPLE_HEALTH" ? day.a : day.b,
        source: day.picked,
      })),
      "sources side by side",
    )
    .toEqual(expected);

  return expected;
}

const ZONES = ["Europe/Berlin", "America/New_York", "Asia/Tokyo"] as const;
/** 14:00 on the 24th in `zone`. */
const afternoon = (zone: string, day = "2026-12-24") =>
  new Date(startOfLocalDayKey(day, zone).getTime() + 14 * HOUR);

describe.each(ZONES)("a phone on midnight, a watch on noon: %s", (zone) => {
  const history = [
    phone("2026-12-21", zone, 4_000),
    watch("2026-12-21", zone, 4_100),
    phone("2026-12-22", zone, 5_000),
    watch("2026-12-22", zone, 5_100),
    phone("2026-12-23", zone, 6_000),
    watch("2026-12-23", zone, 6_100),
  ];

  it("no day without steps", async () => {
    const days = await agrees({
      zone,
      order: PHONE_FIRST,
      now: afternoon(zone),
      rows: [
        ...history,
        phone("2026-12-24", zone, 700),
        watch("2026-12-24", zone, 900),
      ],
    });
    expect(days.map((day) => day.value)).toEqual([4_000, 5_000, 6_000, 700]);
  });

  it("the phone first and at 0 today, no watch yet", async () => {
    const days = await agrees({
      zone,
      order: PHONE_FIRST,
      now: new Date(startOfLocalDayKey("2026-12-24", zone).getTime() + HOUR),
      rows: [...history, phone("2026-12-24", zone, 0)],
    });
    // The 23rd stays the phone's; the watch is not added to it.
    expect(days.slice(-2)).toEqual([
      { day: "2026-12-23", value: 6_000, source: "APPLE_HEALTH" },
      { day: "2026-12-24", value: 0, source: "APPLE_HEALTH" },
    ]);
  });

  it("the phone first and at 0 today, the watch counted", async () => {
    const days = await agrees({
      zone,
      order: PHONE_FIRST,
      now: afternoon(zone),
      rows: [
        ...history,
        phone("2026-12-24", zone, 0),
        watch("2026-12-24", zone, 8_000),
      ],
    });
    expect(days.at(-1)).toMatchObject({ value: 8_000, source: "GARMIN" });
  });

  it("the watch first and at 0 today, the phone counted", async () => {
    const days = await agrees({
      zone,
      order: WATCH_FIRST,
      now: afternoon(zone),
      rows: [
        ...history,
        phone("2026-12-24", zone, 8_000),
        watch("2026-12-24", zone, 0),
      ],
    });
    expect(days.slice(-2)).toEqual([
      { day: "2026-12-23", value: 6_100, source: "GARMIN" },
      { day: "2026-12-24", value: 8_000, source: "APPLE_HEALTH" },
    ]);
  });

  it("the watch first and at 0 yesterday", async () => {
    const days = await agrees({
      zone,
      order: WATCH_FIRST,
      now: afternoon(zone),
      rows: [
        phone("2026-12-22", zone, 5_000),
        watch("2026-12-22", zone, 5_100),
        phone("2026-12-23", zone, 6_000),
        watch("2026-12-23", zone, 0),
        phone("2026-12-24", zone, 8_000),
        watch("2026-12-24", zone, 8_100),
      ],
    });
    expect(days.map((day) => day.value)).toEqual([5_100, 6_000, 8_100]);
  });

  it("both at 0, and a deleted total", async () => {
    const days = await agrees({
      zone,
      order: PHONE_FIRST,
      now: afternoon(zone),
      rows: [
        phone("2026-12-21", zone, 4_000),
        // Counted by the preferred source, then removed.
        { ...phone("2026-12-22", zone, 5_000), deleted: true },
        watch("2026-12-22", zone, 5_100),
        phone("2026-12-23", zone, 0),
        watch("2026-12-23", zone, 0),
        { ...phone("2026-12-24", zone, 9_000), deleted: true },
        {
          ...phone("2026-12-24", zone, 0),
          at: new Date(
            startOfLocalDayKey("2026-12-24", zone).getTime() + 60_000,
          ),
        },
        watch("2026-12-24", zone, 8_000),
      ],
    });
    expect(days.map((day) => day.value)).toEqual([4_000, 5_100, 0, 8_000]);
  });

  it("hourly readings, one source silent for a day", async () => {
    const days = await agrees({
      zone,
      order: PHONE_FIRST,
      now: afternoon(zone),
      rows: [
        ...hourly("APPLE_HEALTH", "2026-12-22", zone, Array(24).fill(100)),
        ...hourly("GARMIN", "2026-12-22", zone, Array(24).fill(110)),
        ...hourly("APPLE_HEALTH", "2026-12-23", zone, Array(24).fill(0)),
        ...hourly("GARMIN", "2026-12-23", zone, Array(24).fill(120)),
        ...hourly("APPLE_HEALTH", "2026-12-24", zone, [0, 300, 200, 0]),
        ...hourly("GARMIN", "2026-12-24", zone, [0, 310, 210, 40]),
      ],
    });
    expect(days.map((day) => day.value)).toEqual([2_400, 2_880, 500]);
  });

  it("hourly readings of days inside the target", async () => {
    // A day's mean reading (400) is far below the range its total lies in.
    const days = await agrees({
      zone,
      order: PHONE_FIRST,
      now: afternoon(zone),
      rows: [
        ...["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23"].flatMap(
          (day, i) =>
            hourly("APPLE_HEALTH", day, zone, Array(24).fill(300 + 50 * i)),
        ),
        ...hourly("APPLE_HEALTH", "2026-12-24", zone, [0, 100, 200]),
      ],
    });
    expect(days.map((day) => day.value)).toEqual([
      7_200, 8_400, 9_600, 10_800, 300,
    ]);
  });

  it("without rollups, from the live rows", async () => {
    await agrees({
      zone,
      order: WATCH_FIRST,
      now: afternoon(zone),
      withoutRollups: true,
      rows: [
        ...history,
        phone("2026-12-24", zone, 8_000),
        watch("2026-12-24", zone, 0),
      ],
    });
  });
});

describe("a day of 23 and of 25 hours", () => {
  it.each([
    ["Europe/Berlin", "2026-10-25"],
    ["Europe/Berlin", "2026-03-29"],
    ["America/New_York", "2026-11-01"],
    ["America/New_York", "2026-03-08"],
  ])("%s, %s", async (zone, long) => {
    const before = shiftDateKey(long, -1);
    const after = shiftDateKey(long, 1);
    const { dayEnd } = localDayWindow(long, zone);
    for (const [order, late] of [
      [PHONE_FIRST, 100],
      [WATCH_FIRST, 0],
    ] as const) {
      await truncateAllTables(prisma);
      await agrees({
        zone,
        order,
        now: afternoon(zone, after),
        rows: [
          phone(before, zone, 4_000),
          watch(before, zone, 4_100),
          phone(long, zone, 0),
          watch(long, zone, 3_000),
          // The day's last half hour.
          {
            source: "GARMIN",
            at: new Date(dayEnd.getTime() - HOUR / 2),
            value: late,
          },
          phone(after, zone, 50),
          watch(after, zone, 0),
        ],
      });
    }
  });
});

describe("after a journey", () => {
  const BERLIN = "Europe/Berlin";

  it("west: home on Berlin time, the readings from New York", async () => {
    const there = "America/New_York";
    const days = await agrees({
      zone: BERLIN,
      order: PHONE_FIRST,
      // 00:30 on the 24th in Berlin, 18:30 on the 23rd in New York.
      now: new Date("2026-12-23T23:30:00.000Z"),
      rows: [
        phone("2026-12-20", BERLIN, 3_000),
        watch("2026-12-20", BERLIN, 3_100),
        phone("2026-12-21", there, 5_000, true),
        watch("2026-12-21", there, 5_100, true),
        phone("2026-12-22", there, 0, true),
        watch("2026-12-22", there, 6_100, true),
        phone("2026-12-23", there, 0, true),
        watch("2026-12-23", there, 900, true),
      ],
    });
    expect(days.map((day) => day.value)).toEqual([3_000, 5_000, 6_100, 900]);
  });

  it("west: an evening walk that is already the next day at home", async () => {
    const there = "America/New_York";
    const evening = (day: string, value: number) => ({
      source: "APPLE_HEALTH" as const,
      // Four hours before midnight there, two in the morning at home.
      at: new Date(localDayWindow(day, there).dayEnd.getTime() - 4 * HOUR),
      value,
      zone: there,
    });
    const days = await agrees({
      zone: BERLIN,
      order: PHONE_FIRST,
      now: new Date("2026-12-24T03:00:00.000Z"),
      rows: [
        phone("2026-12-20", BERLIN, 3_000),
        phone("2026-12-21", there, 5_000, true),
        evening("2026-12-21", 2_400),
        phone("2026-12-22", there, 6_000, true),
        evening("2026-12-22", 1_400),
        phone("2026-12-23", there, 100, true),
        evening("2026-12-23", 700),
      ],
    });
    expect(days.map((day) => day.value)).toEqual([3_000, 7_400, 7_400, 800]);
  });

  it("east: home on New York time, the readings from Tokyo", async () => {
    const home = "America/New_York";
    const there = "Asia/Tokyo";
    const days = await agrees({
      zone: home,
      order: WATCH_FIRST,
      // 20:00 on the 23rd in New York, 10:00 on the 24th in Tokyo.
      now: new Date("2026-12-24T01:00:00.000Z"),
      rows: [
        phone("2026-12-20", home, 3_000),
        watch("2026-12-20", home, 3_100),
        phone("2026-12-22", there, 6_000, true),
        watch("2026-12-22", there, 0, true),
        phone("2026-12-23", there, 7_000, true),
        watch("2026-12-23", there, 7_100, true),
        phone("2026-12-24", there, 800, true),
        watch("2026-12-24", there, 0, true),
      ],
    });
    expect(days.at(-1)).toEqual({
      day: "2026-12-24",
      value: 800,
      source: "APPLE_HEALTH",
    });
  });
});

/** 04:07 on the 18th in Berlin, the evening of the 17th in Los Angeles. */
describe("the day that still runs in the score", () => {
  const zone = "Europe/Berlin";
  const there = "America/Los_Angeles";
  const now = new Date("2026-12-18T03:07:00.000Z");
  const days = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"];
  const scoreOf = (user: User) =>
    readScoreDays({
      db: prisma,
      userId: user.id,
      priority: user.sourcePriorityJson,
      timezone: zone,
      asOf: now,
    });

  it("is that of the source that counts, as in the average", async () => {
    const user = await seed({
      zone,
      order: WATCH_FIRST,
      now,
      rows: days.flatMap((day, i) => [
        watch(day, zone, 10_000 + i),
        phone(day, there, 5_000 + i, true),
      ]),
    });
    const score = await scoreOf(user);
    expect(score.days.map(({ day }) => day).sort()).toEqual(days);
    const { ACTIVITY_STEPS } = await readWindowMeans(user.id);
    expect(meanOf(score.days.map(({ value }) => value))).toBe(
      ACTIVITY_STEPS?.avg7,
    );
  });

  it("keeps its exercise minutes: they are added up, not averaged", async () => {
    const user = await seed({
      zone,
      order: PHONE_FIRST,
      now,
      rows: days.map((day) => phone(day, there, 5_000, true)),
    });
    await prisma.measurement.createMany({
      data: days.map((day) => ({
        userId: user.id,
        type: "EXERCISE_MINUTES" as const,
        unit: "min",
        value: 60,
        source: "APPLE_HEALTH" as const,
        measuredAt: startOfLocalDayKey(day, there),
        timeZone: there,
      })),
    });
    const score = await scoreOf(user);
    expect(score.days.map(({ day }) => day).sort()).toEqual(days.slice(0, 3));
    expect(
      score.exercise?.devices.map(({ day, moderate }) => [day, moderate]),
    ).toEqual(days.map((day) => [day, 60]));
  });
});

/** The Coach's rolling window and the report's begin at the clock's hour. */
describe("the first day of a window", () => {
  it.each(ZONES)(
    "%s: is a whole day in the report and the Coach",
    async (zone) => {
      const today = "2026-12-24";
      const now = afternoon(zone, today);
      const steps = (back: number) => 100 + back;
      const user = await seed({
        zone,
        order: PHONE_FIRST,
        now,
        rows: Array.from({ length: 12 }, (_, i) => 11 - i).flatMap((back) =>
          hourly(
            "APPLE_HEALTH",
            shiftDateKey(today, -back),
            zone,
            Array(back === 0 ? 10 : 24).fill(steps(back)),
          ),
        ),
      });
      const expected = Array.from({ length: 8 }, (_, i) => 7 - i).map(
        (back) => ({
          day: shiftDateKey(today, -back),
          value: (back === 0 ? 10 : 24) * steps(back),
        }),
      );

      const report = await collectDoctorReportData(
        user.id,
        normaliseDateRange({ days: 7 }, now, zone),
        selectionFromLeaves(["ACTIVITY_STEPS"]),
      );
      expect
        .soft(
          report.measurements.ACTIVITY_STEPS?.map((row) => ({
            day: userDayKey(new Date(row.measuredAt), zone),
            value: row.value,
          })),
          "doctor report",
        )
        .toEqual(expected);

      // A single reading keeps the window it had, to the minute.
      await prisma.measurement.createMany({
        data: [1, -1].map((hours) => ({
          userId: user.id,
          type: "WEIGHT" as const,
          unit: "kg",
          value: 80 + hours,
          source: "MANUAL" as const,
          measuredAt: new Date(now.getTime() - (7 * 24 + hours) * HOUR),
        })),
      });
      const rows = await readSnapshotMeasurementRows(
        user.id,
        ["ACTIVITY_STEPS", "WEIGHT"],
        new Date(now.getTime() - 7 * 24 * HOUR),
        { priorityJson: user.sourcePriorityJson, timeZone: zone },
      );
      expect
        .soft(
          rows
            .filter((row) => row.type === "ACTIVITY_STEPS")
            .map((row) => ({
              day: userDayKey(row.measuredAt, zone),
              value: row.value,
            })),
          "coach",
        )
        .toEqual(expected);
      expect
        .soft(
          rows.filter((row) => row.type === "WEIGHT").map((row) => row.value),
          "coach weight",
        )
        .toEqual([79]);
    },
  );

  it("keeps a journey's edge days whole on the day page", async () => {
    const zone = "Europe/Berlin";
    const there = "America/New_York";
    const user = await seed({
      zone,
      order: PHONE_FIRST,
      now: new Date("2026-12-24T12:00:00.000Z"),
      rows: ["2026-12-20", "2026-12-21", "2026-12-22"].flatMap((day, i) =>
        hourly("APPLE_HEALTH", day, there, Array(24).fill(100 + i)).map(
          (row) => ({ ...row, zone: there }),
        ),
      ),
    });
    const read = async (from: Date) =>
      Object.fromEntries(
        (
          await readLocalDailyStats({
            userId: user.id,
            types: ["ACTIVITY_STEPS"],
            from,
            to: startOfLocalDayKey("2026-12-22", zone),
            tz: zone,
            priorityJson: user.sourcePriorityJson,
          })
        ).get("ACTIVITY_STEPS") ?? [],
      );
    expect(await read(startOfLocalDayKey("2026-12-21", zone))).toEqual({
      "2026-12-21": 24 * 101,
    });
    // An edge inside a day is a limit on looking back: nothing before it.
    const noon = new Date(
      startOfLocalDayKey("2026-12-21", zone).getTime() + 12 * HOUR,
    );
    expect(await read(noon)).toEqual({ "2026-12-21": 18 * 101 });
  });
});

/** A range of whole days, read after a journey or a move. */
describe("the edges of a chosen range", () => {
  it.each([
    ["Europe/Berlin", "America/New_York"],
    ["America/New_York", "Europe/Berlin"],
    ["Asia/Tokyo", "America/New_York"],
    ["Europe/Berlin", "Asia/Tokyo"],
  ])("%s, readings from %s", async (zone, there) => {
    const day = (n: number) => `2026-12-${n}`;
    const user = await seed({
      zone,
      order: PHONE_FIRST,
      now: new Date("2026-12-27T18:00:00.000Z"),
      rows: [18, 19, 20, 21, 22, 23, 24].flatMap((n) =>
        hourly("APPLE_HEALTH", day(n), there, Array(24).fill(n)).map((row) => ({
          ...row,
          zone: there,
        })),
      ),
    });
    const whole = (...days: number[]) =>
      days.map((n) => ({ day: day(n), value: 24 * n }));
    const byDay = (
      rows: ReadonlyArray<{ measuredAt: string; value: number }>,
    ) =>
      rows.map((row) => ({
        day: userDayKey(new Date(row.measuredAt), zone),
        value: row.value,
      }));

    const report = await collectDoctorReportData(
      user.id,
      normaliseDateRange(
        {
          startDate: startOfLocalDayKey(day(20), zone).toISOString(),
          endDate: new Date(
            startOfLocalDayKey(day(23), zone).getTime() - 1,
          ).toISOString(),
        },
        undefined,
        zone,
      ),
      selectionFromLeaves(["ACTIVITY_STEPS"]),
    );
    expect
      .soft(byDay(report.measurements.ACTIVITY_STEPS ?? []), "doctor report")
      .toEqual(whole(20, 21, 22));
    expect.soft(report.stats.ACTIVITY_STEPS?.avg, "report mean").toBe(24 * 21);

    const chart = await readDailySeries({
      userId: user.id,
      type: "ACTIVITY_STEPS",
      from: startOfLocalDayKey(day(20), zone),
      to: new Date(),
      priorityJson: user.sourcePriorityJson,
      timeZone: zone,
    });
    expect.soft(byDay(chart), "chart").toEqual(whole(20, 21, 22, 23, 24));
  });

  it("leaves the type out when its only reading is of the day before", async () => {
    const zone = "Europe/Berlin";
    const user = await seed({
      zone,
      order: PHONE_FIRST,
      now: new Date("2026-12-27T18:00:00.000Z"),
      rows: [
        {
          source: "APPLE_HEALTH",
          // 02:00 on the 20th in Berlin, 20:00 on the 19th in New York.
          at: new Date("2026-12-20T01:00:00.000Z"),
          value: 900,
          zone: "America/New_York",
        },
      ],
    });
    const report = await collectDoctorReportData(
      user.id,
      normaliseDateRange(
        {
          startDate: startOfLocalDayKey("2026-12-20", zone).toISOString(),
          endDate: new Date(
            startOfLocalDayKey("2026-12-24", zone).getTime() - 1,
          ).toISOString(),
        },
        undefined,
        zone,
      ),
      selectionFromLeaves(["ACTIVITY_STEPS"]),
    );
    expect(report.measurements).not.toHaveProperty("ACTIVITY_STEPS");
    expect(report.stats).not.toHaveProperty("ACTIVITY_STEPS");
  });
});

/**
 * The month a year ago: the tile's figure and the briefing's are one read of
 * the same thirty days, `[today - 395, today - 365)`.
 */
describe("the same month last year", () => {
  const today = "2026-12-24";
  // No two days alike, so a window one day off gives another mean.
  const steps = (back: number) => 4_000 + (back % 7) * 311 + back;

  it.each([
    ["Europe/Berlin", undefined],
    ["America/New_York", undefined],
    ["Asia/Tokyo", undefined],
    ["Europe/Berlin", "America/New_York"],
    ["America/New_York", "Asia/Tokyo"],
  ])("%s, readings from %s", async (zone, there) => {
    const own = there !== undefined;
    const rows: Reading[] = [];
    for (let back = 400; back >= 360; back--) {
      const day = shiftDateKey(today, -back);
      rows.push(phone(day, there ?? zone, steps(back), own));
      rows.push(watch(day, there ?? zone, 2 * steps(back), own));
    }
    rows.push(phone(today, zone, 500));
    const scenario: Scenario = {
      zone,
      order: PHONE_FIRST,
      now: afternoon(zone),
      rows,
    };
    const user = await seed(scenario);
    const month = expectedDays(rows, PHONE_FIRST, zone).filter(
      ({ day }) =>
        day >= shiftDateKey(today, -395) && day < shiftDateKey(today, -365),
    );
    expect(month).toHaveLength(30);
    const expected = meanOf(month.map(({ value }) => value))!;

    const slice = await computeSummariesSlice(user.id);
    expect
      .soft(slice.summaries.ACTIVITY_STEPS.avg30LastYear, "tile")
      .toBeCloseTo(expected, 2);
    const briefing = await canonicalWindowAverage(user.id, "ACTIVITY_STEPS", {
      gt: new Date(scenario.now.getTime() - 395 * 24 * HOUR),
      lte: new Date(scenario.now.getTime() - 365 * 24 * HOUR),
    });
    expect.soft(briefing, "briefing").toBeCloseTo(expected, 6);
  });
});
