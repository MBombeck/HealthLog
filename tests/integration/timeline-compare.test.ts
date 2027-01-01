/**
 * `GET /api/timeline/compare` against real Postgres: the days of both sides
 * are the record's own local days, also across the end of summer time; the
 * numbers of every kind of line; what else happened in the same weeks; and
 * who may read it. All data invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NextRequest } from "next/server";

import { encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import type { TimelineCompareResponse } from "@/lib/day/contract";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";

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
      set: (name: string, value: string) => {
        cookieJar.set(name, value);
      },
      delete: (name: string) => {
        cookieJar.delete(name);
      },
    })),
  };
});

type Handler = (
  request: NextRequest,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  context: { params: Promise<any> },
) => Promise<Response>;

const TZ = "Europe/Berlin";
/** The day summer time ends, so the weeks around it hold a 25-hour day. */
const DATE = "2025-10-26";
let counter = 0;

async function makeUser(modules: Record<string, boolean> = {}) {
  const suffix = `${counter++}`;
  return getPrismaClient().user.create({
    data: {
      username: `tl-cmp-${suffix}`,
      email: `tl-cmp-${suffix}@example.test`,
      displayName: `Compare ${suffix}`,
      role: "USER",
      timezone: TZ,
      locale: "en",
      modulePreferencesJson: { timeline: true, illness: true, ...modules },
    },
  });
}

async function signIn(userId: string) {
  const session = await getPrismaClient().session.create({
    data: { userId, expiresAt: new Date(Date.now() + 60_000) },
  });
  cookieJar.set("healthlog_session", session.id);
  return session;
}

async function compare(query: string): Promise<Response> {
  const { GET } = await import("@/app/api/timeline/compare/route");
  return (GET as Handler)(
    new NextRequest(`http://localhost/api/timeline/compare?${query}`),
    { params: Promise.resolve({}) },
  );
}

async function data(response: Response): Promise<TimelineCompareResponse> {
  expect(response.status).toBe(200);
  return ((await response.json()) as { data: TimelineCompareResponse }).data;
}

/** One weight a day at `minutes` past local midnight, `value(i)` on day i. */
async function seedWeights(
  userId: string,
  from: string,
  count: number,
  value: (index: number) => number,
  minutes = 0,
) {
  await getPrismaClient().measurement.createMany({
    data: Array.from({ length: count }, (_, i) => ({
      userId,
      type: "WEIGHT" as const,
      value: value(i),
      unit: "kg",
      source: "MANUAL" as const,
      measuredAt: new Date(
        startOfLocalDayKey(shiftDateKey(from, i), TZ).getTime() +
          minutes * 60_000,
      ),
    })),
  });
}

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
});

