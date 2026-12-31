/**
 * The person's own metrics outside their page: in the day view, the index of
 * days, the timeline and the doctor's report, against Postgres and through
 * the routes.
 *
 * Their own routes read under the readings section of a grant, so nobody
 * sees one here who cannot open it there. All data invented.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { GET as getDay } from "@/app/api/day/[date]/route";
import { GET as getIndex } from "@/app/api/day/index/route";
import { GET as getTimeline } from "@/app/api/timeline/route";
import type { User } from "@/generated/prisma/client";
import { UNBOUNDED_REACH } from "@/lib/ai/coach/history-reach";
import { readDayForTool } from "@/lib/ai/coach/tools/day-read";
import type {
  DayIndexResponse,
  DayResponse,
  TimelineResponse,
} from "@/lib/day/contract";
import { collectDoctorReportData } from "@/lib/doctor-report-data";
import { selectionFromLeaves } from "@/lib/report-selection/selection";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeGrant, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const DAY = "2026-11-10";

async function metric(
  user: Pick<User, "id">,
  name: string,
  entries: Array<{ at: string; value: number; unit?: string; gone?: boolean }>,
  gone = false,
): Promise<string> {
  const now = new Date();
  const row = await prisma.customMetric.create({
    data: {
      userId: user.id,
      name,
      unit: "kg",
      decimals: 1,
      deletedAt: gone ? now : null,
      entries: {
        create: entries.map((entry) => ({
          userId: user.id,
          value: entry.value,
          unit: entry.unit ?? "kg",
          measuredAt: new Date(entry.at),
          deletedAt: entry.gone ? now : null,
        })),
      },
    },
  });
  return row.id;
}

async function record(): Promise<{ owner: User; grip: string; gone: string }> {
  const owner = await makeUser({
    timezone: "Europe/Berlin",
    modulePreferencesJson: { timeline: true },
  });
  const grip = await metric(owner, "Grip strength", [
    { at: `${DAY}T07:00:00.000Z`, value: 40 },
    { at: `${DAY}T17:00:00.000Z`, value: 43 },
    // 00:30 the next day in Berlin.
    { at: `${DAY}T23:30:00.000Z`, value: 50 },
    // Deleted, and written while the metric was still kept in pounds.
    { at: `${DAY}T09:00:00.000Z`, value: 1, gone: true },
    { at: `${DAY}T10:00:00.000Z`, value: 90, unit: "lb" },
  ]);
  const gone = await metric(
    owner,
    "Deleted metric",
    [{ at: `${DAY}T08:00:00.000Z`, value: 5 }],
    true,
  );
  return { owner, grip, gone };
}

async function day(auth: RouteAuth, date = DAY) {
  const res = await callRoute<DayResponse>(getDay, {
    method: "GET",
    route: "/api/day/{date}",
    params: { date },
    auth,
  });
  expect(res.status).toBe(200);
  return res.data;
}

async function timeline(auth: RouteAuth, values: string) {
  const res = await callRoute<TimelineResponse>(getTimeline, {
    method: "GET",
    route: "/api/timeline",
    auth,
    query: { zoom: "range", from: "2026-11-01", to: "2026-11-30", values },
  });
  expect(res.status).toBe(200);
  return res.data;
}

async function indexed(auth: RouteAuth) {
  const res = await callRoute<DayIndexResponse>(getIndex, {
    method: "GET",
    route: "/api/day/index",
    auth,
    query: { from: "2026-11-01", to: "2026-11-30" },
  });
  expect(res.status).toBe(200);
  return res.data.days;
}

beforeEach(async () => {
  await truncateAllTables(prisma);
});

describe("own metrics on their day", () => {
  it("shows the day's mean with its entries, and marks the days", async () => {
    const { owner, grip } = await record();
    const auth = await makeSession(owner);
    expect((await day(auth)).customMetrics).toEqual([
      {
        metricId: grip,
        name: "Grip strength",
        unit: "kg",
        decimals: 1,
        value: 41.5,
        count: 2,
        band: null,
      },
    ]);
    expect((await day(auth, "2026-11-11")).customMetrics).toMatchObject([
      { value: 50, count: 1 },
    ]);
    expect(await day(auth, "2026-11-12")).not.toHaveProperty("customMetrics");
    expect(await indexed(auth)).toEqual({
      "2026-11-10": ["values"],
      "2026-11-11": ["values"],
    });
  });

  it("carries the usual range of the 30 days before, by local day", async () => {
    const owner = await makeUser({ timezone: "Europe/Berlin" });
    const at = (n: number, time = "08:00") =>
      `2026-11-${String(n).padStart(2, "0")}T${time}:00.000Z`;
    const week = [1, 2, 3, 4, 5, 6].map((n) => ({ at: at(n), value: n % 2 }));
    await metric(owner, "Coffee", [
      // Outside the 30 days, and a second unit: neither counts.
      { at: "2026-10-01T08:00:00.000Z", value: 500 },
      { at: at(8), value: 900, unit: "lb" },
      ...week,
      { at: at(10), value: 2 },
      { at: at(11), value: 2 },
    ]);
    const auth = await makeSession(owner);
    const band = async (date: string) =>
      (await day(auth, date)).customMetrics?.[0]?.band;
    // Six days before the 10th are too few, seven before the 11th are enough.
    expect(await band(DAY)).toBeNull();
    const range = await band("2026-11-11");
    expect(range).toMatchObject({ lo: 0, n: 7 });
    expect(range!.hi).toBeGreaterThan(1);
    expect(range!.hi).toBeLessThan(10);
  });

  it("keeps them out of the day a model reads", async () => {
    const { owner } = await record();
    expect(
      await readDayForTool({
        userId: owner.id,
        date: DAY,
        reach: UNBOUNDED_REACH,
        now: new Date("2026-11-20T12:00:00.000Z"),
      }),
    ).toEqual({ present: false, reason: "no_data" });
  });
});

describe("own metrics on the timeline", () => {
  it("offers each with an entry and draws the chosen one", async () => {
    const { owner, grip, gone } = await record();
    await metric(owner, "Never logged", []);
    const auth = await makeSession(owner);
    const read = await timeline(auth, `metric:${grip},metric:${gone}`);
    expect(read.availableCustomMetrics.map((m) => m.name)).toEqual([
      "Grip strength",
    ]);
    expect(read.customMetricSeries).toHaveLength(1);
    const [line] = read.customMetricSeries;
    expect(line).toMatchObject({ key: `metric:${grip}`, unit: "kg" });
    // Whatever the bucket, the mean is that of the entries, not of the days.
    const count = line.points.reduce((n, p) => n + p.count, 0);
    const sum = line.points.reduce((n, p) => n + p.mean * p.count, 0);
    expect(count).toBe(3);
    expect(sum / count).toBeCloseTo((40 + 43 + 50) / 3);
  });

  it("finds nothing for another record's metric", async () => {
    const { grip } = await record();
    const stranger = await makeSession(
      await makeUser({ modulePreferencesJson: { timeline: true } }),
    );
    const read = await timeline(stranger, `metric:${grip}`);
    expect(read.customMetricSeries).toEqual([]);
    expect(read.availableCustomMetrics).toEqual([]);
  });
});

describe("own metrics in a shared record", () => {
  it("come with the readings and not without them", async () => {
    const { owner, grip } = await record();
    const as = async (scopeJson?: string[]) => {
      const delegate = await makeUser();
      await makeGrant(owner, delegate, {
        access: "READ",
        ...(scopeJson ? { scopeJson } : {}),
      });
      const auth = await makeSession(delegate);
      await switchSessionTo(auth.sessionId, owner.id);
      return auth;
    };
    for (const auth of [await as(), await as(["measurements"])]) {
      expect((await day(auth)).customMetrics).toHaveLength(1);
    }
    const whole = await as();
    expect(
      (await timeline(whole, `metric:${grip}`)).customMetricSeries,
    ).toHaveLength(1);
    // Labs alone do not open the day view at all.
    const labs = await as(["labs"]);
    const refused = await callRoute(getDay, {
      method: "GET",
      route: "/api/day/{date}",
      params: { date: DAY },
      auth: labs,
    });
    expect(refused.status).toBe(403);
  });
});

describe("own metrics in the report", () => {
  const reportOf = (owner: User, leaves: string[]) =>
    collectDoctorReportData(
      owner.id,
      {
        start: new Date("2026-11-01T00:00:00.000Z"),
        end: new Date("2026-11-30T00:00:00.000Z"),
        days: 29,
      },
      selectionFromLeaves(leaves as never),
    );

  it("lists the period's figures once chosen", async () => {
    const { owner } = await record();
    expect((await reportOf(owner, ["CUSTOM_METRICS"])).customMetrics).toEqual([
      {
        name: "Grip strength",
        unit: "kg",
        decimals: 1,
        count: 3,
        latest: 50,
        latestAt: `${DAY}T23:30:00.000Z`,
        avg: (40 + 43 + 50) / 3,
        min: 40,
        max: 50,
      },
    ]);
    expect((await reportOf(owner, ["WEIGHT"])).customMetrics).toBeFalsy();
  });
});
