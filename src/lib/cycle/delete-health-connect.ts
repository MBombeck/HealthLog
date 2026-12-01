/**
 * Tombstone Health Connect cycle day-logs the Android sync found gone: a
 * record Health Connect reported deleted, or a day a re-sent record no longer
 * names. The deletion is Health Connect's, so it is a plain tombstone, not
 * Apple Health's stamp; the cycle a removed day opened goes with it, as for
 * every other day-log delete.
 */
import { tombstoneCycleDayLogs } from "./delete-by-external-ids";

/**
 * `releaseExternalId` frees the row's record id, so a flow record that moved
 * to another day can land there without meeting its old row.
 */
export function deleteHealthConnectCycleDayLogs(
  userId: string,
  rows: ReadonlyArray<{ id: string; date: string }>,
  options: { releaseExternalId?: boolean } = {},
): Promise<{ deleted: number; removedCycles: number }> {
  return tombstoneCycleDayLogs(userId, rows, () => ({
    deletedAt: new Date(),
    ...(options.releaseExternalId ? { externalId: null } : {}),
  }));
}
