/**
 * A "taken" status update on one intake row. The row already names its dose,
 * so the take keeps that slot (`resolveTakeSlotForExistingRow`): confirming
 * the injection site, re-marking a row, or marking an overdue reminder row as
 * taken never moves the dose off its slot by the clock time of the request.
 * A row that already holds a take keeps it (`alreadyTaken`): only an injection
 * site sent without a time is added to it. `forceSlotInstant` pins onto a
 * named real slot (422 if it is not one).
 */
import { annotate } from "@/lib/logging/context";
import { planFactOfDose } from "@/lib/medications/scheduling/plan-line";
import { slotOfPin } from "@/lib/medications/scheduling/named-slot";
import { applyCanonicalSlotWrite } from "@/lib/medications/scheduling/slot-upsert";
import { decideDose } from "@/lib/medications/scheduling/dose-rule";
import { takeBeforeMove } from "@/lib/medications/scheduling/take-before-move";
import { holdsTake } from "@/lib/medications/scheduling/holds-take";
import { resolveTakeSlotForExistingRow } from "@/lib/medications/scheduling/existing-row-slot";
import {
  consumeForIntake,
  restoreForIntake,
} from "@/lib/medications/inventory/consumption";
import {
  CHANGED_SINCE_SEEN,
  isRowWriteRefusal,
  moveRowToSlot,
  updateLiveRow,
  type RowWriteRefusal,
} from "@/lib/medications/scheduling/slot-move";
import type { InjectionSiteValue } from "@/lib/validations/medication";
import {
  findPinConflictRow,
  pinConflictWire,
  pinSource,
} from "@/lib/medications/scheduling/pin-conflict";
import {
  isAnswered,
  type IntakeStatusRefusal,
  type StatusUpdateEvent,
  type StatusWrite,
} from "./admission";

interface TakeInput {
  userId: string;
  intakeId: string;
  existing: StatusUpdateEvent;
  takenAt: Date | undefined;
  forceSlotInstant: Date | undefined;
  resolvedInjectionSite: InjectionSiteValue | null;
  userTz: string;
  takenVia: "WEB" | "APP";
  /** The key the write keeps on the row; null for a client that sent none. */
  idempotencyKey: string | null;
  /** The version of the row the client saw, when it named one. */
  expectedSyncVersion: number | undefined;
  /** The owner; anybody else only marks a dose that is still open. */
  mayEdit: boolean;
}

interface TargetSlot {
  slot: Date;
  /** Undefined leaves the stored provenance as it is. */
  attributionSource: "AUTO" | "USER_PIN" | undefined;
}

async function targetSlotOf(
  input: TakeInput,
  resolvedTakenAt: Date,
): Promise<TargetSlot | IntakeStatusRefusal> {
  const { userId, existing, intakeId, forceSlotInstant, userTz } = input;
  if (forceSlotInstant !== undefined) {
    const forced = await slotOfPin({
      userId,
      medicationId: existing.medicationId,
      userTz,
      slotInstant: forceSlotInstant,
    });
    if (forced === null) {
      annotate({
        action: { name: "medication.intake.force_slot.invalid" },
        meta: { medication_id: existing.medicationId, intake_id: intakeId },
      });
      return {
        kind: "refused",
        message: "forceSlotInstant is not a scheduled slot of this medication",
        status: 422,
        errorCode: "medications.intake.force_slot.invalid",
      };
    }
    // Refused on a slot that holds a take, the way every pin is, the dose's
    // own too.
    const held = await findPinConflictRow({
      userId,
      medicationId: existing.medicationId,
      canonicalSlot: forced,
      // A pin that names no time repeats no take.
      incomingTakenAt: holdsTake(existing)
        ? (input.takenAt ?? null)
        : resolvedTakenAt,
    });
    if (held) return { ...OCCUPIED, meta: pinConflictWire(held) };
    return {
      slot: forced,
      attributionSource: pinSource(forced, resolvedTakenAt),
    };
  }
  const bound = await resolveTakeSlotForExistingRow({
    userId,
    medicationId: existing.medicationId,
    userTz,
    rowScheduledFor: existing.scheduledFor,
    rowTakenAt: existing.skipped ? null : existing.takenAt,
    takenAt: resolvedTakenAt,
  });
  return {
    slot: bound.slotInstant,
    attributionSource: bound.attributionSource,
  };
}

const OCCUPIED = {
  kind: "refused",
  message: "The slot the dose would move to already holds a take",
  status: 422,
  errorCode: "medications.intake.force_slot.occupied",
} as const;

