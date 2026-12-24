/**
 * #2224 — a backlog day with more raw samples than Postgres accepts bind
 * parameters (about 32,767) folds like any other day. The hard-delete path
 * used to send every sample id, and the kept hourly ids beside them, as one
 * list; past that size the statement was refused, the day kept its raw rows
 * and every later run failed on it again.
 *
 * Test contributed by the reporter of #2224.
 */
import { beforeEach, expect, it } from "vitest";

import {
  DENSE_INTRADAY_RETENTION_DAYS,
  runDenseIntradayRetention,
} from "@/lib/measurements/dense-intraday-retention";

import { makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();

beforeEach(async () => {
  await truncateAllTables(prisma);
});

it.each([32_000, 33_000, 38_000])(
  "folds a backlog day of %i heart-rate samples",
  async (samples) => {
    const user = await makeUser({ timezone: "UTC" });
    await prisma.$executeRaw`
      INSERT INTO measurements
        (id, user_id, type, value, unit, source, measured_at, external_id, updated_at)
      SELECT 'raw-' || i, ${user.id}, 'PULSE', 60 + i % 40, 'bpm', 'GOOGLE_HEALTH',
             date_trunc('day', now() AT TIME ZONE 'UTC') - interval '180 days'
               + make_interval(secs => i * 86400.0 / ${samples}::int),
             'raw:' || i, now()
      FROM generate_series(0, ${samples}::int - 1) AS i`;

    const lines: string[] = [];
    const { totals } = await runDenseIntradayRetention(prisma, {
      userId: user.id,
      log: (line) => lines.push(line),
    });

    expect(lines.filter((line) => line.includes("failed —"))).toEqual([]);
    expect(totals.daysFailed).toBe(0);
    expect(
      await prisma.measurement.count({
        where: { userId: user.id, type: "PULSE" },
      }),
    ).toBe(24);
  },
);

it("tombstones a nightly day of 38000 heart-rate samples", async () => {
  // A server-pulled day just past the retention boundary is tombstoned
  // rather than deleted, through the same id list.
  const samples = 38_000;
  const daysAgo = DENSE_INTRADAY_RETENTION_DAYS + 3;
  const user = await makeUser({ timezone: "UTC" });
  await prisma.$executeRaw`
    INSERT INTO measurements
      (id, user_id, type, value, unit, source, measured_at, external_id, updated_at)
    SELECT 'raw-' || i, ${user.id}, 'PULSE', 60 + i % 40, 'bpm', 'GOOGLE_HEALTH',
           date_trunc('day', now() AT TIME ZONE 'UTC') - make_interval(days => ${daysAgo}::int)
             + make_interval(secs => i * 86400.0 / ${samples}::int),
           'raw:' || i, now()
    FROM generate_series(0, ${samples}::int - 1) AS i`;

  const { totals } = await runDenseIntradayRetention(prisma, {
    userId: user.id,
    log: () => {},
  });

  expect(totals.daysFailed).toBe(0);
  expect(totals.syncResetsStamped).toBe(0);
  expect(
    await prisma.measurement.count({
      where: { userId: user.id, type: "PULSE", deletedAt: null },
    }),
  ).toBe(24);
  expect(
    await prisma.measurement.count({
      where: { userId: user.id, type: "PULSE", deletedAt: { not: null } },
    }),
  ).toBe(samples - (await adoptedRawCount(user.id)));
});

/** Raw samples that sat on an hourly anchor and became that hour's row. */
async function adoptedRawCount(userId: string): Promise<number> {
  return prisma.measurement.count({
    where: {
      userId,
      type: "PULSE",
      deletedAt: null,
      id: { startsWith: "raw-" },
    },
  });
}
