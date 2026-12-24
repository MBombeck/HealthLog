/**
 * #2138: the warm night is one rule for the dashboard chip and for the Coach
 * and MCP count, against real Postgres and sealed day locations:
 *
 *   - at a place where every night is tropical, the overview's newest day is
 *     not flagged when it is an ordinary night there, and the Coach counts
 *     only the nights the same rule flags;
 *   - back home after such a trip, a 21 °C night is flagged by both, because
 *     each place is judged against its own nights;
 *   - the day view's weather of a day says the same as the overview;
 *   - over two years, the season a year and two years back is read and both
 *     ends still agree with the rule over the whole series;
 *   - the overview reads the ranges the rule needs, not the whole history:
 *     one bounded statement, whatever the length of the history.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET as getDayRoute } from "@/app/api/day/[date]/route";
import { GET as getOverview } from "@/app/api/environment/route";
import { NextRequest } from "next/server";
import { readEnvironmentForTool } from "@/lib/ai/coach/tools/environment-read";
import { UNBOUNDED_REACH } from "@/lib/ai/coach/history-reach";
import { prisma } from "@/lib/db";
import { sealLocation } from "@/lib/environment/location-cipher";
import { hotNightDates } from "@/lib/environment/day-flags";
import { cookieJar, headerJar } from "./mock-next-headers";
import { countStatements } from "./query-counter";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("next/headers", async () => {
  const { cookieJar, headerJar } = await import("./mock-next-headers");
  return {
    headers: vi.fn(async () => ({
      get: (name: string) => headerJar.get(name.toLowerCase()) ?? null,
    })),
    cookies: vi.fn(async () => ({
      get: (name: string) => {
        const value = cookieJar.get(name);
        return value ? { name, value } : undefined;
      },
      set: (name: string, value: string) => cookieJar.set(name, value),
      delete: (name: string) => cookieJar.delete(name),
    })),
  };
});

const OWNER = "env-hot-night-owner";
const HOME = { lat: 51.5, lon: 7.2, label: "Home" };
const AWAY = { lat: 18.5, lon: -66.1, label: "Away" };

function dateAt(start: string, offset: number): string {
  return new Date(Date.parse(`${start}T00:00:00Z`) + offset * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

async function seedNights(
  start: string,
  place: typeof HOME,
  mins: readonly number[],
  source: "HOME" | "TRAVEL",
) {
  await getPrismaClient().environmentContext.createMany({
    data: mins.map((tempMin, i) => ({
      userId: OWNER,
      date: dateAt(start, i),
      source,
      locationEncrypted: sealLocation(place),
      tempMin,
      tempMax: tempMin + 8,
    })),
  });
}

/** A tropical wobble: never below 22 °C. */
function tropical(count: number): number[] {
  return Array.from(
    { length: count },
    (_, i) => Math.round((23.5 + 1.5 * Math.sin(i * 0.9)) * 10) / 10,
  );
}

async function overviewHotNight(): Promise<boolean | undefined> {
  const res = await getOverview();
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    data: { latestDay: { hotNight: boolean } | null };
  };
  return body.data.latestDay?.hotNight;
}

async function dayHotNight(date: string): Promise<boolean | undefined> {
  const res = await getDayRoute(
    new NextRequest(`http://localhost/api/day/${date}`),
    { params: Promise.resolve({ date }) },
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    data: { weather?: { flags: { hotNight: boolean } } };
  };
  return body.data.weather?.flags.hotNight;
}

async function coachHotNights(
  now: string,
): Promise<{ count: number; firstDate: string }> {
  const result = await readEnvironmentForTool({
    userId: OWNER,
    window: "allTime",
    reach: UNBOUNDED_REACH,
    now: new Date(`${now}T12:00:00Z`),
  });
  if (!result.present) throw new Error(`expected data: ${result.reason}`);
  return {
    count: result.data.summary.hotNights,
    firstDate: result.data.coverage.firstDate,
  };
}

beforeEach(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  await prisma.user.create({
    data: {
      id: OWNER,
      username: OWNER,
      email: `${OWNER}@example.test`,
      timezone: "Europe/Berlin",
    },
  });
  const session = await prisma.session.create({
    data: {
      userId: OWNER,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      mfaVerifiedAt: new Date(),
    },
  });
  cookieJar.set("healthlog_session", session.id);
});

