/**
 * Correct one recorded dose: `PUT /api/medications/{id}/intake/{eventId}`.
 *
 * The route authenticates (MANAGE over the `medications` section), finds the
 * live event, and parses the body; everything from the start-date floor to the
 * cross-device sync tail runs here, in the order it always ran. A correction
 * that keeps the dose on its slot edits the row in place; one that moves it
 * tombstones the original and converges onto the target slot through the
 * shared canonical-slot write.
 */
import type { MedicationIntakeEvent } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { freeInstant } from "@/lib/medications/ad-hoc-intake";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { overwriteDetails } from "@/lib/sharing/audit-details";
import type { SessionUser } from "@/lib/auth/session-user";
import type { updateIntakeEventSchema } from "@/lib/validations/medication";
import {
  consumeForIntake,
  restoreForIntake,
} from "@/lib/medications/inventory/consumption";
import { reconcileOneShotState } from "@/lib/medications/lifecycle";
import { invalidateUserMedications } from "@/lib/cache/invalidate";
import { afterDoseChange } from "@/lib/medications/after-dose-change";
import { reopenedEventOf } from "@/lib/notifications/medication-intake-recorded";
import { refreshDoseSlot } from "@/lib/medications/dose-day-refresh";
import { planFactOfDose } from "@/lib/medications/scheduling/plan-line";
import { skipOrigin } from "@/lib/medications/scheduling/dose-rule";
import {
  applyCanonicalSlotWrite,
  resolveForcedSlotForWrite,
  resolveSlotForWriteByBand,
} from "@/lib/medications/scheduling/slot-upsert";
import {
  findPinConflictRow,
  pinConflictWire,
  pinSource,
} from "@/lib/medications/scheduling/pin-conflict";
import { resolveTakeSlotForExistingRow } from "@/lib/medications/scheduling/existing-row-slot";
import {
  CHANGED_SINCE_SEEN,
  moveRowToSlot,
  updateLiveRow,
} from "@/lib/medications/scheduling/slot-move";
import { dateOnlyKey } from "@/lib/tz/date-only";
import { resolveInjectionSiteForWrite } from "@/lib/medications/injection-site-write";
import type { InjectionSiteKey } from "@/lib/medications/injection-sites";
import type { z } from "zod/v4";
import { userDayKey } from "@/lib/tz/format";

export type IntakeEventEdit = z.output<typeof updateIntakeEventSchema>;

/** A coded 422 refusal the route answers with `apiError`. */
export interface IntakeEditRefusal {
  ok: false;
  message: string;
  errorCode: string;
  /** On an occupied pin: the slot and the take that holds it. */
  meta?: ReturnType<typeof pinConflictWire>;
}

type AttributionSource = "AUTO" | "USER_PIN";

interface EditContext {
  user: Pick<SessionUser, "id" | "timezone">;
  medicationId: string;
  eventId: string;
  event: MedicationIntakeEvent;
  /** The transport of the edit: the origin of a dose it turns into a take. */
  takenVia: "WEB" | "APP";
}

/**
 * The live event a correction may edit, or null for the route's 404. A
 * tombstoned event 404s on PUT; the `deletedAt: null` filter refuses to
 * resurrect-edit a soft-deleted intake.
 */
export async function findEditableIntakeEvent(input: {
  userId: string;
  medicationId: string;
  eventId: string;
}): Promise<MedicationIntakeEvent | null> {
  const event = await prisma.medicationIntakeEvent.findFirst({
    where: { id: input.eventId, deletedAt: null },
  });
  if (
    !event ||
    event.userId !== input.userId ||
    event.medicationId !== input.medicationId
  ) {
    return null;
  }
  return event;
}

/**
 * Start-date guard on an edited `takenAt`. The schema bounds the
 * instant to a plausible absolute range; this check adds the per-medication
 * floor: a take cannot predate the day the medication starts (calendar-day
 * comparison in the user's timezone, so a take in the early hours of the
 * start day never false-rejects).
 */
