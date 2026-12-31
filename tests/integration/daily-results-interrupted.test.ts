/**
 * A pass that ends in the middle of its writes leaves nothing half done: the
 * impulse of a day and its score stand together, or neither does and the day
 * comes up again. Every write is interrupted in turn, and the passes after it
 * must end where a fresh computation does.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import { afterIdentityFieldsChanged } from "@/lib/auth/identity-change";
import { refreshDailyResults } from "@/lib/insights/daily-results/refresh";
import { shiftDateKey } from "@/lib/tz/format";
import { invalidateUserTimezone } from "@/lib/tz/resolver";

import { arrive, owner, run, settle, TODAY } from "../kit/daily-results";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const NOW = new Date(`${TODAY}T14:00:00.000Z`);

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await truncateAllTables(prisma);
});

const pass = (userId: string, db = prisma, since = Date.now() - 1_000) =>
  refreshDailyResults(db, userId, {
    now: NOW,
    since: new Date(since),
    results: ["strain"],
  });

/** Passes until one has nothing left to do. */
async function settled(userId: string): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    const { outcomes } = await pass(userId);
    if (outcomes.stored + outcomes.removed === 0) return;
  }
  throw new Error("the passes never come to rest");
}

async function moveTo(userId: string, timezone: string): Promise<void> {
  await settle(userId);
  await prisma.user.update({ where: { id: userId }, data: { timezone } });
  invalidateUserTimezone(userId);
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  try {
    await afterIdentityFieldsChanged(userId, {
      anthropometrics: false,
      timezone: true,
    });
  } finally {
    vi.useRealTimers();
  }
}

/** A client that fails at its n-th write, and from there on unless `once`. */
function interrupted(n: number, once: boolean) {
  const seen = { writes: 0 };
  const write = async ({
    operation,
    args,
    query,
  }: {
    operation: string;
    args: unknown;
    query: (args: unknown) => Promise<unknown>;
  }) => {
    if (/^(create|update|upsert|delete)/.test(operation)) {
      seen.writes += 1;
      if (once ? seen.writes === n : seen.writes >= n) {
        throw new Error("interrupted");
      }
    }
    return query(args);
  };
  const db = prisma.$extends({
    query: {
      strainTrimpCache: { $allOperations: write },
      measurement: { $allOperations: write },
    },
  } as never) as unknown as PrismaClient;
  return { db, seen };
}

/** The impulse and the score of every day, side by side. */
async function results(userId: string) {
  const [cache, rows] = await Promise.all([
    prisma.strainTrimpCache.findMany({ where: { userId } }),
    prisma.measurement.findMany({
      where: { userId, source: "COMPUTED", deletedAt: null },
    }),
  ]);
  const days: Record<string, { impulse?: number; score?: number }> = {};
  for (const c of cache) {
    days[c.day] = { impulse: Math.round(c.dayTrimp * 10) / 10 };
  }
  for (const r of rows) {
    const day = r.externalId!.slice("strain:".length);
    days[day] = { ...days[day], score: r.value };
  }
  return days;
}

const keep = async (userId: string) => ({
  rows: await prisma.measurement.findMany({
    where: { userId, source: "COMPUTED" },
  }),
  cache: await prisma.strainTrimpCache.findMany({ where: { userId } }),
});
async function putBack(
  userId: string,
  kept: Awaited<ReturnType<typeof keep>>,
): Promise<void> {
  await prisma.measurement.deleteMany({
    where: { userId, source: "COMPUTED" },
  });
  await prisma.strainTrimpCache.deleteMany({ where: { userId } });
  await prisma.measurement.createMany({ data: kept.rows as never });
  await prisma.strainTrimpCache.createMany({ data: kept.cache });
}

/** What the same record gives when nothing is stored yet. */
async function fresh(userId: string) {
  await putBack(userId, { rows: [], cache: [] });
  await pass(userId, prisma, 0);
  return results(userId);
}

const at = (daysAgo: number, time: string) =>
  `${shiftDateKey(TODAY, -daysAgo)}T${time}:00.000Z`;

/** Trained at hours that fall on another day in most other zones. */
async function person(timezone: string) {
  const user = await owner(timezone);
  invalidateUserTimezone(user.id);
  for (let i = 12; i >= 1; i -= 1) {
    await arrive(user.id, [
      {
        type: "RESTING_HEART_RATE",
        value: 55,
        unit: "bpm",
        at: at(i, "12:00"),
      },
    ]);
  }
  await run(user, at(6, "23:10"), 150);
  await run(user, at(5, "16:10"), 165);
  await run(user, at(5, "02:10"), 130);
  await run(user, at(4, "22:40"), 140);
  await run(user, at(3, "03:10"), 160);
  return user;
}

type Step = { name: string; from: string; go: (id: string) => Promise<void> };
const toZone = (from: string, to: string): Step => ({
  name: `${from} to ${to}`,
  from,
  go: (id) => moveTo(id, to),
});
const STEPS: Step[] = [
  {
    name: "a new workout, the zone as before",
    from: "Europe/Berlin",
    go: async (id) => {
      await run({ id }, at(1, "18:00"));
      await run({ id }, at(5, "18:00"), 120);
    },
  },
  toZone("Europe/Berlin", "America/New_York"),
  toZone("Europe/Berlin", "Asia/Tokyo"),
  {
    name: "the days of 1.50, filed under the UTC day",
    from: "UTC",
    go: async (id) => {
      await prisma.measurement.updateMany({
        where: { userId: id, source: "COMPUTED" },
        data: { timeZone: null, statsComputedAt: null },
      });
      await settle(id);
      await prisma.user.update({
        where: { id },
        data: { timezone: "America/New_York" },
      });
      invalidateUserTimezone(id);
    },
  },
];