describe("warm night, overview and Coach by one rule", () => {
  it("flags a tropical place rarely, and both ends agree", async () => {
    // Over two years, so both seasons a year and two years back are read.
    const mins = tropical(800);
    await seedNights("2024-09-01", AWAY, mins, "TRAVEL");
    const expected = hotNightDates(
      mins.map((tempMin, i) => ({
        date: dateAt("2024-09-01", i),
        place: "away",
        tempMin,
      })),
    );
    const last = dateAt("2024-09-01", 799);

    // The old absolute rule flagged all 800.
    expect(expected.size).toBeLessThan(800 * 0.2);
    // The Coach's window may start later than the series; within it, the
    // same nights.
    const coach = await coachHotNights(last);
    expect(coach.count).toBe(
      [...expected].filter((date) => date >= coach.firstDate).length,
    );
    expect(await overviewHotNight()).toBe(expected.has(last));
    expect(await dayHotNight(last)).toBe(expected.has(last));
    // A tropical night the absolute rule would flag and this one does not.
    const ordinary = mins
      .map((_, i) => dateAt("2025-09-01", i))
      .find((date, i) => i >= 380 && !expected.has(date));
    expect(ordinary).toBeDefined();
    expect(await dayHotNight(ordinary as string)).toBe(false);
  });

  it("judges the night back home against home's own nights", async () => {
    const home = Array.from({ length: 60 }, (_, i) => 14 + (i % 5));
    await seedNights("2026-07-01", HOME, home, "HOME");
    await seedNights("2026-08-30", AWAY, tropical(30), "TRAVEL");
    await seedNights("2026-09-29", HOME, [21], "HOME");

    expect(await overviewHotNight()).toBe(true);
    expect(await dayHotNight("2026-09-29")).toBe(true);
    // The night back home only: the away nights have no cooler night there
    // to compare with, so none of them is flagged.
    expect((await coachHotNights("2026-09-29")).count).toBe(1);
  });

  it("reads one bounded year for the overview, however long the history", async () => {
    // Three years of nights, the newest at 21 °C: a night below 20 °C is
    // decided without its reference (next test), so only a warm one reads.
    const mins = Array.from({ length: 1095 }, (_, i) =>
      i === 1094 ? 21 : 10 + (i % 9),
    );
    await seedNights("2023-12-01", HOME, mins, "HOME");

    const findMany = vi.spyOn(prisma.environmentContext, "findMany");
    const started = performance.now();
    const measured = await countStatements(() => overviewHotNight());
    const elapsed = performance.now() - started;

    // One statement for the verdict (the counter keeps a statement's head).
    const reads = measured.statements.filter((sql) =>
      /^SELECT "public"\."environment_contexts"\."id", "public"\."environment_contexts"\."date", "public"\."environment_contexts"\."temp_min"/.test(
        sql,
      ),
    );
    expect(reads, measured.statements.join("\n")).toHaveLength(1);
    // A lower date bound and a row limit, and a year of rows, not three.
    const call = findMany.mock.calls.findIndex(
      ([args]) =>
        (args as { select?: { locationEncrypted?: boolean } } | undefined)
          ?.select?.locationEncrypted === true,
    );
    expect(call).toBeGreaterThanOrEqual(0);
    const args = findMany.mock.calls[call][0] as {
      where: { OR?: Array<{ date: { gte?: string; lte?: string } }> };
      take?: number;
    };
    // The stand-in year with the night, and the season two years back.
    expect(args.where.OR).toHaveLength(2);
    for (const range of args.where.OR ?? []) {
      expect(range.date.gte).toBeDefined();
      expect(range.date.lte).toBeDefined();
    }
    expect(args.take).toBeLessThanOrEqual(412);
    const rows = (await findMany.mock.results[call].value) as unknown[];
    expect(rows.length).toBeLessThanOrEqual(412);
    findMany.mockRestore();
    // Opening about 410 sealed locations, not 1 095; generous for CI.
    expect(elapsed).toBeLessThan(2_000);
  });

  it("reads no reference for a night below 20 °C", async () => {
    const mins = Array.from({ length: 400 }, (_, i) => 10 + (i % 9));
    await seedNights("2025-11-01", HOME, mins, "HOME");
    const last = dateAt("2025-11-01", 399);

    const measured = await countStatements(async () => {
      expect(await overviewHotNight()).toBe(false);
      expect(await dayHotNight(last)).toBe(false);
    });
    const reads = measured.statements.filter((sql) =>
      /^SELECT "public"\."environment_contexts"\."id", "public"\."environment_contexts"\."date", "public"\."environment_contexts"\."temp_min"/.test(
        sql,
      ),
    );
    expect(reads, measured.statements.join("\n")).toHaveLength(0);
  });
});