/** The refusal of a by-id write that found its row gone or its slot taken. */
export function rowWriteRefused(reason: RowWriteRefusal): IntakeStatusRefusal {
  if (reason === "changedSinceSeen") {
    return { kind: "refused", ...CHANGED_SINCE_SEEN };
  }
  return reason === "occupied"
    ? OCCUPIED
    : {
        kind: "refused",
        message: "Intake event not found",
        status: 404,
        errorCode: "medications.notFound",
      };
}

/**
 * The take on the row's own slot, under the slot lock and only on a live row,
 * so a take racing an undo never lands on the tombstone. `documents` and
 * `pins` say the person means this very dose; any other take is one more
 * record of it and follows the one rule for a dose (`dose-rule.ts`): a take
 * somebody recorded stays as it is, also when it landed a moment ago.
 */
async function takeInPlace(
  input: TakeInput,
  take: {
    takenAt: Date;
    /** The slot decided for, at the row's own instant. */
    slot: Date;
    attributionSource: TargetSlot["attributionSource"];
    /** Adds the injection site to the recorded take; nothing else moves. */
    documents: boolean;
    pins: boolean;
  },
): Promise<IntakeStatusRefusal | StatusWrite> {
  const { userId, intakeId, existing, resolvedInjectionSite, takenVia } = input;
  const { idempotencyKey } = input;
  let verdict = "updated" as StatusWrite["kind"] | RowWriteRefusal;
  const row = await updateLiveRow(
    {
      userId,
      medicationId: existing.medicationId,
      id: intakeId,
      slot: existing.scheduledFor,
      seenVersion: input.expectedSyncVersion,
    },
    (held) => {
      const decision = decideDose(held, {
        outcome: "taken",
        fromAppleHealth: false,
      });
      const repeats = decision !== "apply" && !take.documents;
      if (idempotencyKey !== null && held.idempotencyKey === idempotencyKey) {
        verdict = "existing";
        return null;
      }
      if (repeats && !take.pins) {
        verdict = "alreadyTaken";
        // Recorded here too, in the transaction that answers it.
        return decision === "claim"
          ? { takenVia, syncVersion: { increment: 1 } }
          : null;
      }
      // A pin onto the slot the take is on already: refused, or nothing to do
      // when it names the very time.
      if (repeats) {
        const same = held.takenAt?.getTime() === input.takenAt?.getTime();
        verdict = same ? "alreadyTaken" : "occupied";
        return null;
      }
      if (!input.mayEdit && isAnswered(held)) {
        verdict = "edit";
        return null;
      }
      // The take the site belongs to was undone meanwhile.
      if (take.documents && decision === "apply") {
        verdict = "changedSinceSeen";
        return null;
      }
      return {
        takenAt: take.documents ? held.takenAt : take.takenAt,
        skipped: false,
        // The person confirmed it; no longer automatic, and no longer a miss.
        autoRecorded: false,
        autoMissed: false,
        // A new take is for the plan's amount: this route takes no other.
        ...(!take.documents && { doseTaken: null }),
        ...(decision !== "alreadyTaken" && { takenVia }),
        ...(!take.documents && { idempotencyKey }),
        ...(take.attributionSource !== undefined && {
          attributionSource: take.attributionSource,
          ...planFactOfDose(take),
        }),
        syncVersion: { increment: 1 },
        ...(resolvedInjectionSite !== null && {
          injectionSite: resolvedInjectionSite,
        }),
      };
    },
    async (tx, held) => {
      if (verdict !== "updated") return;
      // Consume on the genuine pending→taken (or skipped→taken)
      // transition; the stamp keeps a racing replay exactly-once, and a
      // pre-v1.16.10 taken row (no stamp, stock moved by the legacy hook)
      // must never retro-consume.
      if (held.takenAt === null || held.skipped) {
        await consumeForIntake({
          client: tx,
          userId,
          medicationId: existing.medicationId,
          eventId: intakeId,
          intakeAt: take.takenAt,
        });
      }
      await tx.medication.update({
        where: { id: existing.medicationId },
        data: { snoozedUntil: null },
      });
    },
  );
  if (isRowWriteRefusal(row)) return rowWriteRefused(row);
  return isRowWriteRefusal(verdict)
    ? rowWriteRefused(verdict)
    : { kind: verdict, row };
}

/**
 * The take re-attributed to a different slot: tombstone the source row and
 * route the dose through the shared canonical-slot upsert, in one locked
 * transaction (`slot-move.ts`). A target slot that already holds a take
 * refuses the move and leaves the source row as it was.
 *
 * The source row's consumption stamp is refunded and the converged row
 * consumes: a slot move is a re-binding of one real dose, so the stock nets
 * exactly one consumption.
 */
