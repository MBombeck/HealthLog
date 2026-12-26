/**
 * The questions of a visit, both backup ends: they ride inside their visit
 * (`encounters[].questions`), in order, the way a seizure's rescue doses do.
 *
 * A disaster-recovery file carries the ciphertext, a portable one the words.
 * A sealed text this host cannot open leaves its question out and is named in
 * the restore's skip report; the visit and its other questions come back. A
 * file without the field restores a visit without questions.
 */
import type { Prisma } from "@/generated/prisma/client";
import {
  encodeSealedBytes,
  openSealedBytesForExport,
  sealBytesForRestore,
} from "@/lib/export/sealed-text";

export interface EncounterQuestionBackupEntry {
  id: string;
  /** Base64 ciphertext; disaster-recovery payloads only. */
  textEncrypted?: string | null;
  /** The question readable; portable payloads only. */
  text?: string | null;
  done: boolean;
  position: number;
  /** The app's own id; left out of a question without one. */
  externalId?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The questions arm of the visits' backup select. */
export const ENCOUNTER_QUESTION_BACKUP_READ = {
  orderBy: [{ position: "asc" }, { id: "asc" }],
  select: {
    id: true,
    textEncrypted: true,
    done: true,
    position: true,
    externalId: true,
    createdAt: true,
    updatedAt: true,
  },
} satisfies Prisma.EncounterQuestionFindManyArgs;

export function toEncounterQuestionBackupEntries(
  rows: ReadonlyArray<
    Prisma.EncounterQuestionGetPayload<typeof ENCOUNTER_QUESTION_BACKUP_READ>
  >,
  disasterRecovery: boolean,
): EncounterQuestionBackupEntry[] {
  return rows.map((row) => ({
    id: row.id,
    ...(disasterRecovery
      ? { textEncrypted: encodeSealedBytes(row.textEncrypted) }
      : {
          text: openSealedBytesForExport(row.textEncrypted, "visit question"),
        }),
    done: row.done,
    position: row.position,
    ...(row.externalId ? { externalId: row.externalId } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

/** Write the questions of the visits just restored. */
export async function restoreEncounterQuestions(
  tx: Prisma.TransactionClient,
  ownerId: string,
  encounters: ReadonlyArray<{
    id: string;
    questions?: ReadonlyArray<EncounterQuestionBackupEntry>;
  }>,
  unopened: string[],
): Promise<void> {
  const rows = encounters.flatMap((encounter) =>
    (encounter.questions ?? []).flatMap((entry) => {
      const textEncrypted = sealBytesForRestore(
        entry.textEncrypted,
        entry.text,
        `encounters.${encounter.id}.questions.${entry.id}.textEncrypted`,
        unopened,
      );
      if (!textEncrypted) return [];
      return [
        {
          id: entry.id,
          userId: ownerId,
          encounterId: encounter.id,
          textEncrypted,
          done: entry.done,
          position: entry.position,
          externalId: entry.externalId ?? null,
          createdAt: new Date(entry.createdAt),
          updatedAt: new Date(entry.updatedAt),
        },
      ];
    }),
  );
  if (rows.length > 0) await tx.encounterQuestion.createMany({ data: rows });
}
