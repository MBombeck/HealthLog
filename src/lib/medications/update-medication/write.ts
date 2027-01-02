/**
 * The write of a medication edit: everything the PUT changes on the
 * medication, its schedule and its course commits as one transaction.
 *
 * The course write can still be refused after the preflight check (another
 * request wrote a course in between); with the row update committed first,
 * the client got the refusal while the name, the schedule and `oneShot` were
 * already changed. Inside one transaction a refusal rolls all of it back. The
 * dose-day refresh and the grace bridge stay outside: both read or write what
 * this commit settles, and neither may undo it.
 */
import type {
  Medication,
  MedicationSchedule,
  Prisma,
} from "@/generated/prisma/client";
import { storedDeliveryForm } from "@/lib/medications/delivery-form";
import { storedDoseText } from "@/lib/medications/dose-wording";
import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import type { SessionUser } from "@/lib/auth/session-user";
import { setCurrentWindow } from "@/lib/medications/courses";
import { lineOf } from "@/lib/medications/scheduling/plan-line";
import { carryLines } from "@/lib/medications/update-medication/carry-lines";
import {
  scheduleReplaceChangesCadence,
  toRevisionPayloadEntry,
} from "@/lib/medications/scheduling/schedule-eras";
import { moveAutoTakeFloorToNow } from "@/lib/medications/auto-take";
import { dayKeyForScheduledFor } from "@/lib/medications/dose-day-refresh";
import { getUserTodayBounds } from "@/lib/tz/local-day";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { OVERDUE_LOOKBACK_MS } from "@/lib/medications/scheduling/next-due";
import { clockAt } from "@/lib/medications/scheduling/planned-doses";
import { applyHandover, planHandover, type MovedDose } from "./plan-handover";
import type { EditableMedication } from "./preflight";
import type { MedicationEdit, NormalisedSchedule } from "./schedule-normalise";
import { MEDICATION_SCHEDULE_ORDER } from "@/lib/medications/read-order";
import { sealMedicationNote } from "@/lib/medications/medication-note";

/**
 * C7. What a schedule replacement destroys, captured for the audit row: the
 * cadence that was there and the pending slots that were tombstoned with it.
 * A feed line saying "changed a medication" cannot answer "back to what?",
 * and unlike a row a schedule keeps ACTING after the manager's grant ends.
 * `staleDoseDays` holds the dose days the tombstoned slots sat on, refreshed
 * once the transaction has committed the tombstones.
 */
export interface EraTrail {
  replacedCadence: string | null;
  replacedScheduleCount: number | null;
  tombstonedSlotCount: number | null;
  tombstonedFrom: Date | null;
  tombstonedTo: Date | null;
  /** The takes the new plan's slots were given to (`plan-handover.ts`). */
  movedDoses: readonly MovedDose[];
  staleDoseDays: Set<string>;
}

export function createEraTrail(): EraTrail {
  return {
    replacedCadence: null,
    replacedScheduleCount: null,
    tombstonedSlotCount: null,
    tombstonedFrom: null,
    tombstonedTo: null,
    movedDoses: [],
    staleDoseDays: new Set<string>(),
  };
}

export interface MedicationEditWrite {
  user: Pick<SessionUser, "id" | "timezone">;
  id: string;
  existing: EditableMedication;
  input: MedicationEdit;
  normalisedSchedules: NormalisedSchedule[] | undefined;
  wasTracked: boolean;
  willTrack: boolean;
  trackingChanged: boolean;
  pausedAtPatch: { pausedAt?: Date | null };
  /** The switch goes off on a course still running (not an ended one). */
  pauses: boolean;
  touchesWindow: boolean;
  nextWindow: { startsOn: Date | null; endsOn: Date | null };
  courseTz: string;
  trail: EraTrail;
}

type RevisionSourceRow = Omit<
  Parameters<typeof toRevisionPayloadEntry>[0],
  "lineId"
> &
  Parameters<typeof lineOf>[0];