async function moveTake(
  input: TakeInput,
  resolvedTakenAt: Date,
  targetScheduledFor: Date,
  wasTaken: boolean,
  attributionSource: TargetSlot["attributionSource"],
) {
  const { userId, intakeId, existing, resolvedInjectionSite } = input;
  const medicationId = existing.medicationId;
  return moveRowToSlot(
    {
      userId,
      medicationId,
      id: intakeId,
      slot: existing.scheduledFor,
      target: targetScheduledFor,
      // Answered by somebody else since it was read: not this take's to move.
      seenVersion: existing.syncVersion,
    },
    (tx) =>
      applyCanonicalSlotWrite({
        client: tx,
        userId,
        medicationId,
        canonicalSlot: targetScheduledFor,
        takenAt: resolvedTakenAt,
        skipped: false,
        isExplicitTaken: true,
        isExplicitSkip: false,
        idempotencyKey: input.idempotencyKey,
        // The row the dose lands on says which transport wrote it, like
        // every other writer: the app's Bearer call `API`, the browser `WEB`.
        createSource: input.takenVia === "APP" ? "API" : "WEB",
        attributionSource,
        takenVia: input.takenVia,
        // A slot move is a re-binding, not a new dose: the original row's
        // site and a take's own amount survive when the toggle carries none.
        injectionSite:
          resolvedInjectionSite ??
          (existing.injectionSite as InjectionSiteValue | null),
        doseTaken: wasTaken ? existing.doseTaken : null,
        stockByCaller: true,
      }),
    async (tx, applied, source) => {
      await restoreForIntake({ client: tx, userId, eventId: intakeId });
      await tx.medication.update({
        where: { id: medicationId },
        data: { snoozedUntil: null },
      });
      // A taken source WITHOUT a stamp is a pre-v1.16.10 row whose stock
      // moved through the legacy hook: the refund was a no-op, so consuming
      // on the target would double-charge.
      if (!wasTaken || source.inventoryConsumption !== null) {
        await consumeForIntake({
          client: tx,
          userId,
          medicationId,
          eventId: applied.row.id,
          intakeAt: resolvedTakenAt,
        });
      }
      return applied.row;
    },
  );
}

/**
 * Record the take, in place or on the slot it now binds to. `alreadyTaken`
 * when somebody recorded the dose first: nothing was written, the row is
 * theirs. A recorded time is corrected on the edit route, never here.
 */
export async function applyTakenStatus(
  input: TakeInput,
): Promise<IntakeStatusRefusal | StatusWrite> {
  const { existing, takenAt, forceSlotInstant, expectedSyncVersion } = input;
  const pins = forceSlotInstant !== undefined;
  // A "taken" on a taken row that brings only the injection site documents
  // the dose (the site confirmed after the tap) and is not a new take.
  const documents =
    holdsTake(existing) &&
    takenAt === undefined &&
    !pins &&
    input.resolvedInjectionSite !== null;
  // Confirming a dose that has a time already, the automatic one included,
  // keeps it unless the take names another.
  const wasTaken = existing.takenAt !== null && !existing.skipped;
  const resolvedTakenAt =
    takenAt ?? (wasTaken ? existing.takenAt : null) ?? new Date();
  const inPlace = (
    attributionSource: TargetSlot["attributionSource"],
    slot = existing.scheduledFor,
  ) =>
    takeInPlace(input, {
      takenAt: resolvedTakenAt,
      slot,
      attributionSource,
      documents,
      pins,
    });
  if (holdsTake(existing) && !pins) return inPlace(undefined);

  // The move below reads the row as `existing` was.
  if ((expectedSyncVersion ?? existing.syncVersion) !== existing.syncVersion) {
    return rowWriteRefused("changedSinceSeen");
  }
  if (!input.mayEdit && isAnswered(existing)) return inPlace(undefined);
  const target = await targetSlotOf(input, resolvedTakenAt);
  if ("kind" in target) return target;
  if (!pins && !wasTaken) {
    const taken = await takeBeforeMove({
      userId: input.userId,
      medicationId: existing.medicationId,
      slot: target.slot,
      exceptId: input.intakeId,
    });
    if (taken) return { kind: "alreadyTaken", row: taken };
  }
  if (target.slot.getTime() === existing.scheduledFor.getTime()) {
    return inPlace(target.attributionSource, target.slot);
  }
  const moved = await moveTake(
    input,
    resolvedTakenAt,
    target.slot,
    wasTaken,
    target.attributionSource,
  );
  // The row changed since it was read: what it holds now decides.
  if (moved === "changedSinceSeen" && !pins) return inPlace(undefined);
  if (isRowWriteRefusal(moved)) return rowWriteRefused(moved);
  return { kind: "updated", row: moved };
}
