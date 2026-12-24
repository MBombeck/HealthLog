/**
 * The side effects a person noted, on the doctor report: per medication,
 * newest first, each with its time, its name, how strong it felt and the
 * note. Every medication with an entry inside the window appears, one stopped
 * since included. Nothing is counted, averaged or tied to the medication
 * beyond the name it was filed under.
 */
import { prisma } from "@/lib/db";
import { readNote } from "@/lib/crypto/note-cipher";
import type { DoctorReportData } from "@/lib/doctor-report-types";
import { getEvent } from "@/lib/logging/context";

/** The newest entries a report carries; a cut is named on it. */
const MAX_ENTRIES = 200;

type SideEffects = NonNullable<DoctorReportData["medicationSideEffects"]>;

export async function loadReportSideEffects(
  userId: string,
  start: Date,
  end: Date,
): Promise<SideEffects | null> {
  const where = { userId, occurredAt: { gte: start, lte: end } };
  const rows = await prisma.medicationSideEffect.findMany({
    where,
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    take: MAX_ENTRIES + 1,
    select: {
      occurredAt: true,
      entry: true,
      severity: true,
      notes: true,
      notesEncrypted: true,
      medication: { select: { id: true, name: true } },
    },
  });
  if (rows.length === 0) return null;

  // A note that cannot be opened is marked as such: one lost key must not
  // cost the report, nor pass as "no note".
  const openNote = (row: (typeof rows)[number]) => {
    try {
      return {
        note: readNote(row.notesEncrypted, row.notes),
        noteUnreadable: false,
      };
    } catch {
      getEvent()?.addWarning(
        `doctor-report: side-effect note decrypt failed for ${userId}`,
      );
      return { note: null, noteUnreadable: true };
    }
  };

  const shown = rows.slice(0, MAX_ENTRIES);
  const byMedication = new Map<string, SideEffects["medications"][number]>();
  for (const row of shown) {
    const { id, name } = row.medication;
    const group = byMedication.get(id) ?? { id, name, entries: [] };
    byMedication.set(id, group);
    group.entries.push({
      occurredAt: row.occurredAt.toISOString(),
      entry: row.entry,
      severity: row.severity,
      ...openNote(row),
    });
  }

  return {
    medications: [...byMedication.values()],
    truncation:
      rows.length > shown.length
        ? {
            total: await prisma.medicationSideEffect.count({ where }),
            included: shown.length,
          }
        : null,
  };
}
