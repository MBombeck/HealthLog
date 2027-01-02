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
import { decideDose, skipOrigin } from "@/lib/medications/scheduling/dose-rule";
import {
  findKeyedIntake,
  KEY_REUSED,
  undoesTakeOverSkip,
} from "@/lib/medications/scheduling/replaced-outcome";
import { holdsTake } from "@/lib/medications/scheduling/holds-take";
import {
  repeatsHeldTake,
  rollingIntervalMs,
} from "@/lib/medications/scheduling/repeats-held-take";
import { recordIntake } from "@/lib/medications/record-intake/record-intake";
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
  isAnswered,
  refuseDelegatedEdit,
  refusesUntrackedIntake,
  resolveStatusInjectionSite,
  type IntakeStatusRefusal,
  type IntakeStatusUpdate,
  type StatusUpdateEvent,
  type StatusWrite,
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

/**
 * The skip, under the slot lock and only on a live row (`slot-move.ts`), on
 * what the row holds there. It leaves a take somebody recorded alone, because
 * whoever sends it may not know that take: a card that had not caught up, a
 * queue that waited for days. Two senders do know it: one that names its
 * version, and the undo of a take, tapped after it, which puts back the skip
 * that take replaced. A skip the person records clears the automatic marker; a row that
 * stopped being taken gives its stock back in the same transaction.
 */
async function applySkip(
  ctx: StatusContext,
  data: IntakeStatusUpdate,
): Promise<IntakeStatusRefusal | StatusWrite> {
  const { user, existing, idempotencyKey } = ctx;
  const { intakeId } = data;
  let verdict = "updated" as StatusWrite["kind"];
  const row = await updateLiveRow(
    {
      userId: user.id,
      medicationId: existing.medicationId,
      id: intakeId,
      slot: existing.scheduledFor,
      seenVersion: data.expectedSyncVersion,
    },
    async (held, tx) => {
      const taken =
        decideDose(held, { outcome: "skipped", fromAppleHealth: false }) ===
        "alreadyTaken";
      if (idempotencyKey !== null && held.idempotencyKey === idempotencyKey) {
        verdict = "existing";
      } else if (ctx.actorId !== user.id && isAnswered(held)) {
        verdict = "edit";
      } else if (
        taken &&
        data.expectedSyncVersion === undefined &&
        !(await undoesTakeOverSkip(tx, held, data.takenAt))
      ) {
        verdict = "alreadyTaken";
      }
      if (verdict !== "updated") return null;
      return {
        takenAt: null,
        skipped: true,
        autoRecorded: false,
        autoMissed: false,
        // The amount belonged to the take that goes.
        doseTaken: null,
        idempotencyKey,
        ...skipOrigin(held, {
          fromAppleHealth: false,
          takenVia: ctx.takenVia,
        }),
        syncVersion: { increment: 1 },
      };
    },
    (tx) =>
      restoreForIntake({ client: tx, userId: user.id, eventId: intakeId }),
  );
  if (isRowWriteRefusal(row)) return rowWriteRefused(row);
  return { kind: verdict, row };
}

