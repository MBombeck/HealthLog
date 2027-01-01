/**
 * Which slot one bulk intake entry binds to.
 *
 * Taken writes attribute through the window-band engine (the SAME minter the
 * read ledger + the compliance % consume) and the shared named-slot rule, so
 * a bulk-synced take binds to a slot identically to the single-route write. The optional
 * `forceSlotInstant` pins an off-window take onto a named real slot. Pending
 * echoes and skips carry no take to attribute by, so they keep the canonical
 * anchor snap that binds them to the projector/worker-minted slot row.
 */
import { resolveNamedSlotForWrite } from "@/lib/medications/scheduling/skip-slot";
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
  slotHeldByAnotherDose,
  takeRepeatedBy,
} from "@/lib/medications/scheduling/extra-dose";
import { isTakenAsNeeded } from "@/lib/medications/scheduling/take-among-plans";
import {
  bindNamedTake,
  pinnedOpenRollingDose,
} from "@/lib/medications/scheduling/named-slot";
import type { BulkIntakeEntry } from "./batch-state";

export interface EntryAttribution {
  canonicalSlot: Date | null;
  /**
   * Binding provenance: USER_PIN on the forced path, AUTO on a band
   * decision. Pending echoes / skips carry no decision (undefined → the
   * upsert leaves an existing USER_PIN untouched).
   */
  attributionSource: "AUTO" | "USER_PIN" | undefined;
  /**
   * Set when the band slot is held by a different dose and this take is
   * recorded unscheduled; it must not converge onto any slot row.
   */
  heldByAnotherDose: boolean;
}

interface EntryContext {
  user: Pick<SessionUser, "id" | "timezone">;
  entry: BulkIntakeEntry;
  incomingScheduledFor: Date;
}

/**
 * A per-entry refusal. An occupied pin also says what holds the slot, the
 * way an `alreadyTaken` entry does.
 */
interface EntryRefusal {
  reason: string;
  held?: ReturnType<typeof pinConflictWire>;
}

async function attributePin(
  ctx: EntryContext,
  forceSlotInstant: Date,
): Promise<EntryAttribution | EntryRefusal> {
  const { user, entry } = ctx;
  const canonicalSlot = await resolveForcedSlotForWrite({
    userId: user.id,
    medicationId: entry.medicationId,
    userTz: user.timezone,
    slotInstant: forceSlotInstant,
  });
  if (canonicalSlot === null) {
    const open = await pinnedOpenRollingDose({
      userId: user.id,
      medicationId: entry.medicationId,
      userTz: user.timezone,
      takenAt: entry.takenAt as Date,
      pin: forceSlotInstant,
    });
    if (open) return attributeTake(ctx, open);
    // Mirrors the single route's 422 (`medications.intake.force_slot
    // .invalid`) as a per-entry skip so one bad pin never fails the
    // batch.
    return { reason: "force_slot_invalid" };
  }
  // Refuse to pin onto a slot that holds a recorded take; a skip, a missed
  // dose and an automatic record give way (`pin-conflict.ts`). Per-entry skip,
  // mirroring the single route's 422 `medications.intake.force_slot.occupied`.
  const held = await findPinConflictOfNewTake({
    userId: user.id,
    medicationId: entry.medicationId,
    canonicalSlot,
    incomingTakenAt: entry.takenAt ?? null,
  });
  if (held) {
    return { reason: "force_slot_occupied", held: pinConflictWire(held) };
  }
  return {
    canonicalSlot,
    attributionSource: pinSource(canonicalSlot, entry.takenAt ?? null),
    heldByAnotherDose: false,
  };
}

const isSameInstant = (a: Date, b: Date) =>
  Math.abs(a.getTime() - b.getTime()) < 1_000;

/**
 * The take recorded here that the entry of Apple Health repeats. A copy
 * belongs to that take, never to a dose of another plan. Where doses are taken
 * when needed, one minutes off may be a second one: it is an extra dose.
 */
