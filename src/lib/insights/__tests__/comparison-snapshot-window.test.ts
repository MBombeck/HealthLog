/**
 * v1.20.1 — the comparison-snapshot builder must bound its per-type
 * measurement read instead of scanning a user's entire history: it computes
 * the two means it reads (avg30 and one baseline mean) in the database over
 * the exact windows.
 *
 * These tests pin:
 *   - non-sleep types compute via `canonicalWindowAverage`, never a raw row
 *     read nor an aggregate over every source, over the exact half-open
 *     windows summarize() uses,
 *   - SLEEP_DURATION stays on the raw ~400-day findMany path (per-night
 *     reconstruction cannot be a bare SQL AVG),
 *   - OUTPUT-EQUIVALENCE: with one source the path produces byte-identical
 *     currentAvg / baselineAvg / delta / deltaPercent to
 *     raw-findMany-then-summarize(), for a fixture dataset.
 * Which source a day keeps is the database's work:
 * `tests/integration/point-value-source-ladder.test.ts`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

import { Prisma } from "@/generated/prisma/client";
import { summarize, type DataPoint } from "@/lib/analytics/trends";

const findUnique = vi.fn();
const measurementFindMany = vi.fn();
const measurementAggregate = vi.fn();
const queryRaw = vi.fn();

vi.mock("@/lib/db", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => findUnique(...a),
    },
    measurement: {
      findMany: (...a: unknown[]) => measurementFindMany(...a),
      aggregate: (...a: unknown[]) => measurementAggregate(...a),
    },
    $queryRaw: (...a: unknown[]) => queryRaw(...a),
  },
}));
// SLEEP_DURATION branch helpers — most tests never exercise the sleep
// reconstruction maths, but the builder imports these unconditionally.
vi.mock("@/lib/tz/resolver", () => ({
  resolveUserTimezone: vi.fn(async () => "Europe/Berlin"),
}));
vi.mock("@/lib/rollups/measurement-read", () => ({
  loadUserSourcePriority: vi.fn(async () => []),
}));

// Steps are averaged over day totals, read by their own reader.
const readDailyTotals = vi.fn();
vi.mock("@/lib/analytics/period-values", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/analytics/period-values")>()),
  readDailyTotals: (...a: unknown[]) => readDailyTotals(...a),
}));

import { shiftDateKey, userDayKey } from "@/lib/tz/format";

import { buildComparisonSnapshotForUser } from "../comprehensive-generate";

const DAY = 86_400_000;

/**
 * Faithful in-memory stand-in for Postgres `AVG(value)` over a measured-at
 * window: same half-open bounds Prisma would translate, same sum/count as the
 * DB. Returns null on an empty slice (matching `_avg.value === null`).
 */
function avgWindow(
  rows: { measuredAt: Date; value: number }[],
  bounds: { gt?: Date; gte?: Date; lte?: Date; lt?: Date },
): number | null {
  const slice = rows.filter((r) => {
    const t = r.measuredAt.getTime();
    if (bounds.gt && !(t > bounds.gt.getTime())) return false;
    if (bounds.gte && !(t >= bounds.gte.getTime())) return false;
    if (bounds.lte && !(t <= bounds.lte.getTime())) return false;
    if (bounds.lt && !(t < bounds.lt.getTime())) return false;
    return true;
  });
  if (slice.length === 0) return null;
  return slice.reduce((s, r) => s + r.value, 0) / slice.length;
}

/** The type and window one window-average statement binds. */
function windowOf(call: unknown[]): {
  type: string;
  gt: Date;
  lte?: Date;
} {
  const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
  const bound = Prisma.sql(strings, ...(values as string[])).values;
  // The whole-day bounds of the source pick come first, then the window.
  const dates = bound.filter((v): v is Date => v instanceof Date);
  const [gt, lte] = dates.slice(dates.length / 2);
  return { type: String(bound[1]), gt, lte };
}

const windows = () => queryRaw.mock.calls.map(windowOf);

