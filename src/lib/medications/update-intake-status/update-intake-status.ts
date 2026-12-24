/**
 * Mark, skip or snooze one intake event: `POST /api/medications/intake`.
 *
 * The route authenticates (WRITE over the `medications` section), parses the
 * body and answers the schema refusal and the 404; the record-only rule, the
 * delegated refusals, the injection site, the status write and every tail
 * after it run here, in the order they always ran. Everything downstream
 * addresses the RECORD: the cross-device intake sync wakes the OWNER's iOS
 * devices, the web-clear closes the OWNER's pending dose reminder and
 * rewrites the OWNER's badge, and the compliance rollup recomputes the
 * OWNER's day. The owner is told who marked the dose at the end.
 */
import type { MedicationIntakeEvent } from "@/generated/prisma/client";
import { findKeyedIntake } from "@/lib/medications/record-intake/write";
import { holdsTake } from "@/lib/medications/scheduling/holds-take";
import { snoozeData } from "@/lib/medications/snooze-scope";
import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import type { SessionUser } from "@/lib/auth/session-user";
import { DEFAULT_TIMEZONE } from "@/lib/tz/resolver";
import { invalidateUserMedications } from "@/lib/cache/invalidate";
import { refreshDoseSlot } from "@/lib/medications/dose-day-refresh";
import { restoreForIntake } from "@/lib/medications/inventory/consumption";
import { afterDoseChange } from "@/lib/medications/after-dose-change";
import { recordedEventOf } from "@/lib/notifications/medication-intake-recorded";
import { notifyDelegatedIntake } from "@/lib/notifications/delegated-intake";
import {
  refuseDelegatedChange,
  refusesUntrackedIntake,
  resolveStatusInjectionSite,
  type IntakeStatusRefusal,
  type IntakeStatusUpdate,
  type StatusUpdateEvent,
} from "./admission";
import { applyTakenStatus, rowWriteRefused } from "./take";
import {
  isRowWriteRefusal,
  updateLiveRow,
} from "@/lib/medications/scheduling/slot-move";
import { resolveSnoozeMinutes } from "@/lib/validations/notification-prefs";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

interface StatusContext {
  user: Pick<SessionUser, "id" | "timezone">;
  actorId: string;
  existing: StatusUpdateEvent;
  ipAddress: string | null;
  originDeviceToken: string | null;
  takenVia: "WEB" | "APP";
  /** The request's `Idempotency-Key`, which a take or skip keeps on its row. */
  idempotencyKey: string | null;
}

type UpdatedRow = MedicationIntakeEvent;

export type IntakeStatusOutcome =
  | IntakeStatusRefusal
  | { kind: "untracked" }
  /** A dose somebody recorded first, or this very request seen before. */
  | { kind: "alreadyTaken" | "existing"; row: MedicationIntakeEvent }
  | { kind: "updated"; row: UpdatedRow | null };

/** The owner's snooze length in minutes, from the notification prefs. */
async function snoozeMinutesOf(userId: string): Promise<number> {
  const row = await prisma.user.findUnique({
    where: { id: userId },
    select: { notificationPrefs: true },
  });
  return resolveSnoozeMinutes(row?.notificationPrefs ?? null);
}

/** The skip and the snooze; the take has its own module. */
async function applySkipOrSnooze(ctx: StatusContext, data: IntakeStatusUpdate) {
  const { user, existing } = ctx;
  const { intakeId, status, snoozedUntil } = data;
  if (status === "skipped") {
    // Under the slot lock and only on a live row (`slot-move.ts`). A skip
    // the person records clears the automatic marker; the row stopped being
    // taken, so its consumption stamp is refunded in the same transaction.
    return updateLiveRow(
      {
        userId: user.id,
        medicationId: existing.medicationId,
        id: intakeId,
        slot: existing.scheduledFor,
      },
      () => ({
        takenAt: null,
        skipped: true,
        autoRecorded: false,
        autoMissed: false,
        idempotencyKey: ctx.idempotencyKey,
        syncVersion: { increment: 1 },
      }),
      (tx) =>
        restoreForIntake({ client: tx, userId: user.id, eventId: intakeId }),
    );
  }
  // snoozed: snoozedUntil lives on the Medication row. Without an explicit
  // instant the deferral is the person's own snooze length (default 30
  // minutes), the same value Telegram's button and the web card use.
  const until =
    snoozedUntil ??
    new Date(Date.now() + (await snoozeMinutesOf(user.id)) * 60_000);
  await prisma.medication.update({
    where: { id: existing.medicationId },
    data: snoozeData(until),
  });
  return prisma.medicationIntakeEvent.findUnique({
    where: { id: intakeId },
  });
}

/**
 * The audit row, the event, the caches and the rollup rows of the day the
 * event sat on and, after a slot move, of the day it moved to.
 */