/**
 * Tombstone the open pending rows of this medication that the edit leaves
 * without a dose. Runs on a schedule replace that changes the cadence (the
 * old anchors are stale) and when intake tracking is switched off (nothing is
 * due any more).
 *
 * A replace that keeps the medication tracked only tombstones the slots still
 * ahead. A slot that began before the edit belongs to the era that ends with
 * it, and that era expected it: the ledger, resolved-slots and dose-history
 * keep naming it, and the live rows never mint it again (`live-era.ts`). So
 * its open row stays, or the today list and the dashboard count dropped a
 * dose that was still due, and could not be taken from the list, while
 * every other surface showed it open.
 */
async function tombstoneOpenSlots(
  db: Prisma.TransactionClient,
  edit: MedicationEditWrite,
  removedClocks: ReadonlySet<string> = new Set(),
): Promise<void> {
  const { user, id, trail } = edit;
  // A schedule replace invalidates the open slot anchors the projector /
  // reminder worker minted for the OLD times: a pending 08:00 row for a
  // medication that now doses at 20:00 would linger as a phantom slot,
  // auto-miss later, and depress compliance. Tombstone the open pending
  // rows still ahead, all of today's when tracking goes off (never an
  // actioned row — `takenAt`, `skipped`, and `autoMissed` are user-visible
  // history) and bump `syncVersion` so delta-sync clients drop them. The projector and
  // the reminder worker re-mint the anchors for the new times on their
  // next pass — the route does not pre-create them.
  const userTz = user.timezone || DEFAULT_TIMEZONE;
  const now = new Date();
  const { start: todayStart } = getUserTodayBounds(now, userTz);
  const open = {
    userId: user.id,
    medicationId: id,
    deletedAt: null,
    takenAt: null,
    skipped: false,
    autoMissed: false,
  } as const;
  // And those of a dose taken off the medication, as far back as the widest
  // window reaches: its ledger has no slot for them either.
  const behind =
    removedClocks.size === 0
      ? []
      : await db.medicationIntakeEvent.findMany({
          where: {
            ...open,
            scheduledFor: {
              gte: new Date(now.getTime() - OVERDUE_LOOKBACK_MS),
              lt: now,
            },
          },
          select: { id: true, scheduledFor: true },
        });
  const removed = behind.filter((row) =>
    removedClocks.has(clockAt(row.scheduledFor, userTz)),
  );
  const ahead = { scheduledFor: { gte: edit.willTrack ? now : todayStart } };
  const tombstoneWhere = {
    ...open,
    ...(removed.length === 0
      ? ahead
      : { OR: [ahead, { id: { in: removed.map((row) => row.id) } }] }),
  };
  // Capture the affected slots BEFORE the tombstone so the compliance
  // rollups for those days can be recomputed after the commit —
  // `updateMany` does not return the touched rows. Without the
  // recompute a tombstoned pending kept counting as `scheduled` in
  // the rollup row until the next event-driven write for that day,
  // depressing the rate the cards read in the meantime.
  const tombstoned = await db.medicationIntakeEvent.findMany({
    where: tombstoneWhere,
    select: { scheduledFor: true },
  });
  // The count and the day range of the anchors that went.
  trail.tombstonedSlotCount = tombstoned.length;
  for (const row of tombstoned) {
    if (
      trail.tombstonedFrom === null ||
      row.scheduledFor < trail.tombstonedFrom
    ) {
      trail.tombstonedFrom = row.scheduledFor;
    }
    if (trail.tombstonedTo === null || row.scheduledFor > trail.tombstonedTo) {
      trail.tombstonedTo = row.scheduledFor;
    }
  }
  await db.medicationIntakeEvent.updateMany({
    where: tombstoneWhere,
    data: { deletedAt: new Date(), syncVersion: { increment: 1 } },
  });
  // Deduped via the user-tz day key.
  for (const row of tombstoned) {
    trail.staleDoseDays.add(dayKeyForScheduledFor(row.scheduledFor, userTz));
  }
}

