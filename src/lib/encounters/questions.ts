/**
 * The questions a person wrote down for a visit, read.
 *
 * One row per question (`EncounterQuestion`), its text sealed like the visit
 * reason. A row that does not open is left out of what a caller sees, and the
 * writes (`question-writes.ts`) keep it: a missing key is no reason to delete
 * what somebody wrote.
 *
 * `questionsRevision` is computed from the list as it is published and stored
 * nowhere, so it changes with every change of the list and with nothing else.
 */
import { createHash } from "node:crypto";

import type { Prisma } from "@/generated/prisma/client";
import { decryptFromBytes } from "@/lib/ai/coach/bytes-codec";
import { getEvent } from "@/lib/logging/context";

/** One question on the wire. */
export interface EncounterQuestionDTO {
  id: string;
  text: string;
  done: boolean;
}

/** The list as every answer that carries it names it. */
export interface EncounterQuestionListDTO {
  /** In the person's order. */
  questions: EncounterQuestionDTO[];
  /** Opaque: equal while the list is unchanged. */
  questionsRevision: string;
}

/** The questions of a visit, in order; the relation arm and the plain read. */
export const ENCOUNTER_QUESTIONS_READ = {
  orderBy: [{ position: "asc" }, { id: "asc" }],
  select: { id: true, textEncrypted: true, done: true, position: true },
} satisfies Prisma.EncounterQuestionFindManyArgs;

export type EncounterQuestionRow = Prisma.EncounterQuestionGetPayload<
  typeof ENCOUNTER_QUESTIONS_READ
>;

/** The questions that open, in order. */
export function readableQuestions(
  rows: readonly EncounterQuestionRow[],
): EncounterQuestionDTO[] {
  return rows.flatMap((row) => {
    try {
      return [
        {
          id: row.id,
          text: decryptFromBytes(row.textEncrypted),
          done: row.done,
        },
      ];
    } catch {
      getEvent()?.addWarning("encounter question decrypt failed");
      return [];
    }
  });
}

function questionsRevision(questions: readonly EncounterQuestionDTO[]): string {
  return createHash("sha256")
    .update(JSON.stringify(questions.map((q) => [q.id, q.text, q.done])))
    .digest("hex")
    .slice(0, 16);
}

export function toQuestionList(
  rows: readonly EncounterQuestionRow[],
): EncounterQuestionListDTO {
  const questions = readableQuestions(rows);
  return { questions, questionsRevision: questionsRevision(questions) };
}
