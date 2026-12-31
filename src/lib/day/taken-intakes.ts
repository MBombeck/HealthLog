/**
 * The day's taken doses as intake events: the one reader the medications
 * section of `GET /api/day/{date}` and the `doseOffset` of
 * `GET /api/symptoms/events` share, so both place a symptom against the
 * same doses.
 */
import {
  OWN_DOSE_SELECT,
  readDoseHistories,
} from "@/lib/medications/dose-set-at";
import { prisma } from "@/lib/db";
import type { DayEvent } from "@/lib/day/contract";
import { recordHref } from "@/lib/links/hrefs";
import { doseStepText, plansDiffer } from "@/lib/medications/dose-on-day";
import { TRACKED_INTAKE_EVENT_WHERE } from "@/lib/medications/intake-tracking";
import { MEDICATION_SCHEDULE_ORDER } from "@/lib/medications/read-order";

/**
 * The doses taken inside each `[from, to)` window, as the medications
 * section shows them: tracked medications only, skips and deleted rows left
 * out, oldest first. The day reads one window; the symptom list reads the
 * local days its page touches in one query.
 *
 * `meta` is the amount written with the dose, else the one the medication's
 * dose history has for that day (`dose-on-day.ts`), else null: neither today's
 * dose nor a plan says what an earlier dose was (`slot-dose.ts`).
 */
export async function readTakenIntakeEvents(
  userId: string,
  windows: readonly { from: Date; to: Date }[],
  timeZone: string,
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
      doseTaken: true,
      medication: {
        select: {
          name: true,
          ...OWN_DOSE_SELECT,
          schedules: {
            select: { dose: true, unitsPerDose: true },
            orderBy: MEDICATION_SCHEDULE_ORDER,
          },
          doseChanges: {
            select: {
              effectiveFrom: true,
              doseValue: true,
              doseUnit: true,
              createdAt: true,
            },
            orderBy: [{ effectiveFrom: "asc" }, { id: "asc" }],
          },
        },
      },
    },
    orderBy: [{ takenAt: "asc" }, { id: "asc" }],
  });
  // Plans with different amounts: the history has one dose for all of them.
  const medications = new Map(
    rows
      .filter((r) => !plansDiffer(r.medication.schedules))
      .map((r) => [r.medicationId, { ...r.medication, id: r.medicationId }]),
  );
  const histories = await readDoseHistories(
    userId,
    [...medications.values()],
    timeZone,
  );
  const amountOn = (intake: (typeof rows)[number]) => {
    const step =
      intake.takenAt && histories.get(intake.medicationId)?.at(intake.takenAt);
    return step ? doseStepText(step) : null;
  };
  return rows.map((intake) => ({
    at: intake.takenAt ? intake.takenAt.toISOString() : null,
    kind: "intake",
    section: "medications",
    id: intake.id,
    title: intake.medication.name,
    meta: intake.doseTaken ?? amountOn(intake),
    note: null,
    docs: [],
    href: recordHref("medicationHistory", intake.medicationId),
  }));
}
