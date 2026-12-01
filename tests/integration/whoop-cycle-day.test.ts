/**
 * WHOOP cycle rows against the real schema: they stand on the day the cycle
 * covers, and rows written at the cycle start by earlier versions move there
 * through the externalId overwrite, once per connection.
 *
 * The WHOOP API is replaced by a fixed cycle list and the token lookup by a
 * stub; the mapping, the reconcile write, the rollup refold and the cursor
 * JSON are the production path.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";

const whoop = vi.hoisted(() => ({
  cycles: [] as unknown[],
  starts: [] as Array<Date | undefined>,
}));

vi.mock("@/lib/whoop/client", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/whoop/client")>(
      "@/lib/whoop/client",
    );
  return {
    ...actual,
    fetchCycles: async (_token: string, opts: { start?: Date }) => {
      whoop.starts.push(opts.start);
      return whoop.cycles;
    },
  };
});

vi.mock("@/lib/whoop/sync-core", async () => {
  const actual = await vi.importActual<typeof import("@/lib/whoop/sync-core")>(
    "@/lib/whoop/sync-core",
  );
  return {
    ...actual,
    getValidToken: async () => ({
      accessToken: "made-up-access-token",
      connection: { id: "conn", whoopUserId: "10001" },
    }),
  };
});

import { syncUserCycle } from "@/lib/whoop/sync-cycle";
import { WHOOP_FULL_SYNC_ANCHOR } from "@/lib/whoop/sync-core";

const TZ = "Europe/Berlin";

function cycle(id: number, start: string, end: string | null, strain: number) {
  return {
    id,
    user_id: 10001,
    created_at: start,
    updated_at: end ?? start,
    start,
    end,
    score_state: "SCORED",
    score: {
      strain,
      kilojoule: 9000,
      average_heart_rate: 64,
      max_heart_rate: 158,
    },
  };
}

// Bedtimes 23:10 Berlin (CEST) on 1 and 2 June, then 00:40 on 4 June.
const CYCLES = [
  cycle(1, "2026-06-01T21:10:00.000Z", "2026-06-02T21:05:00.000Z", 11),
  cycle(2, "2026-06-02T21:05:00.000Z", "2026-06-03T22:40:00.000Z", 14),
  cycle(3, "2026-06-03T22:40:00.000Z", null, 4),
];

async function seed(opts: { cursors?: object; legacyRows: boolean }) {
  const prisma = getPrismaClient();
  const user = await prisma.user.create({
    data: {
      username: "whoop-cycle-day",
      email: "whoop-cycle-day@example.test",
      role: "USER",
      timezone: TZ,
    },
  });
  await prisma.whoopConnection.create({
    data: {
      userId: user.id,
      whoopUserId: "10001",
      accessToken: "sealed-access",
      refreshToken: "sealed-refresh",
      tokenExpiresAt: new Date("2027-01-01T00:00:00.000Z"),
      lastSyncedAt: new Date(),
      ...(opts.cursors ? { resourceCursors: opts.cursors } : {}),
    },
  });
  if (opts.legacyRows) {
    // What earlier versions wrote: every row at the cycle start.
    for (const c of CYCLES.slice(0, 2)) {
      await prisma.measurement.create({
        data: {
          userId: user.id,
          type: "DAY_STRAIN",
          source: "WHOOP",
          value: c.score.strain,
          unit: "score",
          measuredAt: new Date(c.start),
          externalId: `cycle:${c.id}:day_strain`,
        },
      });
    }
  }
  return user.id;
}

async function strainDays(userId: string): Promise<Record<string, number>> {
  const rows = await getPrismaClient().measurement.findMany({
    where: { userId, type: "DAY_STRAIN", source: "WHOOP", deletedAt: null },
    select: { value: true, measuredAt: true },
  });
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ });
  return Object.fromEntries(
    rows.map((r) => [fmt.format(r.measuredAt), r.value]),
  );
}

describe("WHOOP cycle day — integration", () => {
  beforeEach(async () => {
    await truncateAllTables(getPrismaClient());
    whoop.cycles = CYCLES;
    whoop.starts = [];
  });

  it("moves rows written at the bedtime onto their day, once", async () => {
    const userId = await seed({ legacyRows: true });
    expect(await strainDays(userId)).toEqual({
      "2026-06-01": 11,
      "2026-06-02": 14,
    });

    await syncUserCycle(userId);

    expect(whoop.starts[0]).toEqual(WHOOP_FULL_SYNC_ANCHOR);
    expect(await strainDays(userId)).toEqual({
      "2026-06-02": 11,
      "2026-06-03": 14,
      "2026-06-04": 4,
    });
    // Moved in place, not duplicated.
    const count = await getPrismaClient().measurement.count({
      where: { userId, type: "DAY_STRAIN", deletedAt: null },
    });
    expect(count).toBe(3);

    const connection = await getPrismaClient().whoopConnection.findUnique({
      where: { userId },
      select: { resourceCursors: true },
    });
    expect(connection?.resourceCursors).toMatchObject({
      cycle: expect.any(String),
      cycleDayAnchor: expect.any(String),
    });

    // The next tick is incremental again.
    await syncUserCycle(userId);
    expect(whoop.starts[1]).not.toEqual(WHOOP_FULL_SYNC_ANCHOR);
  });

  it("stays incremental for a connection already marked", async () => {
    const userId = await seed({
      legacyRows: false,
      cursors: {
        cycle: new Date().toISOString(),
        cycleDayAnchor: new Date().toISOString(),
      },
    });

    await syncUserCycle(userId);

    expect(whoop.starts[0]).not.toEqual(WHOOP_FULL_SYNC_ANCHOR);
    expect(await strainDays(userId)).toEqual({
      "2026-06-02": 11,
      "2026-06-03": 14,
      "2026-06-04": 4,
    });
  });
});