async function refuseTakeBeforeStart(
  ctx: EditContext,
  data: IntakeEventEdit,
): Promise<IntakeEditRefusal | null> {
  const { user, medicationId: id, eventId } = ctx;
  if (data.takenAt instanceof Date) {
    const medication = await prisma.medication.findFirst({
      where: { id, userId: user.id },
      select: { startsOn: true },
    });
    if (medication?.startsOn) {
      const takenDay = userDayKey(data.takenAt, user.timezone);
      const startsOnDay = dateOnlyKey(medication.startsOn);
      if (takenDay < startsOnDay) {
        annotate({
          action: {
            name: "medications.intake.event.update.before-start-date",
          },
          meta: { medication_id: id, event_id: eventId },
        });
        return {
          ok: false,
          message: "takenAt is before the medication's start date",
          errorCode: "medications.intake.taken_at.before_start",
        };
      }
    }
  }
  return null;
}

/**
 * #169 — the injection site an edit sets, validated the way a new dose's site
 * is (`resolveInjectionSiteForWrite`), except that a site the write could not
 * keep is refused rather than dropped: an edit that names a site and gets back
 * a dose without one would be a silent failure. `null` clears and is always
 * allowed; `undefined` leaves the site alone.
 */
async function resolveEditedInjectionSite(
  ctx: EditContext,
  data: IntakeEventEdit,
  taken: boolean,
): Promise<
  IntakeEditRefusal | { ok: true; site: InjectionSiteKey | null | undefined }
> {
  const submitted = data.injectionSite;
  if (submitted === undefined || submitted === null) {
    return { ok: true, site: submitted };
  }
  const [medication, owner] = await Promise.all([
    prisma.medication.findFirst({
      where: { id: ctx.medicationId, userId: ctx.user.id },
      select: {
        deliveryForm: true,
        trackInjectionSites: true,
        allowedInjectionSites: true,
      },
    }),
    prisma.user.findUnique({
      where: { id: ctx.user.id },
      select: { globalExcludedInjectionSites: true },
    }),
  ]);
  const resolution = resolveInjectionSiteForWrite({
    submitted,
    taken,
    deliveryForm: medication?.deliveryForm ?? "ORAL",
    trackInjectionSites: medication?.trackInjectionSites ?? false,
    allowedInjectionSites: (medication?.allowedInjectionSites ??
      []) as InjectionSiteKey[],
    globalExcludedInjectionSites: (owner?.globalExcludedInjectionSites ??
      []) as InjectionSiteKey[],
  });
  if (resolution.kind === "ok" && resolution.site === submitted) {
    return { ok: true, site: submitted };
  }
  annotate({
    action: { name: "medication.intake.injection_site.disallowed" },
    meta: { medication_id: ctx.medicationId, event_id: ctx.eventId },
  });
  return {
    ok: false,
    message: "Injection site is not allowed for this dose",
    errorCode: "medications.intake.injection_site.disallowed",
  };
}

/**
 * Re-run window-band attribution when the edit moves `takenAt` or `skipped`,
 * so an edited time re-binds to the correct slot instead of leaving
 * `scheduledFor` stale (audit HIGH-4). Precedence:
 *   1. an explicit `scheduledFor` in the body wins (deliberate override);
 *   2. else `forceSlotInstant` pins onto a named real slot (422 if it is
 *      not a slot of this med), standalone too, no takenAt / skipped change
 *      required ("Slot zuordnen" from the ledger kebab), and the row is
 *      stamped USER_PIN so the read ledger binds it by anchor instead of
 *      degrading the off-window take back to ad-hoc;
 *   3. else an explicit `forceSlotInstant: null` UNPINS ("Zuordnung lösen"):
 *      re-attribute the take by band on its takenAt (ad-hoc when no band
 *      matches). The release is itself a deliberate binding decision, so the
 *      row KEEPS `USER_PIN` provenance ("attribution user-fixed": onto a slot
 *      OR deliberately ad-hoc). The persisted marker is what keeps the
 *      nightly slot dedup from reading the released row as the answer to
 *      the slot the user just detached it from;
 *   4. else a taken edit keeps the row's own slot when it is a real slot
 *      not ahead of the take (`resolveTakeSlotForExistingRow`: AUTO when
 *      the band agrees, USER_PIN when only the anchor holds it), and
 *      otherwise attributes by band (the take's own time on a miss →
 *      ad-hoc);
 *   5. a skip / pending edit keeps the existing `scheduledFor` anchor.
 */
