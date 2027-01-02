/**
 * The resolved dose a Live Activity shows: the intake row at its slot, read
 * through the same resolver the today list and the reminders use
 * (`medications/dose-state/resolve.ts`), with the slot's own snooze. Shared
 * by the relay pass (`live-activity.ts`) for starts, updates and the hold an
 * unreported start keeps on the next one.
 */
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  DOSE_LEDGER_MEDICATION_INCLUDE,
  loadDoseLedger,
} from "@/lib/medications/dose-state/ledger";
import {
  openRowIsLeftover,
  resolveDosesByRow,
} from "@/lib/medications/dose-state/today";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import {
  activitySlotWindow,
  sameActivitySlot,
} from "@/lib/push-relay/activity-slot";
import type { ActivityDose } from "@/lib/push-relay/live-activity-content";

export const DOSE_ROW_SELECT = {
  id: true,
  medicationId: true,
  scheduledFor: true,
  medication: { select: { liveActivityEnabled: true } },
} as const;

type DoseRow = Prisma.MedicationIntakeEventGetPayload<{
  select: typeof DOSE_ROW_SELECT;
}>;

/**
 * The resolved doses of `rows`, in their order. A row the ledger places on
 * no slot has no dose state and is left out. The snooze is the slot's own,
 * by the rule the today list and the reminder worker share.
 */
export async function resolveRows(
  userId: string,
  rows: readonly DoseRow[],
  now: Date,
): Promise<ActivityDose[]> {
  if (rows.length === 0) return [];
  const userTz = await resolveUserTimezone(userId);
  const times = rows.map((r) => r.scheduledFor.getTime());
  const { doses, snoozedUntil } = await resolveDosesByRow({
    userId,
    userTz,
    medications: rows.map((r) => r.medicationId),
    takenViaByRow: new Map(),
    from: new Date(Math.min(...times)),
    // Up to now: a take recorded since the dose was due answers it as well.
    to: new Date(Math.max(...times, now.getTime()) + 1),
    now,
  });
  return rows.flatMap((row) => {
    const dose = doses.get(row.id);
    if (!dose) return [];
    return [
      {
        medicationId: row.medicationId,
        scheduledFor: row.scheduledFor,
        resolved: dose,
        snoozedUntil: snoozedUntil.get(row.id) ?? null,
        liveActivityEnabled: row.medication.liveActivityEnabled,
      },
    ];
  });
}

/** The resolved dose at `slot` of `medicationId`, or null when no row holds it. */
export async function doseAt(
  userId: string,
  medicationId: string,
  slot: Date,
  now: Date,
): Promise<ActivityDose | null> {
  const row = await prisma.medicationIntakeEvent.findFirst({
    where: {
      userId,
      medicationId,
      scheduledFor: activitySlotWindow(slot),
      deletedAt: null,
    },
    orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
    select: DOSE_ROW_SELECT,
  });
  if (!row) return null;
  const [dose] = await resolveRows(userId, [row], now);
  return dose ?? null;
}

/**
 * Whether the dose at a slot the plan has no resolved row for was answered:
 * on a row off the plan, on another row than the open one, or by a take a
 * plan counted from the last dose keeps on its own instant. A slot nobody
 * answered stays, also where the plan no longer names it.
 */
export async function answeredOffSlot(
  userId: string,
  medicationId: string,
  slot: Date,
  now: Date,
): Promise<boolean> {
  const window = activitySlotWindow(slot);
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: { userId, medicationId, scheduledFor: window, deletedAt: null },
    select: { takenAt: true, skipped: true },
  });
  if (rows.some((r) => r.takenAt !== null || r.skipped)) return true;
  if (rows.length > 0) {
    return openRowIsLeftover({ userId, medicationId, slot: window, now });
  }
  const medication = await prisma.medication.findFirst({
    where: {
      id: medicationId,
      userId,
      schedules: { some: { rollingIntervalDays: { gt: 0 } } },
    },
    include: DOSE_LEDGER_MEDICATION_INCLUDE,
  });
  if (!medication) return false;
  const ledger = await loadDoseLedger({
    medication,
    userId,
    userTz: await resolveUserTimezone(userId),
    from: window.gte,
    to: window.lte > now ? window.lte : now,
    now,
  });
  const open = [
    ...ledger.openRollingBands,
    ...ledger.rows.filter((r) => r.kind === "slot" && r.intake === null),
  ];
  return !open.some((dose) => sameActivitySlot(slot, dose.at));
}

/**
 * Whether the medication's schedule still has a dose at `slot` (within
 * `activitySlotWindow`), by the dose ledger the today list, resolved-slots
 * and the history read. A slot without a live row can still be a dose (its
 * row is minted again on the next today read); a slot the schedule no longer
 * has, after a time was edited away, is none, and an Activity that shows it
 * has nothing left to show.
 */
export async function slotStillScheduled(
  userId: string,
  medicationId: string,
  slot: Date,
  now: Date,
): Promise<boolean> {
  const medication = await prisma.medication.findFirst({
    where: { id: medicationId, userId },
    include: DOSE_LEDGER_MEDICATION_INCLUDE,
  });
  if (!medication) return false;
  const window = activitySlotWindow(slot);
  const ledger = await loadDoseLedger({
    medication,
    userId,
    userTz: await resolveUserTimezone(userId),
    from: window.gte,
    to: window.lte > now ? window.lte : now,
    now,
  });
  return ledger.rows.some(
    (row) =>
      row.kind === "slot" &&
      row.at.getTime() >= window.gte.getTime() &&
      row.at.getTime() <= window.lte.getTime(),
  );
}