/** Answer each window-average statement from `mean`. */
function answerWindows(
  mean: (w: ReturnType<typeof windowOf>) => number | null,
) {
  queryRaw.mockImplementation(async (...call: unknown[]) => {
    const value = mean(windowOf(call));
    return value === null ? [] : [{ mean: value }];
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  // Comparison toggle ON → the builder runs its per-type reads. The baseline
  // value drives which prior-period mean the snapshot reports.
  findUnique.mockResolvedValue({
    dashboardWidgetsJson: {
      version: 1,
      widgets: [],
      comparisonBaseline: "lastYear",
    },
  });
  // No sleep rows by default; the raw findMany path only serves SLEEP_DURATION.
  measurementFindMany.mockResolvedValue([]);
  readDailyTotals.mockResolvedValue([]);
  // No measurements by default; individual tests override per call.
  answerWindows(() => null);
});

describe("buildComparisonSnapshotForUser — windows", () => {
  it("computes non-sleep means in the database with the exact half-open windows", async () => {
    findUnique.mockResolvedValue({
      dashboardWidgetsJson: {
        version: 1,
        widgets: [],
        comparisonBaseline: "lastMonth",
      },
    });
    const before = Date.now();
    await buildComparisonSnapshotForUser("u1");
    const after = Date.now();

    // An aggregate over every source blends a second device in.
    expect(measurementAggregate).not.toHaveBeenCalled();
    const current = windows().filter((w) => !w.lte);
    const baseline = windows().filter((w) => w.lte);
    // current window: measuredAt > now - 30d (no upper bound).
    for (const w of current) {
      expect(w.gt.getTime()).toBeGreaterThanOrEqual(before - 30 * DAY);
      expect(w.gt.getTime()).toBeLessThanOrEqual(after - 30 * DAY);
    }
    // lastMonth baseline window: (now - 60d, now - 30d].
    for (const w of baseline) {
      expect(w.gt.getTime()).toBeGreaterThanOrEqual(before - 60 * DAY);
      expect(w.gt.getTime()).toBeLessThanOrEqual(after - 60 * DAY);
      expect(w.lte!.getTime()).toBeGreaterThanOrEqual(before - 30 * DAY);
      expect(w.lte!.getTime()).toBeLessThanOrEqual(after - 30 * DAY);
    }
    // Five types measured in readings, one read per window.
    expect(new Set(current.map((w) => w.type)).size).toBe(5);
    expect(current).toHaveLength(5);
    expect(baseline).toHaveLength(5);
    // Steps over the same windows in whole days, today still running left out.
    const back = (days: number) =>
      shiftDateKey(userDayKey(new Date(), "Europe/Berlin"), -days);
    expect(
      readDailyTotals.mock.calls.map(([, type, from, to]) => [type, from, to]),
    ).toEqual([
      ["ACTIVITY_STEPS", back(30), back(1)],
      ["ACTIVITY_STEPS", back(60), back(31)],
    ]);
  });

  it("reads SLEEP_DURATION through the raw ~400-day findMany, never aggregate", async () => {
    await buildComparisonSnapshotForUser("u1");
    // Exactly one findMany — the SLEEP_DURATION branch — and it carries a
    // ~400-day measuredAt.gte floor.
    expect(measurementFindMany).toHaveBeenCalledTimes(1);
    const now = Date.now();
    const where = (
      measurementFindMany.mock.calls[0][0] as {
        where: { type: string; measuredAt: { gte: Date } };
      }
    ).where;
    expect(where.type).toBe("SLEEP_DURATION");
    const ageDays = (now - where.measuredAt.gte.getTime()) / DAY;
    expect(ageDays).toBeGreaterThanOrEqual(395);
  });

  it("baseline=lastYear uses the [365, 395)-day window (measuredAt > now-395d && <= now-365d)", async () => {
    const before = Date.now();
    await buildComparisonSnapshotForUser("u1"); // default baseline = lastYear
    const after = Date.now();
    const baseline = windows().filter((w) => w.lte);
    expect(baseline).toHaveLength(5);
    for (const w of baseline) {
      expect(w.gt.getTime()).toBeGreaterThanOrEqual(before - 395 * DAY);
      expect(w.gt.getTime()).toBeLessThanOrEqual(after - 395 * DAY);
      expect(w.lte!.getTime()).toBeGreaterThanOrEqual(before - 365 * DAY);
      expect(w.lte!.getTime()).toBeLessThanOrEqual(after - 365 * DAY);
    }
  });
});

describe("buildComparisonSnapshotForUser — pulse", () => {
  // A pulse window average is the mean of its days, each the mean of its
  // hours' means, so a workout's dense readings do not decide the delta.
  it("reads pulse through the day-weighted query, never the reading AVG", async () => {
    answerWindows((w) => (w.type === "PULSE" ? (w.lte ? 60 : 64) : null));
    const snapshot = await buildComparisonSnapshotForUser("u1");
    for (const [strings, ...values] of queryRaw.mock.calls) {
      expect(Prisma.sql(strings, ...values).sql).toContain("day_weight");
    }
    const pulse = snapshot!.metrics.find((m) => m.type === "pulse");
    expect(pulse).toMatchObject({
      unit: "bpm",
      currentAvg: 64,
      baselineAvg: 60,
    });
  });
});

describe("buildComparisonSnapshotForUser — output-equivalence to the raw-average path", () => {
  it("emits identical metrics to findMany-then-summarize() for a fixture (lastMonth)", async () => {
    findUnique.mockResolvedValue({
      dashboardWidgetsJson: {
        version: 1,
        widgets: [],
        comparisonBaseline: "lastMonth",
      },
    });
    const now = Date.now();
    // A WEIGHT fixture with several rows spread across the current [0,30),
    // lastMonth [30,60), and out-of-window regions — the kind of skew where a
    // wrong window boundary or rounding step would diverge.
    const weightRows: { measuredAt: Date; value: number }[] = [
      { measuredAt: new Date(now - 2 * DAY), value: 80.4 },
      { measuredAt: new Date(now - 9 * DAY), value: 81.1 },
      { measuredAt: new Date(now - 21 * DAY), value: 79.9 },
      { measuredAt: new Date(now - 33 * DAY), value: 84.2 },
      { measuredAt: new Date(now - 48 * DAY), value: 83.3 },
      { measuredAt: new Date(now - 59 * DAY), value: 85.0 },
      // out-of-window (older than lastMonth) — must not influence either mean.
      { measuredAt: new Date(now - 120 * DAY), value: 99.0 },
    ];

    // The mock is the "database": it averages the fixture rows of the window
    // the statement binds.
    answerWindows((w) =>
      w.type === "WEIGHT" ? avgWindow(weightRows, w) : null,
    );

    const snapshot = await buildComparisonSnapshotForUser("u1");
    const weight = snapshot!.metrics.find((m) => m.type === "weight");
    expect(weight).toBeDefined();

    // Reference: the PREVIOUS implementation — read the whole 400-day window
    // then summarize() in JS.
    const points: DataPoint[] = weightRows
      .filter((r) => r.measuredAt.getTime() >= now - 400 * DAY)
      .map((r) => ({ date: r.measuredAt, value: r.value }));
    const summary = summarize(points);
    const expectedCurrent = summary.avg30 ?? null;
    const expectedBaseline = summary.avg30LastMonth ?? null;
    const expectedDelta =
      expectedCurrent !== null && expectedBaseline !== null
        ? Math.round((expectedCurrent - expectedBaseline) * 100) / 100
        : null;
    const expectedDeltaPercent =
      expectedDelta !== null &&
      expectedBaseline !== null &&
      expectedBaseline !== 0
        ? Math.round((expectedDelta / Math.abs(expectedBaseline)) * 100 * 10) /
          10
        : null;

    expect(weight!.currentAvg).toBe(expectedCurrent);
    expect(weight!.baselineAvg).toBe(expectedBaseline);
    expect(weight!.delta).toBe(expectedDelta);
    expect(weight!.deltaPercent).toBe(expectedDeltaPercent);
  });

  it("drops a metric with no data in either window (parity with the old filter)", async () => {
    // The default answer is empty for every window → every non-sleep
    // metric is null/null and filtered out; sleep has no rows too.
    const snapshot = await buildComparisonSnapshotForUser("u1");
    expect(snapshot).not.toBeNull();
    expect(snapshot!.metrics).toEqual([]);
  });

  it("returns null without reading measurements when the comparison toggle is off", async () => {
    findUnique.mockResolvedValue({
      dashboardWidgetsJson: {
        version: 1,
        widgets: [],
        comparisonBaseline: "none",
      },
    });
    const snapshot = await buildComparisonSnapshotForUser("u1");
    expect(snapshot).toBeNull();
    expect(queryRaw).not.toHaveBeenCalled();
    expect(measurementFindMany).not.toHaveBeenCalled();
  });

  it("states weight in the reader's mass unit and labels sleep in minutes", async () => {
    findUnique.mockResolvedValue({
      dashboardWidgetsJson: {
        version: 1,
        widgets: [],
        comparisonBaseline: "lastMonth",
      },
      unitPreference: "imperial",
    });
    answerWindows((w) => (w.type === "WEIGHT" ? (w.lte ? 82 : 80) : null));
    // Seven-hour nights, stored in minutes. Each at midday UTC of its own
    // calendar day: `now - n * DAY` keeps the wall-clock hour only between
    // two clock changes, and run late in the evening across one, two of the
    // readings fell into the same night.
    const today = new Date();
    measurementFindMany.mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({
        measuredAt: new Date(
          Date.UTC(
            today.getUTCFullYear(),
            today.getUTCMonth(),
            today.getUTCDate() - (i + 2),
            12,
          ),
        ),
        value: 420,
        sleepStage: null,
        source: "APPLE_HEALTH",
        deviceType: null,
      })),
    );
    const snapshot = await buildComparisonSnapshotForUser("u1");
    const sleep = snapshot!.metrics.find((m) => m.type === "sleep");
    expect(sleep).toMatchObject({ unit: "min", currentAvg: 420 });
    const weight = snapshot!.metrics.find((m) => m.type === "weight");
    expect(weight).toMatchObject({
      unit: "lb",
      currentAvg: 176.4,
      baselineAvg: 180.8,
      delta: -4.4,
      deltaPercent: -2.4,
    });
  });
});