describe("GET /api/timeline/compare", () => {
  it("cuts both sides at the record's own midnight, across the clock change", async () => {
    const user = await makeUser();
    await signIn(user.id);
    // Ten past midnight in Berlin is the day before in UTC. One reading a
    // day over 58 days: the outermost lie just outside the eight weeks.
    await seedWeights(
      user.id,
      shiftDateKey(DATE, -29),
      58,
      (i) => (i === 0 || i === 57 ? 150 : i < 29 ? 80 : 78),
      10,
    );
    const out = await data(await compare(`date=${DATE}&values=WEIGHT`));
    expect(out.before).toEqual({ from: "2025-09-28", to: "2025-10-25" });
    expect(out.after).toEqual({
      from: DATE,
      to: "2025-11-22",
      complete: true,
    });
    expect(out.values).toEqual([
      {
        key: "WEIGHT",
        unit: "kg",
        before: { mean: 80, days: 28 },
        after: { mean: 78, days: 28 },
        change: "down",
      },
    ]);
  });

  it("ends today while the four weeks run, and tells the days it has", async () => {
    const user = await makeUser();
    await signIn(user.id);
    const today = userDayKey(new Date(), TZ);
    const date = shiftDateKey(today, -5);
    await seedWeights(user.id, shiftDateKey(date, -28), 34, () => 80);
    const out = await data(await compare(`date=${date}&values=WEIGHT`));
    expect(out.after).toEqual({ from: date, to: today, complete: false });
    expect(out.values[0]).toMatchObject({
      before: { mean: null, days: 28 },
      after: { mean: null, days: 6 },
      change: null,
    });
  });

  it("answers for mood, a symptom and an own metric, in the order asked, and for no lab marker", async () => {
    const user = await makeUser();
    await signIn(user.id);
    const db = getPrismaClient();
    const symptom = await db.symptomDefinition.create({
      data: {
        userId: user.id,
        labelEncrypted: encryptToBytes("Headache"),
        icon: "brain",
        sortOrder: 0,
        isActive: true,
      },
    });
    const metric = await db.customMetric.create({
      data: { userId: user.id, name: "Reading", unit: "min" },
    });
    for (let i = 0; i < 56; i++) {
      const day = shiftDateKey(DATE, i - 28);
      const at = new Date(startOfLocalDayKey(day, TZ).getTime() + 3_600_000);
      const after = i >= 28;
      await db.symptomEvent.createMany({
        data: [2, after ? 3 : 6].map((intensity) => ({
          userId: user.id,
          definitionId: symptom.id,
          occurredAt: at,
          intensity,
        })),
      });
      await db.customMetricEntry.create({
        data: {
          userId: user.id,
          customMetricId: metric.id,
          value: after ? 30 : 20,
          unit: "min",
          measuredAt: at,
        },
      });
    }
    const other = await makeUser();
    const foreign = await db.customMetric.create({
      data: { userId: other.id, name: "Foreign", unit: "x" },
    });
    const keys = [
      `metric:${metric.id}`,
      `symptom:${symptom.id}`,
      "MOOD",
      "lab:abc",
      `metric:${foreign.id}`,
    ];
    const out = await data(
      await compare(`date=${DATE}&values=${keys.join(",")}`),
    );
    expect(out.values).toEqual([
      {
        key: keys[0],
        unit: "min",
        before: { mean: 20, days: 28 },
        after: { mean: 30, days: 28 },
        change: "up",
      },
      {
        // A day is its highest entry.
        key: keys[1],
        unit: null,
        before: { mean: 6, days: 28 },
        after: { mean: 3, days: 28 },
        change: "down",
      },
      {
        key: "MOOD",
        unit: null,
        before: { mean: null, days: 0 },
        after: { mean: null, days: 0 },
        change: null,
      },
    ]);
  });

  it("names what else began or ended, keeps life events from a delegate and ends at the record's edge", async () => {
    const owner = await makeUser();
    const db = getPrismaClient();
    await db.lifeEvent.create({
      data: {
        userId: owner.id,
        category: "HOME",
        startDate: DATE,
        precision: "DAY",
        titleEncrypted: encryptToBytes("Moved"),
      },
    });
    await db.illnessEpisode.createMany({
      data: [
        { label: "Cold", onsetAt: new Date("2025-11-10T12:00:00Z") },
        { label: "Long ago", onsetAt: new Date("2025-01-10T12:00:00Z") },
      ].map((e) => ({
        ...e,
        userId: owner.id,
        type: "INFECTION" as const,
        lifecycle: "ACUTE" as const,
      })),
    });
    await seedWeights(owner.id, shiftDateKey(DATE, -28), 56, () => 80);
    await signIn(owner.id);
    const labels = (out: TimelineCompareResponse) =>
      out.lanes.map((l) => [l.key, l.items.map((i) => i.label)]);
    const own = await data(await compare(`date=${DATE}&values=WEIGHT`));
    expect(labels(own)).toEqual([
      ["life", ["Moved"]],
      ["illness", ["Cold"]],
    ]);

    const { inviteGrant, acceptGrant } = await import("@/lib/sharing/grants");
    const delegate = await makeUser();
    const invited = await inviteGrant({
      grantorId: owner.id,
      granteeId: delegate.id,
      access: "READ",
      scope: null,
    });
    await acceptGrant({ grantId: invited.id, granteeId: delegate.id });
    const session = await signIn(delegate.id);
    await switchSessionTo(session.id, owner.id);
    const shared = await data(await compare(`date=${DATE}&values=WEIGHT`));
    expect(labels(shared)).toEqual([["illness", ["Cold"]]]);
    expect(shared.values).toEqual(own.values);
  });

  it("names the medications of that day that have an effect view", async () => {
    const user = await makeUser();
    await signIn(user.id);
    const db = getPrismaClient();
    const start = new Date(`${DATE}T12:00:00Z`);
    const [ramipril] = await Promise.all(
      ["Ramipril", "Unlisted powder"].map((name) =>
        db.medication.create({
          data: { userId: user.id, name, dose: "5 mg", startsOn: start },
        }),
      ),
    );
    const out = await data(await compare(`date=${DATE}&values=WEIGHT`));
    expect(
      out.lanes.find((l) => l.key === "medications")?.items.map((i) => i.group),
    ).toHaveLength(2);
    expect(out.effectMedicationIds).toEqual([ramipril.id]);
  });

  it("gives the timeline's lines a direction only for a real change", async () => {
    const user = await makeUser();
    await signIn(user.id);
    await seedWeights(user.id, DATE, 90, (i) => (i < 45 ? 82 : 80));
    const { GET } = await import("@/app/api/timeline/route");
    const read = async (from: string, to: string) => {
      const response = await (GET as Handler)(
        new NextRequest(
          `http://localhost/api/timeline?zoom=range&from=${from}&to=${to}&values=WEIGHT`,
        ),
        { params: Promise.resolve({}) },
      );
      expect(response.status).toBe(200);
      const { data: timeline } = (await response.json()) as {
        data: { series: { direction?: string }[] };
      };
      return timeline.series[0];
    };
    expect((await read(DATE, shiftDateKey(DATE, 89))).direction).toBe("down");
    expect(await read(DATE, shiftDateKey(DATE, 40))).not.toHaveProperty(
      "direction",
    );
  });

  it("refuses a day after today, an unknown value, a missing day, a switched-off module and no session", async () => {
    expect((await compare(`date=${DATE}`)).status).toBe(401);
    const user = await makeUser();
    await signIn(user.id);
    const tomorrow = shiftDateKey(userDayKey(new Date(), TZ), 1);
    expect((await compare(`date=${tomorrow}`)).status).toBe(422);
    expect((await compare(`date=${DATE}&values=NOPE`)).status).toBe(422);
    expect((await compare("values=WEIGHT")).status).toBe(422);
    const off = await makeUser({ timeline: false });
    await signIn(off.id);
    expect((await compare(`date=${DATE}`)).status).toBe(403);
  });
});