/** The snooze; it writes the medication, never the dose. */
async function applySnooze(ctx: StatusContext, data: IntakeStatusUpdate) {
  const { user, existing } = ctx;
  const { intakeId, snoozedUntil } = data;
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
 * The answer to a take or skip whose key the ledger knows, on whichever row
 * the dose is now: a take can move onto another slot's row, and the one the
 * client names is a tombstone then. A snooze writes no row and keeps no key.
 */
export async function findRepeatedStatusUpdate(
  userId: string,
  idempotencyKey: string | null,
  { intakeId, status }: IntakeStatusUpdate,
): Promise<IntakeStatusOutcome | null> {
  if (idempotencyKey === null || status === "snoozed") return null;
  const row = await findKeyedIntake(prisma, userId, idempotencyKey);
  if (!row) return null;
  const named = await prisma.medicationIntakeEvent.findFirst({
    where: { id: intakeId, userId },
    select: { medicationId: true },
  });
  if (!named) return null;
  return named.medicationId === row.medicationId
    ? { kind: "existing", row }
    : { kind: "refused", ...KEY_REUSED };
}

/**
 * A take of another time than the one its entry holds, as an entry of its own:
 * a phone without a connection took the dose of the 2nd, and that entry was
 * answered on the 4th before the phone could send it. Null for any other take.
 * Somebody else's, a pin and one that saw the entry as it is stay with it.
 */
async function recordOwnTake(
  ctx: StatusContext,
  data: IntakeStatusUpdate,
): Promise<IntakeStatusOutcome | null> {
  const { user, existing } = ctx;
  const { takenAt } = data;
  if (
    !takenAt ||
    !existing.takenAt ||
    !holdsTake(existing) ||
    ctx.actorId !== user.id ||
    data.forceSlotInstant !== undefined ||
    data.expectedSyncVersion !== undefined
  ) {
    return null;
  }
  const { medicationId, scheduledFor: named } = existing;
  const intervalMs = await rollingIntervalMs(user.id, medicationId);
  const userTz = user.timezone ?? DEFAULT_TIMEZONE;
  if (
    intervalMs === null ||
    (await repeatsHeldTake(
      { userId: user.id, medicationId, userTz, takenAt },
      { named, heldAt: existing.takenAt, intervalMs },
    ))
  ) {
    return null;
  }
  const outcome = await recordIntake(
    {
      user,
      actorId: ctx.actorId,
      medicationId,
      intakeSource: ctx.takenVia === "APP" ? "API" : "WEB",
      isDelegated: false,
      ipAddress: ctx.ipAddress,
      originDeviceToken: ctx.originDeviceToken,
    },
    {
      medicationId,
      skipped: false,
      takenAt,
      scheduledFor: named,
      injectionSite: data.injectionSite,
      idempotencyKey: ctx.idempotencyKey ?? undefined,
    },
  );
  switch (outcome.kind) {
    case "refused":
      return { status: 422, ...outcome };
    case "recorded":
      return { kind: "updated", row: outcome.event };
    // A key that a skip holds: only the same answer may come again under it.
    case "outcome_change_refused":
      return null;
    default:
      return { kind: outcome.kind, row: outcome.row };
  }
}

/** Apply the status update to the event the route found. */
export async function updateIntakeStatus(
  ctx: StatusContext,
  data: IntakeStatusUpdate,
): Promise<IntakeStatusOutcome> {
  const { user, existing } = ctx;
  const { intakeId, status } = data;

  if (refusesUntrackedIntake(existing)) return { kind: "untracked" };

  const refusal = {
    userId: user.id,
    intakeId,
    status,
    ipAddress: ctx.ipAddress,
  };
  // Whether a delegate may change what the row holds is decided under the
  // slot lock, with the write; a snooze is refused whatever it holds.
  const refused =
    ctx.actorId !== user.id && status === "snoozed"
      ? await refuseDelegatedEdit(refusal, "snooze")
      : null;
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
  if (status === "snoozed") {
    updated = await applySnooze(ctx, data);
  } else {
    const own = status === "taken" ? await recordOwnTake(ctx, data) : null;
    if (own) return own;
    const written =
      status === "skipped"
        ? await applySkip(ctx, data)
        : await applyTakenStatus({
            userId: user.id,
            intakeId,
            existing,
            takenAt: data.takenAt,
            forceSlotInstant: data.forceSlotInstant,
            resolvedInjectionSite: site.site,
            userTz: userTzForHook,
            takenVia: ctx.takenVia,
            idempotencyKey: ctx.idempotencyKey,
            expectedSyncVersion: data.expectedSyncVersion,
            mayEdit: ctx.actorId === user.id,
          });
    if (written.kind === "refused") return written;
    const { kind, row } = written;
    if (kind === "edit") return refuseDelegatedEdit(refusal, "resolved_event");
    if (kind === "alreadyTaken") {
      annotate({
        action: { name: "medication.intake.already_taken" },
        meta: { medication_id: existing.medicationId, event_id: row.id },
      });
    }
    if (kind !== "updated") return { kind, row };
    updated = row;
  }

  await recordAfterUpdate(ctx, data, updated, userTzForHook);
  startTails(ctx, status, updated);

  return { kind: "updated", row: updated };
}