function revisionEntryOf(row: RevisionSourceRow) {
  return toRevisionPayloadEntry({
    timesOfDay: row.timesOfDay,
    windowStart: row.windowStart,
    windowEnd: row.windowEnd,
    daysOfWeek: row.daysOfWeek,
    rrule: row.rrule,
    rollingIntervalDays: row.rollingIntervalDays,
    scheduleType: row.scheduleType,
    cyclicOnWeeks: row.cyclicOnWeeks,
    cyclicOffWeeks: row.cyclicOffWeeks,
    doseWindows: row.doseWindows,
    label: row.label,
    dose: row.dose,
    unitsPerDose: row.unitsPerDose,
    reminderGraceMinutes: row.reminderGraceMinutes,
    lineId: lineOf(row),
  });
}

/** One archived era covering `[previous validUntil | createdAt, now)`. */
async function archiveEra(
  tx: Prisma.TransactionClient,
  edit: MedicationEditWrite,
  payload: unknown[],
  meta: Record<string, unknown>,
): Promise<void> {
  const { id, existing } = edit;
  const lastRevision = await tx.medicationScheduleRevision.findFirst({
    // Chain from the ACTIVE boundary: a superseded row is an
    // audit record whose `validUntil` may sit past its correction.
    where: { medicationId: id, supersededByRevisionId: null },
    orderBy: [{ validUntil: "desc" }, { id: "desc" }],
    select: { validUntil: true },
  });
  await tx.medicationScheduleRevision.create({
    data: {
      medicationId: id,
      validFrom: lastRevision?.validUntil ?? existing.createdAt,
      validUntil: new Date(),
      payload: payload as unknown as Prisma.InputJsonValue,
    },
  });
  annotate({
    action: {
      name: "medication.schedule.revision_archived",
      entity_type: "medication",
      entity_id: id,
    },
    meta,
  });
}

/** The cadence a schedule replace destroys, as one comparable line. */
function cadenceOf(previousRows: RevisionSourceRow[]): string | null {
  return previousRows.length > 0
    ? previousRows
        .map((row) =>
          [
            row.timesOfDay,
            row.rrule ?? "",
            row.rollingIntervalDays !== null
              ? `every ${row.rollingIntervalDays}d`
              : "",
            row.daysOfWeek ?? "",
          ]
            .filter((part) => part !== "")
            .join(" "),
        )
        .join(" | ")
    : null;
}

/**
 * A schedule replace. Effective dating: before the wholesale replace wipes
 * the old rows, archive them as ONE revision covering `[previous validUntil |
 * medication.createdAt, now)` — but only when a cadence-relevant field
 * actually changes. A no-op edit (the Zeitplan tab echoing the same rows
 * back) must not mint a phantom era. Answers the line each new row goes on
 * from (`carry-lines.ts`).
 */
