/**
 * The row a dose posted to `POST /api/medications/{id}/intake` lands on: the
 * replay and dedup answers, the canonical slot write, the convergence probe
 * onto a row already on the named instant, or the standalone insert. Each
 * settles the stock of the dose with the row.
 */
import type { MedicationIntakeEvent, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  createAdHocIntake,
  type AdHocIntakeData,
} from "@/lib/medications/ad-hoc-intake";
import {
  createAdHocTake,
  namesDose,
  takeOfSameTap,
} from "@/lib/medications/ad-hoc-take";
import type { InjectionSiteKey } from "@/lib/medications/injection-sites";
import { sameTapAs } from "@/lib/medications/scheduling/as-needed-take";
import { holdsTake } from "@/lib/medications/scheduling/holds-take";
import { retryLostRace } from "@/lib/medications/scheduling/slot-lock";
import { claimTake } from "@/lib/medications/scheduling/slot-move";
import {
  applyCanonicalSlotWrite,
  mayConvergeOntoSuppliedSlot,
  type ApplyCanonicalSlotWriteResult,
} from "@/lib/medications/scheduling/slot-upsert";
import { isTakenAsNeeded } from "@/lib/medications/scheduling/take-among-plans";
import type { AttributionSource } from "./attribution";

type IntakeRow = MedicationIntakeEvent | ApplyCanonicalSlotWriteResult["row"];

export interface IntakeWrite {
  userId: string;
  medicationId: string;
  canonicalSlot: Date | null;
  attributionSource: AttributionSource | undefined;
  scheduledFor: Date | undefined;
  skipped: boolean;
  idempotencyKey: string | undefined;
  resolvedTakenAt: Date | null;
  incomingScheduledFor: Date;
  intakeSource: "API" | "WEB";
  isDelegated: boolean;
  resolvedInjectionSite: InjectionSiteKey | null;
  resolvedDoseTaken: string | null;
  /** The named slot is held by an earlier dose: do not converge onto it. */
  heldByAnotherDose?: true;
}

/**
 * `slotInstant` is the slot the answered row is on, null for a row on no
 * slot (an ad-hoc take, an extra dose): what the route answers as
 * `slotInstant`.
 */
export type IntakeWriteResult =
  | { kind: "existing"; row: MedicationIntakeEvent; slotInstant: Date | null }
  | { kind: "outcome_change_refused" }
  | {
      kind: "alreadyTaken";
      row: MedicationIntakeEvent;
      slotInstant: Date | null;
    }
  | {
      kind: "written";
      event: IntakeRow;
      slotInstant: Date | null;
    };

/** Where a take posted by this transport came from. */
export const takenViaOf = (source: IntakeWrite["intakeSource"]) =>
  source === "WEB" ? "WEB" : "APP";

type ReplayedIntake = Extract<
  IntakeWriteResult,
  { kind: "existing" } | { kind: "alreadyTaken" }
>;

/**
 * The dose a write repeats, when no slot answers it: the same dose recorded
 * less than a minute from it (a double tap, a retried request), also where each
 * tap has a key of its own in the body. Such a take that names a dose too far
 * ahead, and a skip with a key, are known by the key alone (`record-intake.ts`).
 *
 * The repeat is judged on what a row records, never on when the row was
 * created: a live take of the same kind with its take time within a minute,
 * or a live skip with its anchor within a minute. A row created a moment ago
 * that records nothing (a pending slot the same request or the page load
 * projected), a take undone a moment ago, and a take logged for two hours
 * earlier are not this dose, and answering with one of them stored nothing
 * behind a success. An extra dose repeats only an extra dose, a plain take
 * only a plain take, and either only a row on its own instant (no slot).
 *
 * A repeated take answers `alreadyTaken`, like a repeat the slot write or the
 * new-take rule finds, and only while it is there (`claimTake`).
 */