async function repeatedTake({
  user,
  entry,
}: EntryContext): Promise<{ slot: Date; isCopy: boolean } | null> {
  const takenAt = entry.takenAt as Date;
  if (entry.externalId === undefined) return null;
  const found = await takeRepeatedBy({
    userId: user.id,
    medicationId: entry.medicationId,
    takenAt,
    externalId: entry.externalId,
    scheduledFor: entry.scheduledFor ?? null,
  });
  if (!found) return null;
  const { slot, joined } = found;
  const isCopy =
    !joined &&
    (isSameInstant(slot, takenAt) ||
      !(await isTakenAsNeeded(user.id, entry.medicationId)));
  return { slot, isCopy };
}

async function attributeTake(
  ctx: EntryContext,
  pin?: Date,
): Promise<EntryAttribution> {
  const { user, entry } = ctx;
  const takenAt = entry.takenAt as Date;
  // A pin names its dose; the clock must not hand it to a neighbour.
  const bandSlot = pin
    ? null
    : (
        await resolveSlotForWriteByBand({
          userId: user.id,
          medicationId: entry.medicationId,
          userTz: user.timezone,
          takenAt,
        })
      ).slotInstant;
  // A named slot binds the way it does on the single route: behind the take
  // however late, ahead of it within the hour or from the slot's window on
  // (`named-slot.ts`).
  const bound = await bindNamedTake({
    userId: user.id,
    medicationId: entry.medicationId,
    userTz: user.timezone,
    takenAt,
    bandSlot,
    namedSlot: pin ?? entry.scheduledFor,
    pinned: pin !== undefined,
    external: entry.externalId !== undefined,
    takenVia: "APP",
  });
  const repeated = pin ? null : await repeatedTake(ctx);
  // Exactly: an extra dose stands a millisecond beside the slot of its minute.
  if (repeated && +repeated.slot !== +(bound.canonicalSlot ?? NaN)) {
    return repeated.isCopy
      ? {
          canonicalSlot: repeated.slot,
          // The row keeps the binding it has.
          attributionSource: undefined,
          heldByAnotherDose: false,
        }
      : {
          canonicalSlot: null,
          attributionSource: "USER_PIN",
          heldByAnotherDose: true,
        };
  }
  let canonicalSlot = bound.canonicalSlot;
  let heldByAnotherDose = bound.heldByAnotherDose === true;
  // An external dose record (a HealthKit dose event) whose band slot
  // already carries a different recorded dose is an extra dose, not a
  // correction of that one. Converging would overwrite the slot's
  // take last-write-wins and the extra dose would exist nowhere; it is
  // recorded as its own unscheduled dose instead.
  if (
    canonicalSlot !== null &&
    entry.externalId !== undefined &&
    (await slotHeldByAnotherDose({
      userId: user.id,
      medicationId: entry.medicationId,
      canonicalSlot,
      takenAt,
      externalId: entry.externalId,
      scheduledFor: entry.scheduledFor ?? null,
      userTz: user.timezone,
    }))
  ) {
    canonicalSlot = null;
    heldByAnotherDose = true;
  }
  return {
    canonicalSlot,
    attributionSource: bound.attributionSource,
    heldByAnotherDose,
  };
}

/**
 * The slot of one entry, or the per-entry skip reason of a bad pin. The
 * write flags say what the entry is: an offline-sync replay echoes a PENDING
 * projection (no `takenAt`, `skipped:false`) for a slot the user may already
 * have actioned; an explicit `takenAt` or `skipped:true` is a real user
 * action and applies last-write-wins.
 */
export async function attributeEntry(
  ctx: EntryContext,
  flags: { isExplicitTaken: boolean; isExplicitSkip: boolean },
): Promise<EntryAttribution | EntryRefusal> {
  const { user, entry, incomingScheduledFor } = ctx;
  if (flags.isExplicitTaken && entry.forceSlotInstant !== undefined) {
    return attributePin(ctx, entry.forceSlotInstant);
  }
  if (flags.isExplicitTaken) {
    return attributeTake(ctx);
  }
  // A skip and a pending echo. The phone posts its reminder actions here; the
  // slot is resolved so the row the projector or the worker already made for
  // it is updated, not doubled. With no slot named the moment of the write
  // finds its dose by the band it falls into, as a take does.
  return {
    canonicalSlot: await resolveNamedSlotForWrite({
      userId: user.id,
      medicationId: entry.medicationId,
      userTz: user.timezone,
      instant: incomingScheduledFor,
      skip: flags.isExplicitSkip,
    }),
    attributionSource: undefined,
    heldByAnotherDose: false,
  };
}
