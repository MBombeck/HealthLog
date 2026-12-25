/**
 * The nutrient period reads (`GET /api/nutrients` and
 * `GET /api/nutrients/daily`) against real Postgres: a missing day is never
 * zero intake, a logged zero counts, a Health Connect zero on a day without
 * energy is missing, today stays out of the summary, the "All" range starts
 * at the record's first day, the person's own target beats the reference,
 * and both reads keep a fixed statement count however long the range.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { shiftDateKey, userDayKey } from "@/lib/tz/format";

import { cookieJar, headerJar } from "./mock-next-headers";
import { countStatements, summariseStatements } from "./query-counter";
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

const TZ = "Europe/Berlin";

/**
 * Statements per request, measured on this fixture: the session, the user
 * and the instance settings, the module gate (two reads), then the read's own
 * statements: the rows, the targets and the record's first day (the daily
 * read 8), and the overview also the latest weight and, for the names of its
 * rows, the instance's language, which this account without one of its own
 * falls back to (10). Fixed whatever the range or the number of rows.
 */
const BUDGET = { overview: 10, daily: 8 } as const;

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
});

async function signIn() {
  const db = getPrismaClient();
  const owner = await db.user.create({
    data: {
      username: "period-owner",
      email: "period-owner@example.test",
      timezone: TZ,
      gender: "MALE",
      modulePreferencesJson: { nutrients: true },
      nutrientTargetsJson: { vitamin_d: { value: 20, direction: "target" } },
    },
  });
  const session = await db.session.create({
    data: { userId: owner.id, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
  return owner.id;
}

type Handler = (r: NextRequest) => Promise<Response>;

async function getJson<T>(route: string, url: string): Promise<T> {
  const { GET } = (await import(route)) as { GET: Handler };
  const res = await GET(new NextRequest(url));
  expect(res.status, url).toBe(200);
  return ((await res.json()) as { data: T }).data;
}

interface Summary {
  mean: number | null;
  loggedDays: number;
  coverageDays: number;
  percent: number | null;
  percentOf: string | null;
  daysAboveLimit: number | null;
}
interface Daily {
  days: Array<{
    day: string;
    amount: number;
    logged: boolean;
    partial: boolean;
  }>;
  summary: Summary;
  effectiveTarget: { value: number; origin: string; direction: string } | null;
  firstDay: string | null;
}

async function seed(userId: string, today: string) {
  const db = getPrismaClient();
  const row = (
    back: number,
    nutrient: string,
    amount: number,
    unit: string,
    source = "EXTERNAL",
  ) => ({
    userId,
    day: shiftDateKey(today, -back),
    nutrient,
    amount,
    unit,
    source,
  });
  const data = [];
  // Eight finished food days, 1 to 8 days back, and today.
  for (let back = 0; back <= 8; back++) {
    data.push(row(back, "energy", 2000, "kcal"));
    data.push(row(back, "sodium", back % 2 === 0 ? 2500 : 1500, "mg"));
    data.push(row(back, "vitamin_d", 10, "ug"));
  }
  // A logged zero of caffeine counts; a Health Connect zero of caffeine on a
  // day without energy (12 back) is what a deleted meal leaves behind.
  data.push(row(1, "caffeine", 0, "mg"));
  data.push(row(2, "caffeine", 300, "mg"));
  data.push(row(12, "caffeine", 0, "mg", "HEALTH_CONNECT"));
  await db.nutrientIntakeDay.createMany({ data });
}

describe("nutrient period reads", () => {
  it("summarises finished, logged days against the own target", async () => {
    const userId = await signIn();
    const today = userDayKey(new Date(), TZ);
    await seed(userId, today);

    const vitD = await getJson<Daily>(
      "@/app/api/nutrients/daily/route",
      "http://localhost/api/nutrients/daily?nutrient=vitamin_d&days=30",
    );
    expect(vitD.days).toHaveLength(30);
    expect(vitD.days.at(-1)).toMatchObject({ day: today, partial: true });
    expect(vitD.days.filter((d) => d.logged)).toHaveLength(9);
    // Today stays out; the own target (20) beats the EFSA reference (15).
    expect(vitD.summary).toMatchObject({
      mean: 10,
      loggedDays: 8,
      coverageDays: 8,
      percent: 50,
      percentOf: "personal",
    });
    expect(vitD.effectiveTarget).toEqual({
      value: 20,
      origin: "personal",
      direction: "target",
    });

    const sodium = await getJson<Daily>(
      "@/app/api/nutrients/daily/route",
      "http://localhost/api/nutrients/daily?nutrient=sodium&days=30",
    );
    // An upper-guidance reference reads as a limit: days over 2 g.
    expect(sodium.effectiveTarget?.direction).toBe("limit");
    expect(sodium.summary.daysAboveLimit).toBe(4);
    expect(sodium.summary.percent).toBeNull();
  });

  it("keeps a missing day and a deleted-meal zero out, a logged zero in", async () => {
    const userId = await signIn();
    const today = userDayKey(new Date(), TZ);
    await seed(userId, today);

    const caffeine = await getJson<Daily>(
      "@/app/api/nutrients/daily/route",
      "http://localhost/api/nutrients/daily?nutrient=caffeine&days=30",
    );
    const byDay = new Map(caffeine.days.map((d) => [d.day, d]));
    expect(byDay.get(shiftDateKey(today, -1))?.logged).toBe(true);
    expect(byDay.get(shiftDateKey(today, -12))?.logged).toBe(false);
    expect(byDay.get(shiftDateKey(today, -3))?.logged).toBe(false);
    // Mean over the two logged days (0 and 300), not over the window.
    expect(caffeine.summary).toMatchObject({ mean: 150, loggedDays: 2 });
  });

  it("starts the All range at the record's first day", async () => {
    const userId = await signIn();
    const today = userDayKey(new Date(), TZ);
    await seed(userId, today);

    const all = await getJson<Daily>(
      "@/app/api/nutrients/daily/route",
      "http://localhost/api/nutrients/daily?nutrient=energy&days=3650",
    );
    expect(all.firstDay).toBe(shiftDateKey(today, -12));
    expect(all.days[0].day).toBe(shiftDateKey(today, -12));
    expect(all.days).toHaveLength(13);
    expect(all.summary.loggedDays).toBe(8);
  });

  it("serves the same summary on the overview, with the energy shares", async () => {
    const userId = await signIn();
    const today = userDayKey(new Date(), TZ);
    await seed(userId, today);

    const overview = await getJson<{
      nutrients: Array<{ nutrient: string; summary: Summary }>;
      firstDay: string | null;
    }>("@/app/api/nutrients/route", "http://localhost/api/nutrients?days=3650");
    const vitD = overview.nutrients.find((n) => n.nutrient === "vitamin_d");
    expect(vitD?.summary).toMatchObject({ mean: 10, percent: 50 });
    expect(overview.firstDay).toBe(shiftDateKey(today, -12));
  });

  it("holds a fixed statement count, whatever the range", async () => {
    const userId = await signIn();
    const today = userDayKey(new Date(), TZ);
    await seed(userId, today);

    for (const [route, url, budget] of [
      [
        "@/app/api/nutrients/route",
        "http://localhost/api/nutrients?days=3650",
        BUDGET.overview,
      ],
      [
        "@/app/api/nutrients/daily/route",
        "http://localhost/api/nutrients/daily?nutrient=vitamin_d&days=3650",
        BUDGET.daily,
      ],
    ] as const) {
      const { GET } = (await import(route)) as { GET: Handler };
      await GET(new NextRequest(url));
      const measured = await countStatements(async () => {
        const res = await GET(new NextRequest(url));
        await res.arrayBuffer();
        return res.status;
      });
      expect(measured.result).toBe(200);
      expect(
        measured.count,
        `${url}: ${measured.count} statements\n` +
          summariseStatements(measured.statements),
      ).toBeLessThanOrEqual(budget);
    }
  });
});
