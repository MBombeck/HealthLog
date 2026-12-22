/**
 * `reconcileExternalMeasurementsInChunks`: an importer's day totals in
 * transactions of 200, where one chunk that fails (a transaction timeout, a
 * lock wait) costs that chunk's rows, counted as failed, and the rest of the
 * import still runs.
 */
import { describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";

import type {
  ExternalMeasurementWrite,
  MeasurementReconciliationVerdict,
} from "../reconcile-external-measurement";
import { reconcileExternalMeasurementsInChunks } from "../reconcile-in-chunks";

function entry(i: number): ExternalMeasurementWrite {
  return {
    userId: "user-1",
    type: "ACTIVITY_STEPS",
    value: 1000 + i,
    unit: "steps",
    source: "HEALTH_CONNECT",
    externalId: `stats:steps:${i}`,
    measuredAt: new Date(Date.UTC(2026, 0, 1) + i * 86_400_000),
  };
}

function inserted(n: number): MeasurementReconciliationVerdict[] {
  return Array.from({ length: n }, (_, i) => ({
    status: "duplicate" as const,
    row: {
      id: `m${i}`,
      type: "ACTIVITY_STEPS" as const,
      measuredAt: new Date(Date.UTC(2026, 0, 1)),
      externalId: `stats:steps:${i}`,
    },
  }));
}

describe("reconcileExternalMeasurementsInChunks", () => {
  it("runs chunks of 200 and turns a failed chunk into failed rows, not an abort", async () => {
    const batch = Array.from({ length: 450 }, (_, i) => entry(i));
    const sizes = [200, 200, 50];
    let call = 0;
    const transaction = vi.fn(async () => {
      call += 1;
      if (call === 1) throw new Error("Transaction already closed");
      return inserted(sizes[call - 1]!);
    });
    const db: Pick<PrismaClient, "$transaction"> = {
      $transaction: transaction as PrismaClient["$transaction"],
    };

    const verdicts = await reconcileExternalMeasurementsInChunks(db, batch);

    expect(transaction).toHaveBeenCalledTimes(3);
    expect(verdicts).toHaveLength(450);
    expect(verdicts.slice(0, 200).every((v) => v.status === "failed")).toBe(
      true,
    );
    expect(verdicts.slice(200).every((v) => v.status === "duplicate")).toBe(
      true,
    );
  });

  it("settles a failed chunk entry by entry for a writer that asks, and reports each found row's day as touched", async () => {
    const batch = Array.from({ length: 3 }, (_, i) => entry(i));
    let call = 0;
    const transaction = vi.fn(async () => {
      call += 1;
      if (call === 1) throw new Error("Transaction already closed");
      // The second entry fails on a fault that is no Prisma error.
      if (call === 3)
        throw Object.assign(new Error("socket hang up"), {
          code: "ECONNRESET",
        });
      return inserted(1)[0];
    });
    const db: Pick<PrismaClient, "$transaction"> = {
      $transaction: transaction as unknown as PrismaClient["$transaction"],
    };

    const verdicts = await reconcileExternalMeasurementsInChunks(
      db,
      batch,
      {},
      { onChunkFailure: "per-entry" },
    );

    expect(transaction).toHaveBeenCalledTimes(4);
    expect(verdicts.map((v) => v.status)).toEqual([
      "duplicate",
      "failed",
      "duplicate",
    ]);
    // The same failed verdict the reconciler builds: a code only from Prisma.
    expect(verdicts[1]).toEqual({
      status: "failed",
      error: { message: "socket hang up" },
    });
    for (const i of [0, 2]) {
      const v = verdicts[i]!;
      expect(v.status === "duplicate" && v.dirtyIdentities).toEqual([
        { type: "ACTIVITY_STEPS", measuredAt: batch[i]!.measuredAt },
      ]);
    }
  });

  it("reports no touched day when every chunk commits", async () => {
    const transaction = vi.fn(async () => inserted(2));
    const db: Pick<PrismaClient, "$transaction"> = {
      $transaction: transaction as PrismaClient["$transaction"],
    };
    const verdicts = await reconcileExternalMeasurementsInChunks(
      db,
      [entry(0), entry(1)],
      {},
      { onChunkFailure: "per-entry" },
    );
    expect(
      verdicts.every((v) => v.status === "duplicate" && !v.dirtyIdentities),
    ).toBe(true);
  });
});
