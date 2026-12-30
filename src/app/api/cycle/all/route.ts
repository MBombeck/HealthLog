/**
 * `DELETE /api/cycle/all` — one-click cycle hard-delete purge.
 *
 * Distinct from the per-row soft-delete (`DELETE /api/cycle/day-logs/{id}`,
 * which leaves a tombstone for the sync feed): this HARD-deletes every
 * cycle row the user owns — day-logs (and their symptom links, by cascade),
 * menstrual cycles, predictions, the cycle audit trail, the cycle
 * reminder-delivery rows in every delivery ledger, and the stored answers to
 * cycle writes — so no dated
 * reproductive trace survives in Postgres (the post-Dobbs threat model). The
 * `CycleProfile` row is left in place (gate + settings keep working) but its
 * intent-revealing fields — goal + cycle/period/luteal priors, and the
 * pregnancy or postpartum state — are reset to neutral defaults, so no
 * reproductive intent survives either. Model-written text whose prompt read the
 * cycle (status notes, the cached briefing, written period summaries) goes too;
 * it is written again without it. Coach conversations and what the Coach
 * remembers are the person's own record and stay, as do backups; the dialog
 * says so. A batch, a forecast or a model still working on the old data writes
 * nothing afterwards (`deletion-guard.ts`).
 *
 * The feed is reset in the same transaction (`stampSyncReset`), so a paired
 * client drops its mirror of the purged rows on its next pull. The instant of
 * the purge stays on the profile, so a sync does not bring the days back
 * where the source allows telling (`stored-data.ts`).
 *
 * NOT gated: switching cycle tracking off leaves the data stored, and that is
 * when a person wants it gone. Owner-scoped. The purge action itself IS
 * audited (written after the transaction, so it survives) — its `details`
 * carry only counts, no reproductive content.
 */
import { NextRequest } from "next/server";

