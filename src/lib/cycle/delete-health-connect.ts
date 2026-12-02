/**
 * Tombstone Health Connect cycle day-logs the Android sync found gone: a
 * record Health Connect reported deleted, or a day a re-sent record no longer
 * names. The cycle a removed day opened goes with it, as for every other
 * day-log delete.
 *
 * The deletion is the source's, not the person's, so it carries the source
 * stamp (`appleHealthDeletedAt` equal to `deletedAt`, the column named for
 * the first source that had one; the row's `source` says which): a record
 * re-created on the phone writes its day again, while a day the person
 * deleted in HealthLog stays deleted (`deletedInHealthLog`,
 * `HcCycleWriter`).
 */
import { appleHealthDeletion as sourceDeletion } from "@/lib/sync/tombstone-repost";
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
    ...sourceDeletion(),
    ...(options.releaseExternalId ? { externalId: null } : {}),
  }));
}