async function resolveEditAttribution(
  ctx: EditContext,
  data: IntakeEventEdit,
  next: {
    nextTakenAt: Date | null;
    nextSkipped: boolean;
    takenOrSkippedChanged: boolean;
  },
): Promise<
  | IntakeEditRefusal
  | {
      ok: true;
      resolvedScheduledFor: Date | undefined;
      attributionSource: AttributionSource | undefined;
      /** The corrected time of an extra dose, beside the minute of a plan. */
      takenAt?: Date;
    }
> {
  const { user, medicationId: id, eventId } = ctx;
  const { nextTakenAt, nextSkipped, takenOrSkippedChanged } = next;
  let resolvedScheduledFor: Date | undefined = data.scheduledFor;
  let attributionSource: AttributionSource | undefined;
  if (resolvedScheduledFor === undefined) {
    if (data.forceSlotInstant !== undefined && data.forceSlotInstant !== null) {
      const forced = await resolveForcedSlotForWrite({
        userId: user.id,
        medicationId: id,
        userTz: user.timezone,
        slotInstant: data.forceSlotInstant,
      });
      if (forced === null) {
        annotate({
          action: { name: "medication.intake.force_slot.invalid" },
          meta: { medication_id: id, event_id: eventId },
        });
        return {
          ok: false,
          message:
            "forceSlotInstant is not a scheduled slot of this medication",
          errorCode: "medications.intake.force_slot.invalid",
        };
      }
      // Refuse to pin onto a slot that holds another recorded take; a skip, a
      // missed dose and an automatic record give way (`pin-conflict.ts`).
      const held = await findPinConflictRow({
        userId: user.id,
        medicationId: id,
        canonicalSlot: forced,
        incomingTakenAt: nextSkipped ? null : nextTakenAt,
        excludeEventId: eventId,
      });
      if (held) {
        annotate({
          action: { name: "medication.intake.force_slot.occupied" },
          meta: { medication_id: id, event_id: eventId },
        });
        return {
          ok: false,
          message: "forceSlotInstant already carries a recorded dose action",
          errorCode: "medications.intake.force_slot.occupied",
          meta: pinConflictWire(held),
        };
      }
      resolvedScheduledFor = forced;
      attributionSource = pinSource(forced, nextSkipped ? null : nextTakenAt);
    } else if (
      (data.forceSlotInstant === null || takenOrSkippedChanged) &&
      nextTakenAt !== null &&
      !nextSkipped
    ) {
      if (data.forceSlotInstant === null) {
        // An explicit unpin releases the row from its anchor: band on the
        // take's time, ad-hoc on a miss, and the release stays user-fixed
        // (USER_PIN).
        const attribution = await resolveSlotForWriteByBand({
          userId: user.id,
          medicationId: id,
          userTz: user.timezone,
          takenAt: nextTakenAt,
        });
        resolvedScheduledFor = attribution.slotInstant ?? nextTakenAt;
        attributionSource = "USER_PIN";
      } else {
        // A corrected time or outcome on a row keeps the dose the row names
        // (its own anchor), the same rule as the status route.
        const bound = await resolveTakeSlotForExistingRow({
          userId: user.id,
          medicationId: id,
          userTz: user.timezone,
          rowScheduledFor: ctx.event.scheduledFor,
          rowTakenAt: ctx.event.skipped ? null : ctx.event.takenAt,
          rowAttribution: ctx.event.attributionSource,
          takenAt: nextTakenAt,
        });
        if (
          bound.attributionSource === "USER_PIN" &&
          bound.slotInstant.getTime() === nextTakenAt.getTime()
        ) {
          const own = {
            userId: user.id,
            medicationId: id,
            scheduledFor: nextTakenAt,
            takenAt: nextTakenAt,
            attributionSource: bound.attributionSource,
          };
          const takenAt = new Date(await freeInstant(prisma, own, eventId));
          return {
            ok: true,
            resolvedScheduledFor: takenAt,
            attributionSource: bound.attributionSource,
            takenAt,
          };
        }
        resolvedScheduledFor = bound.slotInstant;
        attributionSource = bound.attributionSource;
      }
    } else if (data.forceSlotInstant === null) {
      // Unpin on a row that is not a confirmed take (skip / pending):
      // nothing to re-attribute, but the provenance still resets — a
      // skip / pending row anchors on its slot by construction, so there
      // is no user-fixed ad-hoc decision to persist.
      attributionSource = "AUTO";
    }
    // skip / pending edits leave `scheduledFor` on the existing anchor.
  } else {
    const taken = nextSkipped ? null : nextTakenAt;
    const named = await resolveNamedSlot(ctx, resolvedScheduledFor, taken);
    return { ok: true, ...named };
  }
  return { ok: true, resolvedScheduledFor, attributionSource };
}