async function recordAfterUpdate(
  ctx: StatusContext,
  data: IntakeStatusUpdate,
  updated: UpdatedRow | null,
  userTzForHook: string,
): Promise<void> {
  const { user, existing } = ctx;
  const { intakeId, status } = data;
  await auditLog("medications.intake.update", {
    userId: user.id,
    ipAddress: ctx.ipAddress,
    details: { intakeId, status },
  });

  annotate({
    action: { name: "medications.intake.update" },
    meta: { intakeId, status },
  });

  // Bust the medications + compliance + achievement
  // caches for this user so the next read reflects the dose change.
  invalidateUserMedications(user.id);

  // Refresh the persistent compliance rollup row for
  // the affected day so the next read after the cache miss returns
  // the up-to-date `(scheduled, taken, skipped)` tuple. Best-effort:
  // a populator failure annotates ops without blocking the response.
  await refreshDoseSlot({
    userId: user.id,
    medicationId: existing.medicationId,
    scheduledFor: existing.scheduledFor,
    tz: userTzForHook,
  });
  // A slot move re-binds the dose onto a DIFFERENT instant,
  // possibly a different local day. Recompute the target day too, or the
  // source day self-corrects while the destination keeps its stale tuple.
  const movedTo = updated?.scheduledFor;
  if (movedTo && movedTo.getTime() !== existing.scheduledFor.getTime()) {
    await refreshDoseSlot({
      userId: user.id,
      medicationId: existing.medicationId,
      scheduledFor: movedTo,
      tz: userTzForHook,
    });
  }
}

/** The tails that never affect the response. */
function startTails(
  ctx: StatusContext,
  status: IntakeStatusUpdate["status"],
  updated: UpdatedRow | null,
): void {
  const { user, existing } = ctx;
  // (#22) — silent cross-device intake sync. Wake the user's OTHER
  // iOS devices so a running Live Activity / Home-Screen widget reconciles
  // the dose state changed here. APNs-only, best-effort, coalesced per user:
  // the canonical row is already persisted, so a sync-push miss never
  // affects the response. The originating device (the one that POSTed) is
  // excluded via its `X-Device-Id` (= registered `Device.token`).
  afterDoseChange({
    scope: "intakes",
    userId: user.id,
    originDeviceToken: ctx.originDeviceToken,
    recorded:
      status !== "snoozed" && updated
        ? recordedEventOf(updated, ctx.takenVia)
        : undefined,
  });

  // "Somebody else marked your dose". The helper refuses on self and
  // on a snooze, resolves both names itself, and never throws.
  //
  // Fire and forget, like every neighbour above. The dispatcher awaits each
  // channel in the cascade, so an unreachable one would have added its whole
  // timeout to the caregiver's request — the person standing next to the
  // patient waiting for a dose to register. The helper never throws, and the
  // owner learning a moment later is the right trade against the tick being
  // slow. The integration test already polls the ledger rather than relying on
  // the await, so nothing about the proof weakens.
  fireAndForget(
    () =>
      notifyDelegatedIntake({
        ownerId: user.id,
        actorId: ctx.actorId,
        medicationId: existing.medicationId,
        status,
      }),
    { action: "notification.delegated_intake.send" },
  );
}

/**
 * The dose a take or skip under this key already wrote, on whichever row it
 * landed: a take can move onto another slot's row, and the one the client
 * names is a tombstone then. A snooze writes no row and keeps no key.
 */
export async function findRepeatedStatusUpdate(
  userId: string,
  idempotencyKey: string | null,
  { intakeId, status }: IntakeStatusUpdate,
): Promise<IntakeStatusOutcome | null> {
  if (idempotencyKey === null || status === "snoozed") return null;
  const row = await findKeyedIntake({
    userId,
    idempotencyKey,
    medication: { intakeEvents: { some: { id: intakeId } } },
  });
  return row && { kind: "existing", row };
}

/** Apply the status update to the event the route found. */
export async function updateIntakeStatus(
  ctx: StatusContext,
  data: IntakeStatusUpdate,
): Promise<IntakeStatusOutcome> {
  const { user, existing } = ctx;
  const { intakeId, status } = data;

  if (refusesUntrackedIntake(existing)) return { kind: "untracked" };

  const refused = await refuseDelegatedChange({
    userId: user.id,
    actorId: ctx.actorId,
    existing,
    intakeId,
    status,
    changesNothing:
      status === "taken" &&
      holdsTake(existing) &&
      data.injectionSite === undefined &&
      data.forceSlotInstant === undefined,
    ipAddress: ctx.ipAddress,
  });
  if (refused) return refused;

  const site = await resolveStatusInjectionSite({
    userId: user.id,
    existing,
    injectionSite: data.injectionSite,
    status,
  });
  if (site.kind === "refused") return site;

  const userTzForHook = user.timezone ?? DEFAULT_TIMEZONE;

  let updated: UpdatedRow | null;
  if (status === "taken") {
    const taken = await applyTakenStatus({
      userId: user.id,
      intakeId,
      existing,
      takenAt: data.takenAt,
      forceSlotInstant: data.forceSlotInstant,
      resolvedInjectionSite: site.site,
      userTz: userTzForHook,
      takenVia: ctx.takenVia,
      idempotencyKey: ctx.idempotencyKey,
    });
    if (taken.kind === "refused") return taken;
    if (taken.kind === "alreadyTaken") {
      annotate({
        action: { name: "medication.intake.already_taken" },
        meta: { medication_id: existing.medicationId, event_id: taken.row.id },
      });
      return taken;
    }
    updated = taken.row;
  } else {
    const written = await applySkipOrSnooze(ctx, data);
    if (isRowWriteRefusal(written)) return rowWriteRefused(written);
    updated = written;
  }

  await recordAfterUpdate(ctx, data, updated, userTzForHook);
  startTails(ctx, status, updated);

  return { kind: "updated", row: updated };
}
