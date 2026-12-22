/**
 * The set reconciler over a batch of any size, one transaction per chunk, for
 * a writer whose entries need not land together: every verdict is its
 * entry's own, and a failed one is returned, not thrown.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { getEvent } from "@/lib/logging/context";
import {
  reconcileExternalMeasurement,
  reconcileExternalMeasurements,
  type ExternalMeasurementWrite,
  type MeasurementReconciliationOptions,
  type MeasurementReconciliationVerdict,
} from "@/lib/measurements/reconcile-external-measurement";

/** Entries one chunk transaction settles; the account's lock is held per chunk. */
export const RECONCILE_CHUNK_SIZE = 200;

const CHUNK_TIMEOUT_MS = 60_000;

export interface ReconcileInChunksOptions {
  chunk?: number;
  /**
   * What a chunk whose transaction fails (a timeout, a lock wait, a dropped
   * connection) answers. `fail` (the importers) counts each of its entries
   * as failed and goes on with the next chunk, so one slow stretch of an
   * import does not cost the rest of it. `per-entry` (the phone's batch)
   * settles that chunk's entries again one transaction each, as they were
   * before they were settled in sets, so only an entry that fails on its own
   * is answered `failed` and every other one lands.
   */
  onChunkFailure?: "fail" | "per-entry";
}

function failedVerdict(err: unknown): MeasurementReconciliationVerdict {
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? String((err as { code: unknown }).code)
      : undefined;
  return {
    status: "failed",
    error: {
      message: err instanceof Error ? err.message : String(err),
      ...(code ? { code } : {}),
    },
  };
}

export async function reconcileExternalMeasurementsInChunks(
  db: Pick<PrismaClient, "$transaction">,
  batch: readonly ExternalMeasurementWrite[],
  options: MeasurementReconciliationOptions = {},
  {
    chunk = RECONCILE_CHUNK_SIZE,
    onChunkFailure = "fail",
  }: ReconcileInChunksOptions = {},
): Promise<MeasurementReconciliationVerdict[]> {
  const verdicts: MeasurementReconciliationVerdict[] = [];
  for (let at = 0; at < batch.length; at += chunk) {
    const slice = batch.slice(at, at + chunk);
    try {
      verdicts.push(
        ...(await db.$transaction(
          (tx) => reconcileExternalMeasurements(tx, slice, options),
          { timeout: CHUNK_TIMEOUT_MS },
        )),
      );
    } catch (err) {
      const failed = failedVerdict(err);
      const code = failed.status === "failed" ? failed.error.code : undefined;
      getEvent()?.addWarning(
        `measurement reconcile chunk failed: ${slice.length} entries${code ? ` (${code})` : ""}${onChunkFailure === "per-entry" ? ", settled one by one" : ""}`,
      );
      if (onChunkFailure === "fail") {
        for (let i = 0; i < slice.length; i++) verdicts.push(failed);
        continue;
      }
      for (const desired of slice) {
        verdicts.push(
          await db
            .$transaction(
              (tx) => reconcileExternalMeasurement(tx, desired, options),
              { timeout: CHUNK_TIMEOUT_MS },
            )
            .catch(failedVerdict),
        );
      }
    }
  }
  return verdicts;
}
