/**
 * The set reconciler over a batch of any size, one transaction per chunk, for
 * a writer whose entries need not land together: every verdict is its
 * entry's own, and a failed one is returned, not thrown.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { getEvent } from "@/lib/logging/context";
import {
  errorVerdict,
  reconcileExternalMeasurement,
  reconcileExternalMeasurements,
} from "@/lib/measurements/reconcile-external-measurement";
import type {
  ExternalMeasurementWrite,
  MeasurementReconciliationOptions,
  MeasurementReconciliationVerdict,
} from "@/lib/measurements/reconcile-contract";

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
   * is answered `failed` and every other one lands. It gives up on the rest
   * of the batch when a statement ran into a lock or its timeout, or when
   * two entries in a row found no database (`writeFailureKind`). Those entries are `failed` too, and the phone sends them again.
   */
  onChunkFailure?: "fail" | "per-entry";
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
      const failed = errorVerdict(err);
      const code = failed.status === "failed" ? failed.error.code : undefined;
      getEvent()?.addWarning(
        `measurement reconcile chunk failed: ${slice.length} entries${code ? ` (${code})` : ""}${onChunkFailure === "per-entry" ? ", settled one by one" : ""}`,
      );
      if (onChunkFailure === "fail") {
        for (let i = 0; i < slice.length; i++) verdicts.push(failed);
        continue;
      }
      // P2028 is the chunk's own time limit, not a lock: its entries may well
      // fit one by one.
      const kindOf = (v: MeasurementReconciliationVerdict) =>
        v.status === "failed" ? v.error.kind : undefined;
      const giveUp = () => {
        while (verdicts.length < batch.length) verdicts.push(failed);
        return verdicts;
      };
      if (kindOf(failed) === "busy" && code !== "P2028") return giveUp();
      let unreachable = false;
      for (const desired of slice) {
        const verdict = await db
          .$transaction(
            (tx) => reconcileExternalMeasurement(tx, desired, options),
            { timeout: CHUNK_TIMEOUT_MS },
          )
          .catch(errorVerdict);
        // The chunk's commit may have landed with only its answer lost, so
        // the row this entry now finds as its own may be the chunk's write:
        // its day is reported as touched, to be recomputed once too often
        // rather than never.
        verdicts.push(
          verdict.status === "duplicate"
            ? {
                ...verdict,
                dirtyIdentities: [
                  ...(verdict.dirtyIdentities ?? []),
                  { type: desired.type, measuredAt: desired.measuredAt },
                ],
              }
            : verdict,
        );
        const kind = kindOf(verdict);
        if (kind === "busy") return giveUp();
        if (kind === "unreachable" && unreachable) return giveUp();
        unreachable = kind === "unreachable";
      }
    }
  }
  return verdicts;
}