async function replaceSchedules(
  tx: Prisma.TransactionClient,
  edit: MedicationEditWrite,
  normalisedSchedules: NormalisedSchedule[],
): Promise<(string | null)[]> {
  const { user, id, existing, input, wasTracked, trackingChanged, trail } =
    edit;
  const previousRows = await tx.medicationSchedule.findMany({
    where: { medicationId: id },
    omit: { lineId: false },
  });
  const snapshots = normalisedSchedules.map((n) => n.snapshot);
  const lines = carryLines(previousRows, snapshots);
  const previousEntries = previousRows.map(revisionEntryOf);
  trail.replacedScheduleCount = previousRows.length;
  trail.replacedCadence = cadenceOf(previousRows);

  // A stretch with intake tracking off expected nothing (#1033), so it
  // archives with an empty payload whatever the rows said; and a tracking
  // transition is itself an era boundary even when the rows stay the same.
  const archivedEntries = wasTracked ? previousEntries : [];
  const cadenceChanged = scheduleReplaceChangesCadence({
    before: previousEntries,
    after: snapshots,
    wasTracked,
    trackingChanged,
  });
  const userTz = user.timezone || DEFAULT_TIMEZONE;
  const handover =
    cadenceChanged && wasTracked && edit.willTrack
      ? await planHandover(tx, {
          userId: user.id,
          medicationId: id,
          userTz,
          now: new Date(),
          before: previousRows,
          after: snapshots.map((entry, i) => ({
            ...entry,
            ...(lines[i] && { lineId: lines[i] }),
          })),
        })
      : null;
  if (previousRows.length > 0 && cadenceChanged) {
    const payload = archivedEntries.map((entry, i) => {
      const movedSlots = [
        ...(handover?.shifted ?? []),
        ...(handover?.leftBehind ?? []),
      ]
        .filter((dose) => dose.scheduleId === previousRows[i]?.id)
        .map(({ from, to }) => ({
          from: from.toISOString(),
          to: to.toISOString(),
        }));
      const countsFrom = entry.rollingIntervalDays && handover?.countsFrom;
      return {
        ...entry,
        ...(movedSlots.length > 0 && { movedSlots }),
        ...(countsFrom && { countsFrom: countsFrom.toISOString() }),
      };
    });
    await archiveEra(tx, edit, payload, {
      schedule_revision_rows: archivedEntries.length,
    });
  } else if (
    previousRows.length === 0 &&
    existing.asNeeded &&
    input.asNeeded === false &&
    normalisedSchedules.length > 0
  ) {
    // Flipping as-needed OFF. The medication carried ZERO
    // schedule rows while as-needed, so the wholesale-replace archive
    // above never fires — and without a revision the live era would
    // start at the PREVIOUS revision's `validUntil` (or `createdAt`),
    // retro-painting the schedule-less as-needed stretch with the NEW
    // schedule's expected slots: every PRN day would read as missed.
    // Archive an EMPTY era covering the as-needed stretch instead; an
    // empty payload expands to zero schedules, so era-aware compliance
    // expects nothing there — exactly the as-needed contract.
    await archiveEra(tx, edit, [], { schedule_revision_rows: 0 });
  }
  // Only a replace that changes what is due invalidates the open anchors.
  // An echo of the same schedule leaves them: tombstoning would re-mint the
  // same instants under new ids and wake every device for nothing.
  if (cadenceChanged) {
    await tombstoneOpenSlots(tx, edit, handover?.removedClocks);
  }
  if (handover) {
    const ids = { userId: user.id, medicationId: id };
    trail.movedDoses = await applyHandover(tx, ids, handover);
    for (const slot of trail.movedDoses.flatMap((d) => [d.from, d.to])) {
      trail.staleDoseDays.add(dayKeyForScheduledFor(slot, userTz));
    }
  }
  await tx.medicationSchedule.deleteMany({
    where: { medicationId: id },
  });
  return lines;
}

/**
 * Intake tracking switched without a schedule replace (#1033). Close the
 * current era at this instant: switching OFF archives the schedule that was
 * in force (the tracked stretch keeps its expected doses); switching back ON
 * archives the untracked stretch with an empty payload, so compliance never
 * counts it as missed and the live schedule, the projector and the reminder
 * worker all resume from now.
 */
async function archiveTrackingSwitch(
  tx: Prisma.TransactionClient,
  edit: MedicationEditWrite,
): Promise<void> {
  const { id, wasTracked, willTrack } = edit;
  const liveRows = await tx.medicationSchedule.findMany({
    where: { medicationId: id },
    omit: { lineId: false },
  });
  if (liveRows.length > 0) {
    const archivedEntries = wasTracked ? liveRows.map(revisionEntryOf) : [];
    await archiveEra(tx, edit, archivedEntries, {
      schedule_revision_rows: archivedEntries.length,
      track_intake: willTrack,
    });
  }
}