describe("GET /api/timeline/usual-range", () => {
  const usualRange = async (query: string): Promise<Response> => {
    const { GET } = await import("@/app/api/timeline/usual-range/route");
    return (GET as Handler)(
      new NextRequest(`http://localhost/api/timeline/usual-range?${query}`),
      { params: Promise.resolve({}) },
    );
  };
  const band = async (query: string) => {
    const response = await usualRange(query);
    expect(response.status).toBe(200);
    return (
      (await response.json()) as {
        data: { band: { lo: number; hi: number; n: number } | null };
      }
    ).data.band;
  };

  it("is the range the day view shows for the same value and day", async () => {
    const user = await makeUser();
    await signIn(user.id);
    await seedWeights(
      user.id,
      shiftDateKey(DATE, -20),
      21,
      (i) => 80 + (i % 3),
    );
    const { GET } = await import("@/app/api/day/[date]/route");
    const day = await (GET as Handler)(
      new NextRequest(`http://localhost/api/day/${DATE}`),
      { params: Promise.resolve({ date: DATE }) },
    );
    expect(day.status).toBe(200);
    const values = JSON.stringify(
      ((await day.json()) as { data: unknown }).data,
    );
    const found = await band(`date=${DATE}&value=WEIGHT`);
    expect(found?.n).toBe(20);
    expect(values).toContain(JSON.stringify(found));
  });

  it("needs seven days, and has none for mood, sleep or a lab marker", async () => {
    const user = await makeUser();
    await signIn(user.id);
    await seedWeights(user.id, shiftDateKey(DATE, -6), 6, (i) => 80 + (i % 2));
    expect(await band(`date=${DATE}&value=WEIGHT`)).toBeNull();
    for (const value of ["MOOD", "SLEEP_DURATION", "lab:any"]) {
      expect(await band(`date=${DATE}&value=${value}`)).toBeNull();
    }
  });

  it("refuses no value, two values, a day to come, a switched-off module and no session", async () => {
    const today = userDayKey(new Date(), TZ);
    expect((await usualRange(`date=${DATE}&value=WEIGHT`)).status).toBe(401);
    const user = await makeUser();
    await signIn(user.id);
    for (const query of [
      `date=${DATE}`,
      `date=${DATE}&value=WEIGHT,PULSE`,
      `date=${DATE}&value=NOPE`,
      `date=${shiftDateKey(today, 1)}&value=WEIGHT`,
    ]) {
      expect((await usualRange(query)).status, query).toBe(422);
    }
    const off = await makeUser({ timeline: false });
    await signIn(off.id);
    expect((await usualRange(`date=${DATE}&value=WEIGHT`)).status).toBe(403);
  });
});