import { invalidateUserHealthContext } from "@/lib/cache/invalidate";
import { apiHandler, requireAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { apiSuccess, getClientIp } from "@/lib/api-response";
import { purgeHealthContextAiText } from "@/lib/consent/withdrawal";
import { PREGNANCY_CLEARED } from "@/lib/cycle/pregnancy-store";
import { enqueueWalletRefresh } from "@/lib/emergency-card/wallet-pass/queues";
import { cycleDeletionMark, nextDeletionMark } from "@/lib/cycle/stored-data";
import { stampSyncReset } from "@/lib/sync/reset";
import { withUserRowLock } from "@/lib/user-row-lock";

/** The reminders whose delivery rows date a period or a fertile window. */
const CYCLE_EVENTS = [
  "CYCLE_PERIOD_SOON",
  "CYCLE_PERIOD_CONFIRM",
  "CYCLE_FERTILE_SOON",
];

export const DELETE = apiHandler(async (request: NextRequest) => {
  const { user } = await requireAuth();

  // Hard delete in a transaction. Symptom links cascade off the day-log
  // delete (the schema's onDelete: Cascade). Order child-before-parent for
  // the rows that don't cascade.
  // Under the account's row lock: two purges at once take turns, so each
  // leaves a later mark than the one before.
  const cleared = await withUserRowLock(user.id, async (tx) => {
    const dayLogs = await tx.cycleDayLog.deleteMany({
      where: { userId: user.id },
    });
    // Per-user custom symptoms carry an intent-revealing free-text label
    // (encrypted at rest). A purge that promises "nothing reproductive
    // persists" must drop them too; their links cascade off the row delete.
    const customSymptoms = await tx.cycleSymptom.deleteMany({
      where: { userId: user.id },
    });
    const predictions = await tx.cyclePrediction.deleteMany({
      where: { userId: user.id },
    });
    const cycles = await tx.menstrualCycle.deleteMany({
      where: { userId: user.id },
    });
    // The cycle audit trail carries dated reproductive-adjacent details
    // (period boundaries, the AVOID_PREGNANCY goal-nudge, goal changes). A
    // purge that promises "nothing reproductive persists" must clear it too.
    // The purge's own audit row is written AFTER this transaction, so it
    // survives (counts only, no reproductive content).
    // Through the owner's function: the audit log is append-only for the
    // app (migration 0569), which erases exactly these rows.
    const [auditRows] = await tx.$queryRaw<{ count: number }[]>`
      SELECT "audit_logs_erase_cycle"(${user.id}) AS count`;
    // The shared push-attempts ledger holds dated cycle reminder-delivery
    // rows (eventType + createdAt) for up to 90 days — drop the cycle ones.
    // The relay's ledger names the device, not the record, so it is cleared for
    // this account and for whoever its cycle reminders were sent to.
    const eventType = { in: CYCLE_EVENTS };
    const pushRows = await tx.pushAttempt.deleteMany({
      where: { recordUserId: user.id, eventType },
    });
    const recipients = await tx.notificationEgressAuthorization.findMany({
      where: { recordUserId: user.id, eventType },
      distinct: ["recipientUserId"],
      select: { recipientUserId: true },
    });
    await tx.notificationEgressAuthorization.deleteMany({
      where: { recordUserId: user.id, eventType },
    });
    await tx.pushRelayDelivery.deleteMany({
      where: {
        eventType,
        device: {
          userId: {
            in: [user.id, ...recipients.map((r) => r.recipientUserId)],
          },
        },
      },
    });
    // A stored answer to a cycle entry holds the entry, note included, and a
    // retry would show it again. A guardian's cells name this record in the key.
    await tx.idempotencyKey.deleteMany({
      where: {
        path: { startsWith: "/api/cycle/" },
        OR: [{ userId: user.id }, { key: { startsWith: user.id } }],
      },
    });
    // Reset the reproductive INTENT carried on the profile (goal + cycle/period/
    // luteal priors) to neutral defaults so a purge leaves no intent-revealing
    // state, while keeping the row so the gate + settings keep working. The
    // pregnancy or postpartum state goes with it: left behind it kept the
    // emergency card, the report and the Coach saying "pregnant".
    const dataDeletedAt = new Date();
    const dataDeletionMark = nextDeletionMark(
      await cycleDeletionMark(tx, user.id),
      dataDeletedAt,
    );
    await tx.cycleProfile.upsert({
      where: { userId: user.id },
      create: { userId: user.id, dataDeletedAt, dataDeletionMark },
      update: {
        goal: "GENERAL_HEALTH",
        typicalCycleLength: null,
        typicalPeriodLength: null,
        lutealPhaseLength: null,
        ...PREGNANCY_CLEARED,
        dataDeletedAt,
        dataDeletionMark,
      },
    });
    const aiText = await purgeHealthContextAiText(tx, user.id);
    // The rows are gone without tombstones (a tombstone would keep the dated
    // trace the purge exists to remove), so a paired client that mirrored
    // them could never learn of it from the feed. Reset the feed in the same
    // transaction: every cursor issued before now answers `cursorExpired`
    // with reason `sync_reset`, and the client rebuilds without the rows.
    await stampSyncReset(tx, user.id);
    return {
      dayLogs: dayLogs.count,
      customSymptoms: customSymptoms.count,
      predictions: predictions.count,
      cycles: cycles.count,
      auditRows: auditRows.count,
      pushRows: pushRows.count,
      aiTexts: aiText.statusNotes + aiText.briefing + aiText.narratives,
    };
  });

  await auditLog("cycle.purge", {
    userId: user.id,
    ipAddress: getClientIp(request),
    details: cleared,
  });

  // The purge removes every row the cached cycle context was built on —
  // evict the analytics bucket.
  invalidateUserHealthContext(user.id);

  // The emergency card names a pregnancy.
  await enqueueWalletRefresh(user.id);

  annotate({
    action: { name: "cycle.purge" },
    meta: cleared,
  });

  return apiSuccess({ purged: true, ...cleared });
});
