/**
 * When the medication's own dose was last set, from the audit log.
 *
 * `Medication.updatedAt` does not say it: a dose taken, a snooze, a low-stock
 * note, a refill and every other edit move it as well. An audit entry names
 * the fields an edit changed. Without an entry about the dose nothing has set
 * it since it was added, as far back as the log reaches: to its oldest entry,
 * or to the last restore, which gave the medications new ids. Where the log
 * does not reach back to the step, the dose may have been set since.
 */
import { prisma } from "@/lib/db";

import {
  doseHistory,
  isOutdated,
  type DoseHistory,
  type DoseStep,
  type OwnDose,
} from "./dose-on-day";

/** The columns of the medication its dose history asks for. */
export const OWN_DOSE_SELECT = {
  dose: true,
  createdAt: true,
  updatedAt: true,
} as const;

interface OwnDoseRow {
  dose: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** What a read of a medication brings along for its dose history. */
export interface MedicationWithSteps<T extends DoseStep> extends OwnDoseRow {
  id: string;
  doseChanges: readonly T[];
}

export type DoseSetAt = Omit<OwnDose, "dose">;

function parsed(details: string | null): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(details ?? "");
    return value && typeof value === "object" ? { ...value } : {};
  } catch {
    return {};
  }
}

const later = (a: Date, b: Date) => (a > b ? a : b);

/**
 * Per medication id. Reads the log only where the last step and the
 * medication's dose differ, and the row's last write leaves open which of the
 * two is the newer.
 */
export async function readDoseSetAt(
  userId: string,
  medications: readonly MedicationWithSteps<DoseStep>[],
  timeZone: string,
  now: Date = new Date(),
): Promise<Map<string, DoseSetAt>> {
  const setAt = new Map<string, DoseSetAt>(
    medications.map((m) => [
      m.id,
      { doseSetAt: null, doseStoodSince: m.updatedAt },
    ]),
  );
  const asked = medications.filter((m) =>
    isOutdated(m.doseChanges, timeZone, m.dose, m.updatedAt, now),
  );
  if (asked.length === 0) return setAt;
  const [oldest, entries] = await Promise.all([
    prisma.auditLog.findFirst({
      where: { userId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { createdAt: true },
    }),
    prisma.auditLog.findMany({
      where: {
        OR: [
          {
            userId,
            action: { in: ["medication.create", "medication.update"] },
            OR: asked.map((m) => ({
              details: { contains: `"medicationId":"${m.id}"` },
            })),
          },
          // Filed under the administrator who ran it.
          {
            action: "admin.backups.restore.start",
            details: { contains: `"ownerId":"${userId}"` },
          },
        ],
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { action: true, details: true, createdAt: true },
    }),
  ]);
  if (!oldest) return setAt;

  const read = entries.map((e) => ({ ...e, details: parsed(e.details) }));
  for (const { id, createdAt: addedAt, updatedAt } of asked) {
    // Added with its dose, also by an import, which files no entry for it.
    let doseSetAt = oldest.createdAt <= addedAt ? addedAt : null;
    let since = later(oldest.createdAt, addedAt);
    for (const { action, details, createdAt } of read) {
      const isRestore = action === "admin.backups.restore.start";
      if (!isRestore && details.medicationId !== id) continue;
      const fields = Array.isArray(details.fields) ? details.fields : null;
      if (action === "medication.create" || fields?.includes("dose")) {
        doseSetAt = createdAt;
        since = later(since, createdAt);
      } else if (isRestore || !fields) {
        // An entry from before edits named their fields may be about it.
        doseSetAt = null;
        since = later(since, createdAt);
      }
    }
    setAt.set(id, {
      doseSetAt,
      doseStoodSince: since < updatedAt ? since : updatedAt,
    });
  }
  return setAt;
}

/** The dose history of each medication, by its id. */
export async function readDoseHistories<T extends DoseStep>(
  userId: string,
  medications: readonly MedicationWithSteps<T>[],
  timeZone: string,
  now: Date = new Date(),
): Promise<Map<string, DoseHistory<T>>> {
  const setAt = await readDoseSetAt(userId, medications, timeZone, now);
  return new Map(
    medications.map((m) => {
      const own = { dose: m.dose, ...setAt.get(m.id)! };
      return [m.id, doseHistory(m.doseChanges, timeZone, own, now)];
    }),
  );
}

/** Medications with the steps of a separate read, those of others included. */
export function withDoseSteps<
  T extends DoseStep & {
    medicationId: string;
    medication: OwnDoseRow;
  },
>(
  medications: readonly (OwnDoseRow & { id: string })[],
  steps: readonly T[],
): MedicationWithSteps<T>[] {
  const bySteps = Map.groupBy(steps, (step) => step.medicationId);
  return [
    ...medications
      .filter((m) => !bySteps.has(m.id))
      .map((m) => ({ ...m, doseChanges: [] })),
    ...Array.from(bySteps, ([id, doseChanges]) => ({
      ...doseChanges[0]!.medication,
      id,
      doseChanges,
    })),
  ];
}
