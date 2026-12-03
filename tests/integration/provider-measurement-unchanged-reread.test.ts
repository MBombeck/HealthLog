/**
 * A provider re-reading its overlap window gets back the readings it already
 * stored. Those must cost nothing beyond the read: no UPDATE, no
 * `updatedAt` / `syncVersion` bump, no rollup refold, no status-card
 * re-warm, no data-changed push to the owner's devices. Only a reading whose
 * value really moved is written, once, with its side effects.
 *
 * WHOOP re-reads seven days every hour, so before this every hourly run
 * rewrote the whole window and woke every device overnight.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MeasurementType } from "@/generated/prisma/client";
import { noteDataChanged } from "@/lib/push-relay/data-changed";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import { invalidateStatusInsightsForTypes } from "@/lib/insights/status-invalidation";
import { upsertGarminMeasurements } from "@/lib/garmin/sync";
import { upsertOuraMeasurements } from "@/lib/oura/sync";
import { upsertPolarMeasurements } from "@/lib/polar/sync";
import { upsertWhoopMeasurements } from "@/lib/whoop/sync-core";

import { makeUser } from "../kit/factories";
import { countStatements } from "./query-counter";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: vi.fn(() => null),
}));
vi.mock("@/lib/push-relay/data-changed", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/push-relay/data-changed")>()),
  noteDataChanged: vi.fn(async () => undefined),
}));
vi.mock("@/lib/insights/status-invalidation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/insights/status-invalidation")>();
  return {
    ...actual,
    invalidateStatusInsightsForTypes: vi.fn(async () => undefined),
  };
});
vi.mock("@/lib/rollups/after-measurement-mutation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/rollups/after-measurement-mutation")
    >();
  return {
    ...actual,
    afterMeasurementMutation: vi.fn(actual.afterMeasurementMutation),
  };
});

const prisma = getPrismaClient();
const DAY_MS = 86_400_000;
const START = Date.parse("2026-11-20T12:00:00.000Z");

/** A week of a WHOOP-shaped window: a daily score and four sleep stages. */
function week(score = 70) {
  const out = [];
  for (let d = 0; d < 7; d++) {
    const at = new Date(START + d * DAY_MS);
    out.push({
      type: "RECOVERY_SCORE",
      value: score + d,
      unit: "%",
      measuredAt: at,
      externalId: `recovery:${d}`,
    });
    for (const sleepStage of ["CORE", "DEEP", "REM", "AWAKE"] as const) {
      out.push({
        type: "SLEEP_DURATION",
        value: 60 + d,
        unit: "min",
        measuredAt: new Date(at.getTime() - 6 * 3_600_000),
        externalId: `sleep:${d}:${sleepStage}`,
        sleepStage,
      });
    }
  }
  return out;
}

/**
 * The statements that change a row. The batch's set insert
 * (`INSERT … ON CONFLICT DO NOTHING`) still runs, because it is how the
 * reconciler finds the rows already held; on a re-read it lands nothing,
 * which the row comparison below proves.
 */
const writesOf = (statements: readonly string[]) =>
  statements.filter((s) => /^(UPDATE|DELETE)\b/i.test(s));

const PROVIDERS = {
  whoop: upsertWhoopMeasurements,
  garmin: upsertGarminMeasurements,
  oura: upsertOuraMeasurements,
  polar: upsertPolarMeasurements,
} as const;

beforeEach(async () => {
  await truncateAllTables(prisma);
  vi.clearAllMocks();
});

describe.each(Object.entries(PROVIDERS))("%s re-read", (_, write) => {
  it("leaves identical readings alone: zero writes, zero side effects", async () => {
    const userId = (await makeUser()).id;
    const readings = week();
    expect(await write(userId, readings)).toBe(readings.length);
    const before = await prisma.measurement.findMany({
      where: { userId },
      select: { id: true, updatedAt: true, syncVersion: true },
      orderBy: { id: "asc" },
    });
    vi.clearAllMocks();

    const again = await countStatements(() => write(userId, week()));

    expect(again.result).toBe(0);
    expect(writesOf(again.statements)).toEqual([]);
    expect(
      await prisma.measurement.findMany({
        where: { userId },
        select: { id: true, updatedAt: true, syncVersion: true },
        orderBy: { id: "asc" },
      }),
    ).toEqual(before);
    expect(noteDataChanged).not.toHaveBeenCalled();
    expect(invalidateStatusInsightsForTypes).not.toHaveBeenCalled();
    for (const call of vi.mocked(afterMeasurementMutation).mock.calls) {
      expect(call[1]).toEqual([]);
    }
  });

  it("writes one changed reading once, with its side effects", async () => {
    const userId = (await makeUser()).id;
    await write(userId, week());
    vi.clearAllMocks();

    const changed = week().map((r) =>
      r.externalId === "recovery:3" ? { ...r, value: 99 } : r,
    );
    const again = await countStatements(() => write(userId, changed));

    expect(again.result).toBe(1);
    const updates = writesOf(again.statements).filter((s) =>
      /^UPDATE "public"\."measurements"/i.test(s),
    );
    expect(updates).toHaveLength(1);
    const row = await prisma.measurement.findFirstOrThrow({
      where: { userId, externalId: "recovery:3" },
      select: { value: true, syncVersion: true },
    });
    expect(row).toEqual({ value: 99, syncVersion: 2 });
    expect(
      await prisma.measurement.count({ where: { userId, syncVersion: 1 } }),
    ).toBe(changed.length - 1);

    const touched = vi
      .mocked(afterMeasurementMutation)
      .mock.calls.flatMap((call) => call[1]);
    expect(new Set(touched.map((t) => t.type))).toEqual(
      new Set<MeasurementType>(["RECOVERY_SCORE"]),
    );
    expect(noteDataChanged).toHaveBeenCalledTimes(1);
  });
});
