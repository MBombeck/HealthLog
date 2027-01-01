/**
 * The sleep sessions of a Health Connect export as whole nights, beside
 * `import.ts`.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import {
  importRevives,
  type RecordWriteOrigin,
} from "@/lib/sync/tombstone-repost";

import { hcExternalId } from "./mapper";
import { HC_SOURCE } from "./pending";
import { hcInt, type HealthConnectDb } from "./reader";
import { releasedRow } from "./released-rows";
import {
  isKnownSleepStage,
  mapHealthConnectSleepStage,
} from "./sleep-stage-map";

/** Ids per statement. */
const LIFT_ROWS = 1000;

/**
 * Which of `sessions` (by row id) have stages, and whether any stage is a
 * classified one. Empty when the export holds no readable stages.
 */
export async function stagedSessions(
  hc: HealthConnectDb,
  sessions: ReadonlyMap<number, unknown>,
): Promise<Map<number, boolean>> {
  const staged = new Map<number, boolean>();
  if (
    !hc.usable("sleep_stages_table", [
      "parent_key",
      "stage_start_time",
      "stage_end_time",
      "stage_type",
    ])
  ) {
    return staged;
  }
  for (const row of await hc.all(
    "SELECT parent_key AS k, group_concat(DISTINCT stage_type) AS types FROM sleep_stages_table GROUP BY parent_key",
  )) {
    const key = hcInt(row.k);
    if (key === null || !sessions.has(key)) continue;
    const types = String(row.types ?? "")
      .split(",")
      .map((t) => Number(t));
    staged.set(
      key,
      types.some((t) => isKnownSleepStage(t)),
    );
  }
  return staged;
}

/**
 * Lift the deletion of every night a file the person imports holds, before
 * its stages are written. A stage is keyed by where it starts, so a night the
 * file holds with moved stages would leave the old ones behind as the
 * person's deletions: they would hold their instants against the file's
 * stages, and keep the phone's next revision of the night out. They become
 * rows Health Connect took back. A stage the file holds unmoved is left to
 * the sink, which brings it back with what the person wrote on it.
 */
export async function liftNightDeletions(
  prisma: PrismaClient,
  userId: string,
  origin: RecordWriteOrigin,
  hc: HealthConnectDb,
  sessions: ReadonlyMap<number, { uuid: string; end: number }>,
  staged: ReadonlyMap<number, boolean>,
): Promise<void> {
  const uuids = new Set([...sessions.values()].map((s) => s.uuid));
  const deleted = await prisma.measurement.findMany({
    where: {
      userId,
      source: HC_SOURCE,
      type: "SLEEP_DURATION",
      deletedAt: { not: null },
      externalId: { startsWith: "hc:" },
    },
    select: {
      id: true,
      externalId: true,
      measuredAt: true,
      sleepStage: true,
      deletedAt: true,
    },
  });
  const key = (externalId: string | null, end: number, stage: string | null) =>
    `${externalId}|${end}|${stage}`;
  const moved = new Map<string, string>();
  for (const row of deleted) {
    if (!importRevives(row, origin)) continue;
    if (!uuids.has(row.externalId?.split(":")[1] ?? "")) continue;
    moved.set(
      key(row.externalId, row.measuredAt.getTime(), row.sleepStage),
      row.id,
    );
  }
  if (moved.size === 0) return;
  for (const [rowId, { uuid, end }] of sessions) {
    if (!staged.has(rowId))
      moved.delete(key(hcExternalId(uuid), end, "ASLEEP"));
  }
  if (staged.size > 0) {
    for await (const batch of hc.batches(
      "SELECT parent_key AS k, stage_start_time AS s, stage_end_time AS e, stage_type AS t FROM sleep_stages_table",
    )) {
      for (const row of batch) {
        const rowId = hcInt(row.k) ?? -1;
        const session = sessions.get(rowId);
        const start = hcInt(row.s);
        const end = hcInt(row.e);
        const type = hcInt(row.t);
        if (!session || start === null || end === null || type === null) {
          continue;
        }
        const mapped = mapHealthConnectSleepStage(
          type,
          staged.get(rowId) ?? false,
        );
        if ("skip" in mapped) continue;
        moved.delete(key(hcExternalId(session.uuid, start), end, mapped.stage));
      }
    }
  }
  const ids = [...moved.values()];
  for (let at = 0; at < ids.length; at += LIFT_ROWS) {
    await underMeasurementLock(prisma, userId, (tx) =>
      tx.measurement.updateMany({
        where: {
          userId,
          id: { in: ids.slice(at, at + LIFT_ROWS) },
          deletedAt: { not: null },
        },
        data: { ...releasedRow(), deletedByPersonAt: null },
      }),
    );
  }
}