/**
 * The slot an edit names in `scheduledFor`, and how the take is bound to it: by
 * the clock where that says the same, else held there. Left to the clock, 08:00
 * put on 13:01 read as missed beside an extra dose, and 13:00 put on 08:01 was
 * asked for again. A time the plan had before a change names the dose since
 * moved; one that is no dose's is stored as it came.
 */
async function resolveNamedSlot(
  { user, medicationId, event }: EditContext,
  named: Date,
  takenAt: Date | null,
): Promise<{
  resolvedScheduledFor: Date;
  attributionSource: AttributionSource | undefined;
}> {
  const isOwnInstant = named.getTime() === takenAt?.getTime();
  // An extra dose, or one released before, stays so.
  if (
    isOwnInstant &&
    event.scheduledFor.getTime() === event.takenAt?.getTime()
  ) {
    return { resolvedScheduledFor: named, attributionSource: undefined };
  }
  const of = { userId: user.id, medicationId, userTz: user.timezone };
  const slot = await resolveForcedSlotForWrite({ ...of, slotInstant: named });
  const off = slot ? Math.abs(slot.getTime() - named.getTime()) : 0;
  // Seconds beside a slot is no name of it: an extra dose stands there.
  if (!slot || (off > 0 && off <= 60_000)) {
    return {
      resolvedScheduledFor: named,
      attributionSource:
        isOwnInstant && named.getTime() !== event.scheduledFor.getTime()
          ? "AUTO"
          : undefined,
    };
  }
  if (!takenAt) {
    return { resolvedScheduledFor: slot, attributionSource: undefined };
  }
  const byClock = await resolveSlotForWriteByBand({ ...of, takenAt });
  const isPinned =
    slot.getTime() !== takenAt.getTime() &&
    slot.getTime() !== byClock.slotInstant?.getTime();
  return {
    resolvedScheduledFor: slot,
    attributionSource: isPinned ? "USER_PIN" : "AUTO",
  };
}

/**
 * The slot is unchanged — a bare in-place update can never collide with a
 * sibling row (it is its own slot). Under the slot lock like every other write
 * of the row, and what the row holds there decides what the stock owes.
 */
