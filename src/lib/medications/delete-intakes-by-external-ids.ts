/**
 * Tombstone the Apple Health dose records the iPhone app reports as deleted
 * (`DELETE /api/medications/intake/by-external-ids`), matched on the
 * HealthKit dose-event UUID the bulk intake route stored as `externalId`.
 *
 * Only a dose Apple Health recorded goes. One the person recorded in
 * HealthLog, which the Health record merely joined, keeps its row, its time
 * and its stock and loses the dose-event id (`outlivesHealth`,
 * `scheduling/dose-rule.ts`). So does a take whose origin is not on record,
 * and a skip the person recorded over the Health dose.
 *
 * Each deleted event goes the way `DELETE /api/medications/{id}/intake/{eventId}`
 * (`deleteIntakeEvent`) takes one: its inventory stamp is refunded, the row
 * is soft-deleted (`deletedAt` + `syncVersion`, so the sync feed carries the
 * tombstone), the derived rows of its day are refreshed, and a one-shot
 * medication whose only dose this was becomes active again. The caches are
 * evicted and the other devices told once for the whole batch rather than
 * per event.
 *
 * The tombstone is stamped as Apple Health's deletion, so a later re-post of
 * the dose event (it came back in HealthKit) lands as a new dose and takes
 * its stock again. A dose deleted in HealthLog (`deleteIntakeEvent`) is the
 * other case: its re-post is refused per entry (`skipped`, reason
 * `deleted_in_healthlog`). That is decided at the ingest, not by the index: the unique
 * on `(user_id, external_id)` (migration 0239) stays partial over live rows,
 * so the tombstone never blocks the ledger itself (an undo or a restore of
 * the deleted row still lands), only the re-import of the same Apple Health
 * dose event (`tombstone-repost.ts`).
 */
import { prisma } from "@/lib/db";
import { restoreForIntake } from "@/lib/medications/inventory/consumption";
import { reconcileOneShotState } from "@/lib/medications/lifecycle";
import { refreshDoseSlot } from "@/lib/medications/dose-day-refresh";
import { afterDoseChange } from "@/lib/medications/after-dose-change";
import { noteHealthDeletions } from "@/lib/medications/merge/sent-doses";
import { outlivesHealth } from "@/lib/medications/scheduling/dose-rule";
import {
  slotLockKey,
  withSlotLock,
} from "@/lib/medications/scheduling/slot-lock";
import { appleHealthDeletion } from "@/lib/sync/tombstone-repost";

export async function deleteAppleHealthIntakes(
  user: { id: string; timezone: string | null },
  externalIds: readonly string[],
  /** The calling device (`x-device-id`), which needs no push about itself. */
  originDeviceToken: string | null,
): Promise<number> {
  if (externalIds.length === 0) return 0;
  await noteHealthDeletions(user.id, externalIds);
  const events = await prisma.medicationIntakeEvent.findMany({
    where: {
      userId: user.id,
      // Not confined to `source = APPLE_HEALTH` like the other families: a
      // dose event that converged onto a pre-minted slot row keeps that
      // row's source and carries the dose-event id, and only an Apple Health
      // entry of the bulk route can set an intake's `externalId` (the route
      // takes one solely with `source: "APPLE_HEALTH"`). The id is the
      // provenance here, as in `getAppleHealthDoseFreshness`.
      externalId: { in: [...externalIds] },
      deletedAt: null,
    },
    select: {
      id: true,
      medicationId: true,
      scheduledFor: true,
      externalId: true,
    },
    orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
  });

  let deleted = 0;
  const medications = new Set<string>();
  for (const event of events) {
    // Serialised with every take of the slot and re-read under the lock, so a
    // take the person records meanwhile is not removed with the Health record.
    const key = slotLockKey({
      userId: user.id,
      medicationId: event.medicationId,
      slot: event.scheduledFor,
    });
    const gone = await withSlotLock(prisma, key, async (tx) => {
      const row = await tx.medicationIntakeEvent.findFirst({
        where: { id: event.id, externalId: event.externalId, deletedAt: null },
      });
      if (!row) return false;
      const stays = outlivesHealth(row);
      if (!stays) {
        await restoreForIntake({
          client: tx,
          userId: user.id,
          eventId: row.id,
        });
      }
      await tx.medicationIntakeEvent.update({
        where: { id: row.id },
        data: {
          ...(stays ? { externalId: null } : appleHealthDeletion()),
          syncVersion: { increment: 1 },
        },
      });
      return !stays;
    });
    if (!gone) continue;
    deleted += 1;
    medications.add(event.medicationId);
    await refreshDoseSlot({
      userId: user.id,
      medicationId: event.medicationId,
      scheduledFor: event.scheduledFor,
      tz: user.timezone,
    });
  }
  if (deleted === 0) return 0;

  for (const medicationId of medications) {
    await reconcileOneShotState(prisma, medicationId, user.id);
  }
  // The widget count and a pending Live Activity on the other devices change.
  afterDoseChange({
    scope: "intakes",
    userId: user.id,
    originDeviceToken,
  });
  return deleted;
}
