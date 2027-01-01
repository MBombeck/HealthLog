/**
 * Which slot a dose posted to `POST /api/medications/{id}/intake` binds to,
 * and the binding provenance it records.
 *
 * Window-band slot attribution (replacing the wide ±6h `snapToleranceMs`
 * nearest-snap). The take is bound to a slot by membership in that slot's
 * configurable dose window — the SAME bands the read ledger + the compliance
 * % consume, so the three surfaces can never disagree. A take that lands in
 * no window is ad-hoc (`canonicalSlot` null) and records as a standalone
 * "taken now" row; PRN meds always insert standalone. Resolved BEFORE the
 * idempotency/dedup window so a scheduled dose routes through the slot upsert
 * (which is itself the dedup).
 *
 *   - SKIP: a skip is logged against a slot deliberately (it carries no
 *     `takenAt` to attribute by), so it keeps the canonical `scheduledFor`
 *     snap that binds it to the slot's pending REMINDER row.
 *   - TAKEN: attribute by `takenAt` band membership. The optional
 *     `forceSlotInstant` pins an off-window take onto a chosen real slot
 *     ("diesem Slot zuordnen?"); a pin that is not a real slot is a 422.
 */
import { resolveNamedSlotForWrite } from "@/lib/medications/scheduling/skip-slot";
import { annotate } from "@/lib/logging/context";
import type { SessionUser } from "@/lib/auth/session-user";
import {
  findPinConflictOfNewTake,
  pinConflictWire,
  pinSource,
} from "@/lib/medications/scheduling/pin-conflict";
import {
  resolveForcedSlotForWrite,
  resolveSlotForWriteByBand,
} from "@/lib/medications/scheduling/slot-upsert";
import {
  bindNamedTake,
  pinnedOpenRollingDose,
} from "@/lib/medications/scheduling/named-slot";

/** A coded 422 refusal the route answers with `apiError`. */
export interface IntakeWriteRefusal {
  kind: "refused";
  message: string;
  errorCode: string;
  /** On an occupied pin: the slot and the take that holds it. */
  meta?: ReturnType<typeof pinConflictWire>;
}

export type AttributionSource = "AUTO" | "USER_PIN";

export interface IntakeAttribution {
  kind: "attributed";
  canonicalSlot: Date | null;
  /**
   * USER_PIN on the forced "diesem Slot zuordnen" path, AUTO when band
   * attribution decided. Skips carry no binding decision (undefined → column
   * untouched/default).
   */
  attributionSource: AttributionSource | undefined;
  /** The named slot is held by an earlier dose (`named-slot.ts`). */
  heldByAnotherDose?: true;
}

interface AttributionInput {
  user: Pick<SessionUser, "id" | "timezone">;
  medicationId: string;
  skipped: boolean;
  scheduledFor: Date | undefined;
  forceSlotInstant: Date | undefined;
  /** A take recorded as an extra dose outside the plan. */
  extraDose?: boolean;
  resolvedTakenAt: Date | null;
  incomingScheduledFor: Date;
}

async function attributeSkip(input: AttributionInput): Promise<Date | null> {
  // With no slot named, `incomingScheduledFor` is the moment of the skip,
  // which finds its dose by the band it falls into, as a take does.
  return resolveNamedSlotForWrite({
    userId: input.user.id,
    medicationId: input.medicationId,
    userTz: input.user.timezone,
    instant: input.incomingScheduledFor,
    skip: true,
  });
}

async function attributePin(
  input: AttributionInput,
  forceSlotInstant: Date,
): Promise<IntakeAttribution | IntakeWriteRefusal> {
  const { user, medicationId: id, resolvedTakenAt } = input;
  const canonicalSlot = await resolveForcedSlotForWrite({
    userId: user.id,
    medicationId: id,
    userTz: user.timezone,
    slotInstant: forceSlotInstant,
  });
  if (canonicalSlot === null) {
    const open =
      resolvedTakenAt !== null &&
      (await pinnedOpenRollingDose({
        userId: user.id,
        medicationId: id,
        userTz: user.timezone,
        takenAt: resolvedTakenAt,
        pin: forceSlotInstant,
      }));
    if (open) return attributeTake(input, open);
    annotate({
      action: { name: "medication.intake.force_slot.invalid" },
      meta: { medication_id: id },
    });
    return {
      kind: "refused",
      message: "forceSlotInstant is not a scheduled slot of this medication",
      errorCode: "medications.intake.force_slot.invalid",
    };
  }
  // Refuse to pin onto a slot that holds a recorded take; a skip, a missed
  // dose and an automatic record give way (`pin-conflict.ts`).
  const held = await findPinConflictOfNewTake({
    userId: user.id,
    medicationId: id,
    canonicalSlot,
    incomingTakenAt: resolvedTakenAt ?? null,
  });
  if (held) {
    annotate({
      action: { name: "medication.intake.force_slot.occupied" },
      meta: { medication_id: id },
    });
    return {
      kind: "refused",
      message: "forceSlotInstant already carries a recorded dose action",
      errorCode: "medications.intake.force_slot.occupied",
      meta: pinConflictWire(held),
    };
  }
  const attributionSource = pinSource(canonicalSlot, resolvedTakenAt ?? null);
  return { kind: "attributed", canonicalSlot, attributionSource };
}

async function attributeTake(
  input: AttributionInput,
  pin?: Date,
): Promise<IntakeAttribution> {
  const {
    user,
    medicationId: id,
    scheduledFor,
    resolvedTakenAt,
    incomingScheduledFor,
  } = input;
  // A non-skip write on this route always carries a `takenAt` (defaulted to
  // now), so `resolvedTakenAt` is non-null here; the fallback only guards the
  // type.
  const takenAt = resolvedTakenAt ?? incomingScheduledFor;
  // A pin names its dose; the clock must not hand it to a neighbour.
  const bandSlot = pin
    ? null
    : (
        await resolveSlotForWriteByBand({
          userId: user.id,
          medicationId: id,
          userTz: user.timezone,
          takenAt,
        })
      ).slotInstant;
  // The client can NAME the dose it is recording (the Verlauf ledger's
  // "Genommen", the card's take of an open dose, the app on every write), and
  // a named real slot outranks the band when the take counts for it: behind
  // the take however late, ahead of it within the hour or from the slot's
  // window on. The one rule both intake routes share (`named-slot.ts`).
  const bound = await bindNamedTake({
    userId: user.id,
    medicationId: id,
    userTz: user.timezone,
    takenAt,
    bandSlot,
    namedSlot:
      pin ?? (scheduledFor === undefined ? undefined : incomingScheduledFor),
    pinned: pin !== undefined,
    // Without a name the route asks for the open doses itself.
    ...(scheduledFor && { takenVia: "WEB" }),
  });
  return { kind: "attributed", ...bound };
}

/** The slot the dose binds to, or the coded refusal of a bad pin. */
export async function resolveIntakeAttribution(
  input: AttributionInput,
): Promise<IntakeAttribution | IntakeWriteRefusal> {
  if (input.skipped) {
    return {
      kind: "attributed",
      canonicalSlot: await attributeSkip(input),
      attributionSource: undefined,
    };
  }
  if (input.forceSlotInstant !== undefined) {
    return attributePin(input, input.forceSlotInstant);
  }
  // An extra dose answers no slot. Stored as a released pin (USER_PIN on its
  // own instant), so no reader binds it to a band afterwards either.
  if (input.extraDose === true) {
    return {
      kind: "attributed",
      canonicalSlot: null,
      attributionSource: "USER_PIN",
    };
  }
  return attributeTake(input);
}