async function editIntakeInPlace(
  ctx: EditContext,
  data: IntakeEventEdit,
  edit: {
    /** The slot the edit was decided for, at the row's own instant. */
    slot: Date;
    attributionSource: AttributionSource | undefined;
    injectionSite: InjectionSiteKey | null | undefined;
  },
) {
  const { user, medicationId: id, eventId } = ctx;
  const { attributionSource } = edit;
  const nextOf = (row: MedicationIntakeEvent) => {
    const skipped = data.skipped ?? row.skipped;
    const takenAt = data.takenAt !== undefined ? data.takenAt : row.takenAt;
    return { skipped, takenAt: skipped ? null : takenAt };
  };
  return updateLiveRow(
    {
      userId: user.id,
      medicationId: id,
      id: eventId,
      slot: ctx.event.scheduledFor,
      seenVersion: data.expectedSyncVersion,
    },
    (row) => {
      const next = nextOf(row);
      return {
        ...(data.takenAt !== undefined && { takenAt: data.takenAt }),
        ...(data.skipped !== undefined && { skipped: data.skipped }),
        ...(edit.injectionSite !== undefined && {
          injectionSite: edit.injectionSite,
        }),
        // Binding provenance: pin / unpin / band re-attribution stamps it even
        // when the anchor itself did not move (e.g. a pin onto the slot the row
        // already sits on, or an unpin whose band re-attribution lands on the
        // same anchor).
        ...(attributionSource !== undefined && {
          attributionSource,
          ...planFactOfDose({
            slot: edit.slot,
            takenAt: next.takenAt,
            attributionSource,
          }),
        }),
        // An edit of the outcome is the person's own record.
        ...((data.takenAt !== undefined ||
          data.skipped !== undefined ||
          data.doseTaken !== undefined) && {
          autoRecorded: false,
        }),
        // A dose that was not taken before is a take the person records here
        // (`dose-rule.ts` reads its origin); a corrected time keeps the origin.
        ...(!isTaken(row) &&
          next.takenAt !== null && { takenVia: ctx.takenVia }),
        ...(next.skipped &&
          !row.skipped &&
          skipOrigin(row, {
            fromAppleHealth: false,
            takenVia: ctx.takenVia,
          })),
        doseTaken: editedAmount(data, row, next.takenAt !== null),
        // The key names the write whose outcome the row holds: another
        // outcome takes it off (`replaced-outcome.ts`), a corrected time not.
        ...((next.skipped !== row.skipped ||
          (next.takenAt === null) !== (row.takenAt === null)) && {
          idempotencyKey: null,
        }),
        // A recorded outcome is no longer an auto-miss.
        ...((next.skipped || next.takenAt !== null) && { autoMissed: false }),
        // Sync — bump the reconciliation counter on every server-side mutation
        // so the `/api/sync/changes` feed echoes a monotonic value to paired
        // clients.
        syncVersion: { increment: 1 },
      };
    },
    // Inventory follows the post-edit state: an edit that moves the row INTO
    // taken consumes; a row that stays taken keeps its stamp untouched (the
    // stamp freezes what the original take pulled, even when `unitsPerDose`
    // changed since, and a pre-stamp legacy row must not retro-consume); a row
    // edited out of taken (skip flip, takenAt cleared) refunds its stamp.
    async (tx, row) => {
      const { takenAt } = nextOf(row);
      if (takenAt === null) {
        await restoreForIntake({ client: tx, userId: user.id, eventId });
      } else if (!isTaken(row)) {
        await consumeForIntake({
          client: tx,
          userId: user.id,
          medicationId: id,
          eventId,
          intakeAt: takenAt,
        });
      }
    },
  );
}

/**
 * The amount the dose has after the edit. It belongs to its take: it goes when
 * the take does, a dose taken only now has none but the one named here, and an
 * edit that does not name one keeps what was written. Stock follows the plan's
 * units, never this text, on an edit as on a new dose.
 */
function editedAmount(
  data: Pick<IntakeEventEdit, "doseTaken">,
  row: MedicationIntakeEvent,
  taken: boolean,
): string | null {
  if (!taken) return null;
  if (data.doseTaken !== undefined) return data.doseTaken;
  return isTaken(row) ? row.doseTaken : null;
}

const isTaken = (row: { takenAt: Date | null; skipped: boolean }) =>
  row.takenAt !== null && !row.skipped;

/**
 * The edit moved the dose to a different slot. Tombstone the original row
 * (the iOS "a correction is a tombstone + re-insert" model the DELETE handler
 * documents) and route the corrected dose through the shared canonical-slot
 * upsert, which converges onto any row already at the target slot (a pending
 * REMINDER row) rather than bare-updating into an occupied slot and risking a
 * P2002 (audit HIGH-4).
 *
 * The source row's consumption stamp is refunded and the converged row
 * consumes, so the move nets exactly one consumption.
 */
