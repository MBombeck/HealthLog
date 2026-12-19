/**
 * v1.51 (#2138) — the warm night is one rule for the dashboard chip and for
 * the Coach and MCP count, against real Postgres and sealed day locations:
 *
 *   - at a place where every night is tropical, the overview's newest day is
 *     not flagged when it is an ordinary night there, and the Coach counts
 *     only the nights the same rule flags;
 *   - back home after such a trip, a 21 °C night is flagged by both, because
 *     each place is judged against its own nights;
 *   - the day view's weather of a day says the same as the overview.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET as getDayRoute } from "@/app/api/day/[date]/route";
import { GET as getOverview } from "@/app/api/environment/route";
import { NextRequest } from "next/server";
import { readEnvironmentForTool } from "@/lib/ai/coach/tools/environment-read";
import { UNBOUNDED_REACH } from "@/lib/ai/coach/history-reach";
import { sealLocation } from "@/lib/environment/location-cipher";
import { hotNightDates } from "@/lib/environment/day-flags";
import { cookieJar, headerJar } from "./mock-next-headers";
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

async function coachHotNights(now: string): Promise<number> {
  const result = await readEnvironmentForTool({
    userId: OWNER,
    window: "last90days",
    reach: UNBOUNDED_REACH,
    now: new Date(`${now}T12:00:00Z`),
  });
  if (!result.present) throw new Error(`expected data: ${result.reason}`);
  return result.data.summary.hotNights;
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
    const mins = tropical(60);
    await seedNights("2026-10-01", AWAY, mins, "TRAVEL");
    const expected = hotNightDates(
      mins.map((tempMin, i) => ({
        date: dateAt("2026-10-01", i),
        place: "away",
        tempMin,
      })),
    );
    const last = dateAt("2026-10-01", 59);

    // The old absolute rule flagged all 60.
    expect(expected.size).toBeLessThan(60 * 0.4);
    expect(await coachHotNights(last)).toBe(expected.size);
    expect(await overviewHotNight()).toBe(expected.has(last));
    expect(await dayHotNight(last)).toBe(expected.has(last));
    // A tropical night the absolute rule would flag and this one does not.
    const ordinary = mins
      .map((_, i) => dateAt("2026-10-01", i))
      .find((date, i) => i >= 30 && !expected.has(date));
    expect(ordinary).toBeDefined();
    expect(await dayHotNight(ordinary as string)).toBe(false);
  });

  it("judges the night back home against home's own nights", async () => {
    const home = Array.from({ length: 30 }, (_, i) => 14 + (i % 5));
    await seedNights("2026-08-01", HOME, home, "HOME");
    await seedNights("2026-08-31", AWAY, tropical(30), "TRAVEL");
    await seedNights("2026-09-30", HOME, [21], "HOME");

    expect(await overviewHotNight()).toBe(true);
    expect(await dayHotNight("2026-09-30")).toBe(true);
    // The night back home plus the away nights the rule flags there.
    const awayHot = hotNightDates(
      tropical(30).map((tempMin, i) => ({
        date: dateAt("2026-08-31", i),
        place: "away",
        tempMin,
      })),
    ).size;
    expect(await coachHotNights("2026-09-30")).toBe(awayHot + 1);
  });
});
