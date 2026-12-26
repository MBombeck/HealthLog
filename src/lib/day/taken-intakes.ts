/**
 * The day's taken doses as intake events: the one reader the medications
 * section of `GET /api/day/{date}` and the `doseOffset` of
 * `GET /api/symptoms/events` share, so both place a symptom against the
 * same doses.
 */
import { prisma } from "@/lib/db";
import type { DayEvent } from "@/lib/day/contract";
import { recordHref } from "@/lib/links/hrefs";
import {
  slotDosesAt,
  SLOT_DOSE_MEDICATION_SELECT,
  type SlotDoses,
} from "@/lib/medications/scheduling/slot-dose";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { TRACKED_INTAKE_EVENT_WHERE } from "@/lib/medications/intake-tracking";

/**
 * The doses taken inside each `[from, to)` window, as the medications
 * section shows them: tracked medications only, skips and deleted rows left
 * out, oldest first. The day reads one window; the symptom list reads the
 * local days its page touches in one query.
 *
 * `meta` is the amount written with the dose, else the one its plan recorded
 * for that time (`slot-dose.ts`), else null: today's dose of the medication
 * says nothing about an earlier day.
 */
export async function readTakenIntakeEvents(
  userId: string,
  windows: readonly { from: Date; to: Date }[],
): Promise<DayEvent[]> {
  if (windows.length === 0) return [];
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: {
      userId,
      deletedAt: null,
      skipped: false,
      OR: windows.map((w) => ({ takenAt: { gte: w.from, lt: w.to } })),
      ...TRACKED_INTAKE_EVENT_WHERE,
    },
    select: {
      id: true,
      medicationId: true,
      takenAt: true,
      scheduledFor: true,
      doseTaken: true,
      medication: {
        select: {
          name: true,
          ...SLOT_DOSE_MEDICATION_SELECT,
          user: { select: { timezone: true } },
        },
      },
    },
    orderBy: [{ takenAt: "asc" }, { id: "asc" }],
  });
  const instants = new Map<string, Date[]>();
  for (const { medicationId, scheduledFor } of rows) {
    const list = instants.get(medicationId);
    if (list) list.push(scheduledFor);
    else instants.set(medicationId, [scheduledFor]);
  }
  const dosesById = new Map<string, SlotDoses>();
  for (const { medicationId, medication } of rows) {
    if (dosesById.has(medicationId)) continue;
    dosesById.set(
      medicationId,
      slotDosesAt(
        medication,
        medication.user.timezone || DEFAULT_TIMEZONE,
        instants.get(medicationId) ?? [],
      ),
    );
  }
  return rows.map((intake) => ({
    at: intake.takenAt ? intake.takenAt.toISOString() : null,
    kind: "intake",
    section: "medications",
    id: intake.id,
    title: intake.medication.name,
    meta:
      intake.doseTaken ??
      dosesById.get(intake.medicationId)?.publish(intake.scheduledFor)?.dose ??
      null,
    note: null,
    docs: [],
    href: recordHref("medicationHistory", intake.medicationId),
  }));
}