async function moveIntakeToSlot(
  ctx: EditContext,
  move: {
    targetScheduledFor: Date;
    attributionSource: AttributionSource | undefined;
    nextTakenAt: Date | null;
    nextSkipped: boolean;
    wasTaken: boolean;
    injectionSite: InjectionSiteKey | null | undefined;
    doseTaken: string | null;
    seenVersion: number | undefined;
  },
) {
  const { user, medicationId: id, eventId, event } = ctx;
  const {
    targetScheduledFor,
    attributionSource,
    nextTakenAt,
    nextSkipped,
    wasTaken,
  } = move;
  // One locked transaction (`slot-move.ts`): a target slot that already
  // holds a take refuses the move and leaves the source row as it was.
  return moveRowToSlot(
    {
      userId: user.id,
      medicationId: id,
      id: eventId,
      slot: event.scheduledFor,
      target: targetScheduledFor,
      seenVersion: move.seenVersion,
    },
    (tx) =>
      applyCanonicalSlotWrite({
        client: tx,
        userId: user.id,
        medicationId: id,
        canonicalSlot: targetScheduledFor,
        takenAt: nextSkipped ? null : nextTakenAt,
        skipped: nextSkipped,
        isExplicitTaken: !nextSkipped && nextTakenAt !== null,
        isExplicitSkip: nextSkipped,
        idempotencyKey: null,
        // The converged row keeps the ORIGINAL's provenance: an Apple Health
        // dose whose time was corrected is still an Apple Health dose.
        createSource: event.source,
        takenVia: event.takenVia ?? undefined,
        attributionSource,
        // A slot move is a re-binding, not a new dose: the recorded site and
        // amount ride along unless the same edit names others (#169, #2366).
        injectionSite:
          move.injectionSite !== undefined
            ? move.injectionSite
            : (event.injectionSite as InjectionSiteKey | null),
        doseTaken: move.doseTaken,
        ...(!wasTaken && { takenVia: ctx.takenVia }),
        stockByCaller: true,
      }),
    async (tx, applied, source) => {
      await restoreForIntake({ client: tx, userId: user.id, eventId });
      // The shared slot write only ever sets a site; a clear in the same
      // edit lands here, on the converged row.
      let row = applied.row;
      if (move.injectionSite === null && row.injectionSite !== null) {
        row = await tx.medicationIntakeEvent.update({
          where: { id: row.id },
          data: { injectionSite: null, syncVersion: { increment: 1 } },
        });
      }
      // A taken source WITHOUT a stamp is a legacy row whose stock moved
      // through the old take-time hook: the refund was a no-op, so consuming
      // on the converged row would double-charge. Every other taken outcome
      // nets the move to exactly one consumption.
      if (
        nextTakenAt !== null &&
        !nextSkipped &&
        (!isTaken(source) || source.inventoryConsumption !== null)
      ) {
        await consumeForIntake({
          client: tx,
          userId: user.id,
          medicationId: id,
          eventId: applied.row.id,
          intakeAt: nextTakenAt,
        });
      }
      return row;
    },
  );
}