describe("a pass interrupted at every write in turn", () => {
  it.each(
    STEPS.flatMap((step) => [
      { ...step, once: false, how: "it ends there" },
      { ...step, once: true, how: "that write alone fails" },
    ]),
  )(
    "ends where a fresh computation does: $name, $how",
    async ({ from, go, once }) => {
      const user = await person(from);
      await settled(user.id);
      await go(user.id);
      const start = await keep(user.id);
      const { db, seen } = interrupted(Infinity, once);
      await pass(user.id, db);
      const expected = await fresh(user.id);
      expect(Object.keys(expected).length).toBeGreaterThan(2);
      expect(seen.writes).toBeGreaterThan(3);

      const wrong: unknown[] = [];
      for (let n = 1; n <= seen.writes; n += 1) {
        await putBack(user.id, start);
        await pass(user.id, interrupted(n, once).db);
        const between = await results(user.id);
        await settled(user.id);
        const got = await results(user.id);
        if (JSON.stringify(sorted(got)) !== JSON.stringify(sorted(expected))) {
          wrong.push({ n, between, got });
        }
      }
      expect(wrong, JSON.stringify(expected)).toEqual([]);
    },
    240_000,
  );

  it.each([
    ["America/New_York", false],
    ["America/New_York", true],
    ["Asia/Tokyo", false],
    ["Asia/Tokyo", true],
  ])(
    "ends there too when the person comes back from %s (one write alone: %s)",
    async (away, once) => {
      const user = await person("Europe/Berlin");
      await settled(user.id);
      const start = await keep(user.id);
      await moveTo(user.id, away);
      const { db, seen } = interrupted(Infinity, once);
      await pass(user.id, db);
      await moveTo(user.id, "Europe/Berlin");
      const expected = await fresh(user.id);

      const wrong: unknown[] = [];
      for (let n = 1; n <= seen.writes; n += 1) {
        await putBack(user.id, start);
        await moveTo(user.id, away);
        await pass(user.id, interrupted(n, once).db);
        await moveTo(user.id, "Europe/Berlin");
        // The way back is cut short as well.
        await pass(user.id, interrupted(1 + (n % 5), once).db);
        await settled(user.id);
        const got = await results(user.id);
        if (JSON.stringify(sorted(got)) !== JSON.stringify(sorted(expected))) {
          wrong.push({ n, got });
        }
      }
      expect(wrong, JSON.stringify(expected)).toEqual([]);
    },
    240_000,
  );
});

function sorted(days: Awaited<ReturnType<typeof results>>) {
  return Object.entries(days).sort(([a], [b]) => (a < b ? -1 : 1));
}

describe("a pass that loses a deadlock", () => {
  it("writes the day again at once", async () => {
    const user = await person("Europe/Berlin");
    let lost = 0;
    const db = prisma.$extends({
      query: {
        measurement: {
          async upsert({ args, query }) {
            if (lost++ === 0) {
              throw Object.assign(new Error("deadlock"), { code: "P2034" });
            }
            return query(args);
          },
        },
      },
    }) as unknown as PrismaClient;
    const { failed } = await pass(user.id, db);
    expect(lost).toBeGreaterThan(1);
    expect(failed).toBe(0);
    expect(await results(user.id)).toEqual(await fresh(user.id));
  });
});

describe("the first resting pulse", () => {
  it.each(["Europe/Berlin", "Pacific/Auckland"])(
    "counts each workout of its day once in %s and after the way back",
    async (away) => {
      const user = await owner("Pacific/Honolulu");
      invalidateUserTimezone(user.id);
      // 18:00 on the 1st in Honolulu, when that day is over further east.
      for (let i = 8; i >= 1; i -= 1) {
        await arrive(user.id, [
          {
            type: "RESTING_HEART_RATE",
            value: 55,
            unit: "bpm",
            at: at(i, "04:00"),
          },
        ]);
      }
      await run(user, "2026-06-01T11:00:00.000Z");
      await run(user, "2026-06-02T05:00:00.000Z");
      await settled(user.id);
      const before = await results(user.id);
      const both = before["2026-06-01"].impulse!;
      expect(Object.keys(before)).toEqual(["2026-06-01"]);

      await moveTo(user.id, away);
      await settled(user.id);
      const there = await results(user.id);
      expect(Object.keys(there).sort()).toEqual(["2026-06-01", "2026-06-02"]);
      // Once and not twice. Not to the decimal: the person may have had their
      // birthday there already.
      for (const { impulse } of Object.values(there)) {
        expect(impulse! / both).toBeCloseTo(0.5, 1);
      }

      await moveTo(user.id, "Pacific/Honolulu");
      await settled(user.id);
      expect(await results(user.id)).toEqual(before);
    },
  );
});