export async function findReplayedIntake(
  write: IntakeWrite,
): Promise<ReplayedIntake | null> {
  const { userId, medicationId: id, skipped } = write;
  // A scheduled dose converges onto its slot row, whose write answers its
  // own repeats under the slot lock.
  // A skip on the instant it names can be one of a dose taken when needed,
  // whose row stands on no slot.
  const isOnSlot =
    write.canonicalSlot !== null &&
    !(
      skipped &&
      write.canonicalSlot.getTime() === write.incomingScheduledFor.getTime() &&
      (await isTakenAsNeeded(userId, id))
    );
  if (isOnSlot) return null;
  if (skipped) {
    if (write.idempotencyKey) return null;
    const skip = await prisma.medicationIntakeEvent.findFirst({
      where: {
        userId,
        medicationId: id,
        deletedAt: null,
        skipped: true,
        autoMissed: false,
        scheduledFor: sameTapAs(write.incomingScheduledFor),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    return (
      skip && {
        kind: "existing",
        row: skip,
        slotInstant: write.canonicalSlot,
      }
    );
  }
  const takenAt = write.resolvedTakenAt;
  if (takenAt === null) return null;
  if (write.idempotencyKey && namesDose(write.scheduledFor, takenAt)) {
    return null;
  }
  const repeat = await takeOfSameTap(prisma, {
    userId,
    medicationId: id,
    takenAt,
    isExtra: write.attributionSource === "USER_PIN",
  });
  const held = repeat
    ? await claimTake(prisma, repeat, takenViaOf(write.intakeSource))
    : null;
  // A row on its own instant, by the filter above: on no slot.
  return held && { kind: "alreadyTaken", row: held, slotInstant: null };
}

/**
 * Converge onto the one slot row through the shared upsert: H1 deterministic
 * selection, C2 no-downgrade guard, and a C1 race-safe create that re-finds +
 * updates on a P2002 collision rather than 500-ing or duplicating.
 */
async function writeOntoSlot(
  write: IntakeWrite,
  canonicalSlot: Date,
): Promise<IntakeWriteResult> {
  const { userId, medicationId: id, skipped } = write;
  // The per-med route only ever carries an explicit user gesture:
  // `resolvedTakenAt` is `now()` for any non-skip POST (there is no
  // "mark pending" write on this route), so a non-skip is an explicit
  // taken and a `skipped:true` body is an explicit skip. Neither is a
  // pending projection echo, so the no-downgrade guard never trips here —
  // it is the bulk/sync route that replays pending echoes. The flags are
  // threaded through so the shared upsert applies last-write-wins.
  const isExplicitTaken = !skipped;
  const isExplicitSkip = skipped === true;
  const applied = await applyCanonicalSlotWrite({
    client: prisma,
    userId,
    medicationId: id,
    canonicalSlot,
    takenAt: write.resolvedTakenAt,
    skipped,
    isExplicitTaken,
    isExplicitSkip,
    idempotencyKey: write.idempotencyKey ?? null,
    createSource: write.intakeSource,
    refuseOutcomeChange: write.isDelegated,
    // Resolved + validated site (null unless a tracking-on
    // injection taken write supplied an allowed site).
    injectionSite: write.resolvedInjectionSite,
    attributionSource: write.attributionSource,
    // Per-intake dose override (null unless a taken write
    // carried one).
    doseTaken: write.resolvedDoseTaken,
    takenVia: takenViaOf(write.intakeSource),
  });
  if (applied.outcomeChangeRefused) return { kind: "outcome_change_refused" };
  const slotInstant = canonicalSlot;
  if (applied.alreadyTaken) {
    return { kind: "alreadyTaken", row: applied.row, slotInstant };
  }
  // A no-op (a replayed decision) wrote nothing: no audit row, no push, no
  // guardian notice, no stock movement.
  if (applied.noDowngradeNoOp) {
    return { kind: "existing", row: applied.row, slotInstant };
  }
  // Reset the snooze when a dose is actually recorded.
  if (!skipped) {
    await prisma.medication.update({
      where: { id },
      data: { snoozedUntil: null },
    });
  }
  return {
    kind: "written",
    event: applied.row,
    slotInstant,
  };
}

/**
 * Genuinely standalone. Anchor a taken write on the intake instant — the
 * documented ad-hoc contract (`scheduledFor = takenAt`) — so an unresolvable
 * client anchor can never park a live row exactly on a slot instant a pending
 * REMINDER row is minted for later. A skip without a slot keeps the incoming
 * instant (it has no takenAt). On the exact instant of a slot row it moves to
 * the next free millisecond (`ad-hoc-intake.ts`).
 */
async function insertStandalone(
  write: IntakeWrite,
): Promise<IntakeWriteResult> {
  const {
    userId,
    medicationId: id,
    skipped,
    resolvedTakenAt,
    resolvedInjectionSite,
    resolvedDoseTaken,
  } = write;
  const insert = async (tx: Prisma.TransactionClient) => {
    const dose: Omit<AdHocIntakeData, "takenAt"> = {
      userId,
      medicationId: id,
      scheduledFor: resolvedTakenAt ?? write.incomingScheduledFor,
      skipped,
      source: write.intakeSource,
      ...(resolvedTakenAt !== null && {
        takenVia: takenViaOf(write.intakeSource),
      }),
      idempotencyKey: write.idempotencyKey ?? null,
      // An extra dose is a released pin: USER_PIN on its own instant, so no
      // reader binds it to a band.
      ...(write.attributionSource === "USER_PIN" && {
        attributionSource: "USER_PIN",
      }),
      // Site only on a resolved taken-injection write.
      ...(resolvedInjectionSite !== null && {
        injectionSite: resolvedInjectionSite,
      }),
      // Dose override only on a taken write carrying one.
      ...(resolvedDoseTaken !== null && {
        doseTaken: resolvedDoseTaken,
      }),
    };
    const { row: event, isRepeat } = resolvedTakenAt
      ? await createAdHocTake(
          tx,
          { ...dose, takenAt: resolvedTakenAt },
          {
            isExtra: write.attributionSource === "USER_PIN",
            namesDose: namesDose(write.scheduledFor, resolvedTakenAt),
          },
        )
      : {
          row: await createAdHocIntake(tx, { ...dose, takenAt: null }),
          isRepeat: false,
        };
    // A second tap sent at the same moment, stored by the first.
    if (isRepeat) {
      return { kind: "alreadyTaken", row: event, slotInstant: null } as const;
    }
    // Reset snooze when medication is taken
    if (!skipped) {
      await tx.medication.update({
        where: { id },
        data: { snoozedUntil: null },
      });
    }
    return { kind: "written", event, slotInstant: null } as const;
  };
  return retryLostRace(() => prisma.$transaction(insert));
}

/** Write the dose; the caller already answered a replay. */
export async function writeIntake(
  write: IntakeWrite,
): Promise<IntakeWriteResult> {
  const { userId, medicationId: id, skipped, scheduledFor } = write;
  if (write.canonicalSlot) {
    // Scheduled dose — converge onto the one canonical slot row regardless
    // of `source` (the pending REMINDER row, or any prior row for this
    // slot).
    return writeOntoSlot(write, write.canonicalSlot);
  }
  // Unscheduled / PRN / off-slot. When the client named an explicit
  // `scheduledFor`, converge source-agnostically onto any live row that
  // already sits on that instant (e.g. the pending REMINDER row the
  // worker minted on a slot the band attribution did not claim) before
  // inserting. Without the probe the insert lands a second live row for
  // the same slot that differs only by `source` — the partial unique
  // index carries `source` and cannot catch it — inflating the
  // compliance rollup's scheduled count. A defaulted anchor (takenAt /
  // now) never names a slot, so the probe is skipped on that hot path.
  //
  // Dose-safety guard: a TAKEN write must not converge onto a slot whose
  // anchor is in the future relative to the take. The card advances its
  // display-due to the evening slot once the morning slot's catch-up
  // window lapses, so a late-morning "Genommen" posts the evening slot as
  // `scheduledFor`; band attribution already rejected the take, and the
  // probe must not re-bind it forward onto the evening pending row (a
  // late-morning dose silently consuming the 21:00 slot). It records
  // standalone (ad-hoc) instead.
  const existingSlotRow =
    !write.heldByAnotherDose &&
    scheduledFor !== undefined &&
    mayConvergeOntoSuppliedSlot({
      skipped,
      takenAt: write.resolvedTakenAt,
      suppliedSlot: write.incomingScheduledFor,
    })
      ? await prisma.medicationIntakeEvent.findFirst({
          where: {
            userId,
            medicationId: id,
            scheduledFor: write.incomingScheduledFor,
            deletedAt: null,
          },
        })
      : null;
  // A take on that instant is no slot's: a second one is asked for there.
  const isSecondDose =
    !skipped &&
    existingSlotRow !== null &&
    holdsTake(existingSlotRow) &&
    (await isTakenAsNeeded(userId, id));
  if (existingSlotRow && !isSecondDose) {
    return writeOntoSlot(write, write.incomingScheduledFor);
  }
  return insertStandalone(write);
}