/** The medication row's update, field-by-field from the parsed body. */
function medicationUpdateData(
  edit: MedicationEditWrite,
  lines: readonly (string | null)[],
) {
  const { existing, input, normalisedSchedules } = edit;
  const {
    name,
    dose,
    treatmentClass,
    dosesPerUnit,
    unitsPerDose,
    reorderLeadDays,
    minimumStockDoses,
    deliveryForm,
    trackInjectionSites,
    allowedInjectionSites,
    active,
    notificationsEnabled,
    liveActivityEnabled,
    criticalAlarmEnabled,
    atcCode,
    rxNormCode,
    note,
    leafletUrl,
    oneShot,
    asNeeded,
    trackIntake,
    autoMarkTaken,
  } = input;
  // #1371 — the person's own note, sealed. Absent leaves it; NULL or a blank
  // string clears it.
  const noteEncrypted = sealMedicationNote(note);
  return {
    ...(name !== undefined && { name }),
    ...(dose !== undefined && { dose: storedDoseText(dose, [existing.dose]) }),
    ...(treatmentClass !== undefined && { treatmentClass }),
    ...(dosesPerUnit !== undefined && { dosesPerUnit }),
    // Units consumed per dose. Field-by-field; the stamp on
    // already-taken intake events freezes their recorded consumption.
    ...(unitsPerDose !== undefined && { unitsPerDose }),
    // Reorder lead override. Field-by-field; `null` is a
    // valid explicit value (clears the override → user-level default).
    ...(reorderLeadDays !== undefined && { reorderLeadDays }),
    // The minimum stock; `null` clears it.
    ...(minimumStockDoses !== undefined && { minimumStockDoses }),
    ...(deliveryForm !== undefined && storedDeliveryForm(deliveryForm)),
    // Injection-site tracking opt-in + per-medication allowed
    // sites. Field-by-field; `false` / `[]` are valid explicit values
    // (deactivate tracking / clear the per-med restriction).
    ...(trackInjectionSites !== undefined && { trackInjectionSites }),
    ...(allowedInjectionSites !== undefined && { allowedInjectionSites }),
    ...(active !== undefined && { active }),
    ...(notificationsEnabled !== undefined && { notificationsEnabled }),
    // iOS reminder flags, field-by-field.
    ...(liveActivityEnabled !== undefined && { liveActivityEnabled }),
    ...(criticalAlarmEnabled !== undefined && { criticalAlarmEnabled }),
    // Optional drug-classification codes (ATC / RxNorm).
    // Field-by-field; `null` is a valid explicit value (clears the code).
    ...(atcCode !== undefined && { atcCode }),
    ...(rxNormCode !== undefined && { rxNormCode }),
    ...(noteEncrypted !== undefined && { noteEncrypted }),
    // #1430 — the saved leaflet link; NULL or a blank string clears it.
    ...(leafletUrl !== undefined && { leafletUrl: leafletUrl || null }),
    // Scheduling primitives — pass-through when supplied.
    // `startsOn` / `endsOn` are not written here (#1024): the
    // course writer below writes them together with the course they
    // project, in one transaction, so the row and its courses cannot
    // disagree if one of the two writes fails.
    ...(oneShot !== undefined && { oneShot }),
    // As-needed flag, field-by-field (the invariants above
    // already guaranteed the medication ends schedule-consistent).
    ...(asNeeded !== undefined && { asNeeded }),
    // Intake tracking, field-by-field (#1033).
    ...(trackIntake !== undefined && { trackIntake }),
    // Auto-mark-taken, field-by-field. Only an off→on flip
    // stamps `autoMarkTakenSince`, so re-saving the form with the
    // option already on never moves the floor; switching it off
    // clears the stamp.
    ...(autoMarkTaken !== undefined &&
      autoMarkTaken !== existing.autoMarkTaken && {
        autoMarkTaken,
        autoMarkTakenSince: autoMarkTaken ? new Date() : null,
      }),
    ...(normalisedSchedules && {
      schedules: {
        create: normalisedSchedules.map((n, i) => ({
          ...n.createData,
          ...(lines[i] && { lineId: lines[i] }),
        })),
      },
    }),
  };
}

