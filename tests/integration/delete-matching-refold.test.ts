/**
 * "Delete all matching" answers once the rows are tombstoned and leaves the
 * refold of the days they sat on to the rollup queue, against a real
 * Postgres:
 *
 *   - the answer counts the deleted rows while the day's rollup still holds
 *     them: the request does not refold;
 *   - one `rollup-recompute` job per run of touched days is queued at DAY
 *     (marked to invalidate the read caches once it has run) beside the
 *     WEEK, MONTH and YEAR jobs;
 *   - running those jobs drops the emptied day's rollup and keeps the day
 *     that still has readings.
 */
import type { Job } from "pg-boss";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RollupRecomputePayload } from "@/lib/rollups/rollup-recompute-queue";

import { callRoute } from "../kit/call-route";
import { makeMeasurement, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const sends = vi.hoisted(
  () => [] as Array<{ queue: string; payload: unknown }>,
);

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: () => ({
    send: async (queue: string, payload: unknown) => {
      sends.push({ queue, payload });
      return `job-${sends.length}`;
    },
  }),
}));

const prisma = getPrismaClient();
const DELETED_DAY = new Date("2026-10-01T06:00:00.000Z");
const KEPT_DAY = new Date("2026-10-03T06:00:00.000Z");

beforeEach(async () => {
  await truncateAllTables(prisma);
  sends.length = 0;
});

async function dayRollups(userId: string) {
  const rows = await prisma.measurementRollup.findMany({
    where: { userId, type: "WEIGHT", granularity: "DAY" },
    select: { bucketStart: true },
    orderBy: { bucketStart: "asc" },
  });
  return rows.map((r) => r.bucketStart.toISOString().slice(0, 10));
}

describe("delete-matching refold", () => {
  it("answers before the refold and leaves it to the rollup queue", async () => {
    const user = await makeUser();
    const session = await makeSession(user);
    for (const at of [
      DELETED_DAY,
      new Date(DELETED_DAY.getTime() + 3_600_000),
      KEPT_DAY,
    ]) {
      await makeMeasurement(user, { measuredAt: at, source: "MANUAL" });
    }
    const { recomputeUserRollups } =
      await import("@/lib/rollups/measurement-rollups");
    await recomputeUserRollups(user.id, {
      types: ["WEIGHT"],
      granularities: ["DAY"],
      from: new Date("2026-09-30T00:00:00.000Z"),
      to: new Date("2026-10-05T00:00:00.000Z"),
    });
    expect(await dayRollups(user.id)).toEqual(["2026-10-01", "2026-10-03"]);

    const { POST } =
      await import("@/app/api/measurements/delete-matching/route");
    const res = await callRoute<{ deleted: number }>(POST, {
      method: "POST",
      route: "/api/measurements/delete-matching",
      auth: session,
      body: {
        type: "WEIGHT",
        from: "2026-10-01T00:00:00.000Z",
        to: "2026-10-01T23:59:59.999Z",
        expectedCount: 2,
      },
    });
    expect(res.status).toBe(200);
    expect(res.data.deleted).toBe(2);

    // Not refolded in the request: the emptied day's rollup is still there.
    expect(await dayRollups(user.id)).toEqual(["2026-10-01", "2026-10-03"]);
    const queued = sends
      .filter((s) => s.queue === "rollup-recompute")
      .map((s) => s.payload as RollupRecomputePayload);
    expect(queued.map((p) => p.granularity).sort()).toEqual([
      "DAY",
      "MONTH",
      "WEEK",
      "YEAR",
    ]);
    const day = queued.find((p) => p.granularity === "DAY")!;
    expect(day).toMatchObject({
      userId: user.id,
      type: "WEIGHT",
      from: "2026-10-01T00:00:00.000Z",
      to: "2026-10-02T00:00:00.000Z",
      invalidate: true,
    });

    // The queue catches the charts up.
    const { handleRollupRecompute } =
      await import("@/lib/jobs/reminder/rollup-handlers");
    await handleRollupRecompute(
      queued.map(
        (data, i) =>
          ({ id: `job-${i}`, data }) as unknown as Job<RollupRecomputePayload>,
      ),
    );
    expect(await dayRollups(user.id)).toEqual(["2026-10-03"]);
  });
});
