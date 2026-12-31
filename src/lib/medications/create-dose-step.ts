/**
 * Writing one step of a medication's dose history, once.
 *
 * A device sends a step under an id of its own, so the same id never makes two
 * rows. It does not help when a person enters one change twice: on a second
 * device, or again to add the note they forgot. Both arrive with ids of their
 * own, and the history held every such step two times (#2366).
 *
 * The same dose in the same unit on the same day, with no other step between
 * the two, says nothing new: the stored step is the answer. A note the stored
 * one lacks is added to it. Two different notes are two entries, and up and
 * back down on one day are three steps, so nothing a person said is dropped.
 */
import type { MedicationDoseChange } from "@/generated/prisma/client";
import { Prisma } from "@/generated/prisma/client";
import { encryptNote, readNote } from "@/lib/crypto/note-cipher";
import { prisma } from "@/lib/db";
import { statedOrInstantDayKey } from "@/lib/tz/date-only";

export interface NewDoseStep {
  effectiveFrom: Date;
  doseValue: number;
  doseUnit: string;
  note?: string | null;
  clientId?: string;
}

export interface DoseStepWrite {
  row: MedicationDoseChange;
  /** `noted`: the step was stored and took the note over. */
  outcome: "created" | "repeated" | "noted";
}

/** The widest a calendar day reaches around an instant on it, in any zone. */
const DAY_REACH_MS = 26 * 60 * 60 * 1000;

export async function createDoseStep(
  medicationId: string,
  step: NewDoseStep,
  timeZone: string,
): Promise<DoseStepWrite> {
  const { effectiveFrom, doseValue, doseUnit, clientId } = step;
  const note = step.note?.trim() ? step.note : null;
  const at = effectiveFrom.getTime();
  const dayOf = (d: Date) => statedOrInstantDayKey(d, timeZone);
  return prisma.$transaction(async (tx) => {
    // Two copies sent at once queue here, so the second sees the first.
    await tx.$queryRaw(
      Prisma.sql`SELECT 1 AS "locked" FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`dose-step:${medicationId}`}, 0))) AS lock`,
    );
    const near = await tx.medicationDoseChange.findMany({
      where: {
        medicationId,
        effectiveFrom: {
          gte: new Date(at - DAY_REACH_MS),
          lte: new Date(at + DAY_REACH_MS),
        },
      },
      orderBy: [{ effectiveFrom: "asc" }, { id: "asc" }],
    });
    const sameDay = near.filter(
      (s) => dayOf(s.effectiveFrom) === dayOf(effectiveFrom),
    );
    const before = sameDay.findLast((s) => s.effectiveFrom <= effectiveFrom);
    const after = sameDay.find((s) => s.effectiveFrom > effectiveFrom);
    for (const row of [before, after]) {
      if (row?.doseValue !== doseValue || row.doseUnit !== doseUnit) continue;
      const stored = readNote(row.noteEncrypted, row.note);
      if (!note || stored === note) return { row, outcome: "repeated" };
      // An unreadable note reads as null and must not be written over.
      if (row.noteEncrypted || row.note) continue;
      return {
        row: await tx.medicationDoseChange.update({
          where: { id: row.id },
          data: { noteEncrypted: encryptNote(note) },
        }),
        outcome: "noted",
      };
    }
    return {
      row: await tx.medicationDoseChange.create({
        data: {
          medicationId,
          effectiveFrom,
          doseValue,
          doseUnit,
          // Encrypt the titration note at rest; the plaintext column stays null.
          noteEncrypted: encryptNote(note),
          note: null,
          clientId: clientId ?? null,
        },
      }),
      outcome: "created",
    };
  });
}