/**
 * Durable pause intervals. The `pausedAt` column is a single live marker that
 * resume clears, so the paused window is irrecoverable once resumed and every
 * paused day's slot collapses to "missed" in the compliance denominator.
 * Mirror the live transition onto an additive era record the rate paths read:
 * a pause opens an era (resumedAt null), a resume closes the latest open era.
 * A medication switched off before the eras existed has none open; its resume
 * writes the whole pause from `pausedAt`, which this write clears.
 *
 * Nothing was expected during the pause, so the open placeholders inside it
 * go: the today list and the count beside it would ask for a dose the ledger
 * does not know. A dose the person recorded in the pause stays.
 *
 * `userId` comes from the authenticated session; the data object is built
 * field-by-field.
 */
async function recordPauseTransition(
  tx: Prisma.TransactionClient,
  edit: MedicationEditWrite,
): Promise<void> {
  const { user, id, existing } = edit;
  const { active } = edit.input;
  if (edit.pauses) {
    await tx.medicationPauseEra.create({
      data: {
        medicationId: id,
        userId: user.id,
        pausedAt: new Date(),
        resumedAt: null,
      },
    });
  } else if (active === true && !existing.active) {
    const now = new Date();
    const { count } = await tx.medicationPauseEra.updateMany({
      where: { medicationId: id, userId: user.id, resumedAt: null },
      data: { resumedAt: now },
    });
    if (existing.pausedAt !== null) {
      if (count === 0) {
        await tx.medicationPauseEra.create({
          data: {
            medicationId: id,
            userId: user.id,
            pausedAt: existing.pausedAt,
            resumedAt: now,
          },
        });
      }
      await tx.medicationIntakeEvent.updateMany({
        where: {
          medicationId: id,
          userId: user.id,
          deletedAt: null,
          takenAt: null,
          skipped: false,
          autoMissed: false,
          scheduledFor: { gte: existing.pausedAt, lt: now },
        },
        data: { deletedAt: now, syncVersion: { increment: 1 } },
      });
    }
    // Made active again: the auto-take pass starts from
    // now, never filling the inactive days as taken.
    await moveAutoTakeFloorToNow(tx, id);
  }
}

export type EditedMedication = Medication & {
  schedules: MedicationSchedule[];
};

/**
 * The transaction. Throws `CourseWriteError` when a concurrent course write
 * landed between the preflight check and the course write; nothing is then
 * written. `audit` files the edit in it.
 */
export async function writeMedicationEdit(
  edit: MedicationEditWrite,
  audit: (
    tx: Prisma.TransactionClient,
    edited: EditedMedication,
  ) => Promise<void>,
): Promise<EditedMedication> {
  const { user, id, input, normalisedSchedules, trackingChanged, willTrack } =
    edit;
  const { schedules } = input;
  return prisma.$transaction(async (tx) => {
    let lines: (string | null)[] = [];
    // If schedules provided, replace all
    if (schedules && normalisedSchedules) {
      lines = await replaceSchedules(tx, edit, normalisedSchedules);
    } else if (trackingChanged) {
      await archiveTrackingSwitch(tx, edit);
    }

    // Switching intake tracking off leaves nothing due (#1033):
    // the open placeholders of today and later go the way a schedule
    // replace sends them (a replace in the same request already did it).
    if (trackingChanged && !willTrack && !schedules) {
      await tombstoneOpenSlots(tx, edit);
    }

    const baseUpdateData = medicationUpdateData(edit, lines);

    let edited = await tx.medication.update({
      where: { id },
      data: { ...baseUpdateData, ...edit.pausedAtPatch },
      include: { schedules: { orderBy: MEDICATION_SCHEDULE_ORDER } },
    });

    await recordPauseTransition(tx, edit);

    // Write the window onto the latest course and
    // project it back, then serve the projected row (#1024).
    if (edit.touchesWindow) {
      const projected = await setCurrentWindow(
        {
          userId: user.id,
          medicationId: id,
          timeZone: edit.courseTz,
          ...edit.nextWindow,
        },
        tx,
      );
      edited = { ...edited, ...projected };
    }
    await audit(tx, edited);
    return edited;
  });
}