/** Correct one dose; the event is the live row the route found. */
export async function updateIntakeEvent(
  input: EditContext & {
    data: IntakeEventEdit;
    ipAddress: string | null;
    originDeviceToken: string | null;
  },
) {
  const { user, medicationId: id, eventId, event, takenVia } = input;
  let { data } = input;
  const ctx: EditContext = {
    user,
    medicationId: id,
    eventId,
    event,
    takenVia,
  };

  // Checked again under the lock; everything between reads this event.
  const changed = { ok: false as const, ...CHANGED_SINCE_SEEN };
  if ((data.expectedSyncVersion ?? event.syncVersion) !== event.syncVersion) {
    return changed;
  }
  const beforeStart = await refuseTakeBeforeStart(ctx, data);
  if (beforeStart) return beforeStart;

  // The post-edit state of the row (current values where the body omits a
  // field) — drives the re-attribution decision.
  let nextTakenAt = data.takenAt !== undefined ? data.takenAt : event.takenAt;
  const nextSkipped = data.skipped !== undefined ? data.skipped : event.skipped;
  const takenOrSkippedChanged =
    (data.takenAt !== undefined &&
      data.takenAt?.getTime() !== event.takenAt?.getTime()) ||
    (data.skipped !== undefined && data.skipped !== event.skipped);

  const attribution = await resolveEditAttribution(ctx, data, {
    nextTakenAt,
    nextSkipped,
    takenOrSkippedChanged,
  });
  if (!attribution.ok) return attribution;
  const { resolvedScheduledFor, attributionSource } = attribution;
  if (attribution.takenAt) {
    nextTakenAt = attribution.takenAt;
    data = { ...data, takenAt: nextTakenAt };
  }

  const siteEdit = await resolveEditedInjectionSite(
    ctx,
    data,
    nextTakenAt !== null && !nextSkipped,
  );
  if (!siteEdit.ok) return siteEdit;
  const injectionSite = siteEdit.site;

  const targetScheduledFor = resolvedScheduledFor ?? event.scheduledFor;
  const slotMoved =
    targetScheduledFor.getTime() !== event.scheduledFor.getTime();

  // Transition gate for the inventory hooks. Only an edit moving the row INTO
  // taken may consume; a row that was already taken keeps its stamp frozen (a
  // stamped row would no-op anyway, and a legacy taken row — NULL stamp, stock
  // already moved by the old hook at take time — must never retro-consume on
  // a time correction).
  const wasTaken = isTaken(event);

  const updated = !slotMoved
    ? await editIntakeInPlace(ctx, data, {
        slot: targetScheduledFor,
        attributionSource,
        injectionSite,
      })
    : await moveIntakeToSlot(ctx, {
        targetScheduledFor,
        attributionSource,
        nextTakenAt,
        nextSkipped,
        wasTaken,
        injectionSite,
        doseTaken: editedAmount(
          data,
          event,
          nextTakenAt !== null && !nextSkipped,
        ),
        seenVersion: data.expectedSyncVersion,
      });
  if (updated === "changedSinceSeen") return changed;
  if (updated === "gone") {
    return {
      ok: false as const,
      status: 404,
      message: "Intake event not found",
      errorCode: "medications.notFound",
    };
  }
  if (updated === "occupied") {
    const held = await findPinConflictRow({
      userId: user.id,
      medicationId: id,
      canonicalSlot: targetScheduledFor,
      incomingTakenAt: null,
      excludeEventId: eventId,
    });
    return {
      ok: false as const,
      message: "The slot the dose would move to already holds a take",
      errorCode: "medications.intake.force_slot.occupied",
      ...(held && { meta: pinConflictWire(held) }),
    };
  }

  await auditLog("medication.intake.update", {
    userId: user.id,
    ipAddress: input.ipAddress,
    // What the correction moved. A dose edit changes when a dose is
    // recorded as taken, which is exactly what a clinician reads back.
    details: {
      eventId,
      medicationId: id,
      ...overwriteDetails({
        before: {
          scheduledFor: event.scheduledFor,
          takenAt: event.takenAt,
          skipped: event.skipped,
          injectionSite: event.injectionSite,
          doseTaken: event.doseTaken,
        },
        after: {
          scheduledFor: updated.scheduledFor,
          takenAt: updated.takenAt,
          skipped: updated.skipped,
          injectionSite: updated.injectionSite,
          doseTaken: updated.doseTaken,
        },
      }),
    },
  });

  annotate({
    action: {
      name: "medication.intake.update",
      entity_type: "intake_event",
      entity_id: eventId,
    },
    meta: { medication_id: id },
  });

  // Bust per-user medications + compliance + achievement caches so the next
  // read reflects the edited event.
  invalidateUserMedications(user.id);

  // Refresh the rows derived from both the old + new scheduledFor day-keys
  // when the dose moved across a day boundary (band re-attribution can move
  // it as well as an explicit edit); if the slot is unchanged the second call
  // collapses to a no-op upsert.
  await refreshDoseSlot({
    userId: user.id,
    medicationId: id,
    scheduledFor: event.scheduledFor,
    tz: user.timezone,
  });
  if (slotMoved) {
    await refreshDoseSlot({
      userId: user.id,
      medicationId: id,
      scheduledFor: targetScheduledFor,
      tz: user.timezone,
    });
  }

  // Re-evaluate the one-shot active flag. A skip-flip on the single live
  // intake of a one-shot medication should reactivate it (the dose is no
  // longer logged), and the reverse case should deactivate again. No-op for
  // non-one-shot medications.
  await reconcileOneShotState(prisma, id, user.id);

  // (#22) — silent cross-device intake sync: an edited dose must reconcile on
  // the user's other iOS devices too. Coalesced per user, best-effort — never
  // affects the response.
  afterDoseChange({
    scope: "intakes",
    userId: user.id,
    originDeviceToken: input.originDeviceToken,
    // A take or skip reverted, or moved off its slot: that slot is open
    // again on the other devices.
    recorded: reopenedEventOf(event, updated),
  });

  return { ok: true as const, row: updated };
}
