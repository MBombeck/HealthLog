/**
 * The writes on a visit's questions: one question at a time, or the whole list
 * beside the visit's other fields.
 *
 * Every write locks the visit's row first and only then reads its status and
 * its questions, so two devices take turns: the cap holds, positions stay
 * without gaps, and a visit marked done stops taking questions at one point
 * in time. A question is writable while the visit is PLANNED. Afterwards the
 * list stays readable, exactly as it was.
 */
import type { EncounterStatus, Prisma } from "@/generated/prisma/client";
import { encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import { apiError } from "@/lib/api-response";
import {
  ENCOUNTER_QUESTIONS_READ,
  readableQuestions,
  toQuestionList,
  type EncounterQuestionDTO,
  type EncounterQuestionListDTO,
  type EncounterQuestionRow,
} from "@/lib/encounters/questions";
import { ENCOUNTER_QUESTIONS_MAX } from "@/lib/encounters/question-limits";
import { lockVisit } from "@/lib/encounters/visit-lock";
import type {
  EncounterQuestionCreate,
  EncounterQuestionEntry,
  EncounterQuestionUpdate,
} from "@/lib/validations/encounter-questions";

type Tx = Prisma.TransactionClient;

export interface QuestionScope {
  userId: string;
  encounterId: string;
}

export type QuestionRefusal =
  | "visit-not-found"
  | "question-not-found"
  | "questions-locked"
  | "questions-limit"
  | "questions-changed";

/** The answer to a refused question write. */
export function questionRefusal(refusal: QuestionRefusal): Response {
  switch (refusal) {
    case "visit-not-found":
      return apiError("Visit not found", 404);
    case "question-not-found":
      return apiError("Question not found", 404, {
        errorCode: "encounter.question-not-found",
      });
    case "questions-locked":
      return apiError(
        "Questions can only be changed while the visit is planned",
        409,
        { errorCode: "encounter.questions-locked" },
      );
    case "questions-limit":
      return apiError(
        `A visit holds at most ${ENCOUNTER_QUESTIONS_MAX} questions`,
        422,
        { errorCode: "encounter.questions-limit" },
      );
    case "questions-changed":
      return apiError(
        "The questions have changed since they were loaded",
        409,
        { errorCode: "encounter.questions-changed" },
      );
  }
}

interface LockedList {
  status: EncounterStatus;
  occurredAt: Date;
  rows: EncounterQuestionRow[];
  readable: EncounterQuestionDTO[];
}

/** Lock the caller's live visit, then read its status and its questions. */
async function lockList(
  tx: Tx,
  { userId, encounterId }: QuestionScope,
): Promise<LockedList | null> {
  const visit = await lockVisit(tx, { userId, encounterId });
  if (!visit) return null;
  const rows = await readRows(tx, { userId, encounterId });
  return { ...visit, rows, readable: readableQuestions(rows) };
}

function readRows(tx: Tx, scope: QuestionScope) {
  return tx.encounterQuestion.findMany({
    where: { userId: scope.userId, encounterId: scope.encounterId },
    ...ENCOUNTER_QUESTIONS_READ,
  });
}

/** Number `ids` from 0, then the rows that did not open; write what moved. */
async function writeOrder(
  tx: Tx,
  scope: QuestionScope,
  ids: readonly string[],
): Promise<void> {
  const rows = await readRows(tx, scope);
  const named = new Set(ids);
  const order = [...ids, ...rows.map((r) => r.id).filter((r) => !named.has(r))];
  const positions = new Map(rows.map((row) => [row.id, row.position]));
  for (const [position, id] of order.entries()) {
    if (positions.get(id) === position) continue;
    await tx.encounterQuestion.update({ where: { id }, data: { position } });
  }
}

export type QuestionWriteResult = EncounterQuestionListDTO & {
  question: EncounterQuestionDTO;
};

async function resultFor(
  tx: Tx,
  scope: QuestionScope,
  questionId: string,
): Promise<QuestionWriteResult> {
  const list = toQuestionList(await readRows(tx, scope));
  const question = list.questions.find((q) => q.id === questionId);
  if (!question) throw new Error("question missing after its own write");
  return { question, ...list };
}

/** Marks a visit keeps of its deleted questions; the oldest fall out. */
const DELETED_QUESTIONS_MAX = 200;

async function readMarks(tx: Tx, scope: QuestionScope): Promise<string[]> {
  const { deletedQuestions } = await tx.encounter.findUniqueOrThrow({
    where: { id: scope.encounterId },
    select: { deletedQuestions: true },
  });
  return deletedQuestions;
}

/** The row id of the deleted question the app knew as `externalId`. */
async function deletedQuestionId(
  tx: Tx,
  scope: QuestionScope,
  externalId: string,
): Promise<string | null> {
  for (const mark of await readMarks(tx, scope)) {
    const space = mark.indexOf(" ");
    if (mark.slice(space + 1) === externalId) return mark.slice(0, space);
  }
  return null;
}

/**
 * Delete questions, words and all. What stays is a mark on the visit, the row
 * id and the app's own id, so a create that arrives late does not bring a
 * deleted question back.
 */
async function deleteQuestions(
  tx: Tx,
  scope: QuestionScope,
  ids: string[],
): Promise<void> {
  const where = {
    userId: scope.userId,
    encounterId: scope.encounterId,
    id: { in: ids },
  };
  const named = await tx.encounterQuestion.findMany({
    where: { ...where, externalId: { not: null } },
    orderBy: { position: "asc" },
    select: { id: true, externalId: true },
  });
  await tx.encounterQuestion.deleteMany({ where });
  if (named.length === 0) return;
  const marks = [
    ...(await readMarks(tx, scope)),
    ...named.map((row) => `${row.id} ${row.externalId}`),
  ];
  await tx.encounter.update({
    where: { id: scope.encounterId },
    data: { deletedQuestions: marks.slice(-DELETED_QUESTIONS_MAX) },
  });
}

/**
 * Add one question, at `index` or at the end.
 *
 * An `externalId` the visit already holds is a repeat after a lost answer: it
 * writes nothing (`created` is false) and answers with the question as it
 * stands now, also on a visit that is over or full. Refusing it there would
 * tell the app that a stored question was lost. One that names a question
 * deleted since writes nothing either and answers `deletedId`.
 */
export async function addQuestion(
  tx: Tx,
  scope: QuestionScope,
  entry: EncounterQuestionCreate,
): Promise<
  | QuestionRefusal
  | { deletedId: string }
  | { created: boolean; result: QuestionWriteResult }
> {
  const list = await lockList(tx, scope);
  if (!list) return "visit-not-found";
  if (entry.externalId) {
    const held = await tx.encounterQuestion.findFirst({
      where: {
        userId: scope.userId,
        encounterId: scope.encounterId,
        externalId: entry.externalId,
      },
      select: { id: true },
    });
    if (held) {
      return { created: false, result: await resultFor(tx, scope, held.id) };
    }
    const deletedId = await deletedQuestionId(tx, scope, entry.externalId);
    if (deletedId) return { deletedId };
  }
  if (list.status !== "PLANNED") return "questions-locked";
  if (list.readable.length >= ENCOUNTER_QUESTIONS_MAX) return "questions-limit";
  const created = await tx.encounterQuestion.create({
    data: {
      userId: scope.userId,
      encounterId: scope.encounterId,
      textEncrypted: encryptToBytes(entry.text),
      done: entry.done ?? false,
      position: list.rows.length,
      externalId: entry.externalId ?? null,
    },
    select: { id: true },
  });
  const ids = list.readable.map((q) => q.id);
  ids.splice(entry.index ?? ids.length, 0, created.id);
  await writeOrder(tx, scope, ids);
  return { created: true, result: await resultFor(tx, scope, created.id) };
}

/**
 * Change the named fields of one question; the rest of the list stays.
 * `before` is what the audit row files of the overwritten question: its flag
 * and its place, never its text.
 */
export async function updateQuestion(
  tx: Tx,
  scope: QuestionScope & { questionId: string },
  entry: EncounterQuestionUpdate,
): Promise<
  | QuestionRefusal
  | { before: { done: boolean; index: number }; result: QuestionWriteResult }
> {
  const list = await lockList(tx, scope);
  if (!list) return "visit-not-found";
  const place = list.readable.findIndex((q) => q.id === scope.questionId);
  if (place === -1) return "question-not-found";
  if (list.status !== "PLANNED") return "questions-locked";
  if (entry.text !== undefined || entry.done !== undefined) {
    await tx.encounterQuestion.update({
      where: { id: scope.questionId },
      data: {
        ...(entry.text !== undefined
          ? { textEncrypted: encryptToBytes(entry.text) }
          : {}),
        ...(entry.done !== undefined ? { done: entry.done } : {}),
      },
    });
  }
  if (entry.index !== undefined) {
    const ids = list.readable
      .map((q) => q.id)
      .filter((id) => id !== scope.questionId);
    ids.splice(entry.index, 0, scope.questionId);
    await writeOrder(tx, scope, ids);
  }
  return {
    before: { done: list.readable[place].done, index: place },
    result: await resultFor(tx, scope, scope.questionId),
  };
}

/**
 * Remove one question. One already gone is no error, so a repeat is safe;
 * `removedFrom` is the visit's instant when a row went, null when none did.
 */
export async function removeQuestion(
  tx: Tx,
  scope: QuestionScope & { questionId: string },
): Promise<
  QuestionRefusal | { removedFrom: Date | null; list: EncounterQuestionListDTO }
> {
  const list = await lockList(tx, scope);
  if (!list) return "visit-not-found";
  if (!list.readable.some((q) => q.id === scope.questionId)) {
    return { removedFrom: null, list: toQuestionList(list.rows) };
  }
  if (list.status !== "PLANNED") return "questions-locked";
  await deleteQuestions(tx, scope, [scope.questionId]);
  await writeOrder(
    tx,
    scope,
    list.readable.map((q) => q.id).filter((id) => id !== scope.questionId),
  );
  return {
    removedFrom: list.occurredAt,
    list: toQuestionList(await readRows(tx, scope)),
  };
}

/**
 * Check a replacement of the whole list and return the write, or why not.
 *
 * Checked before the visit edit writes anything and written with it, so a
 * refused edit leaves both alone. Every edit locks the visit here, one without
 * a list too: it locks the visit's reminder next (`visit-lock.ts` has the
 * order). The caller names the
 * list it edited: rows it never saw are never deleted by leaving them out. The
 * list is judged against the status the visit has or gets: ticking off and
 * marking done is one edit. The same list sent back is no write, so a form that
 * always sends everything keeps working on a visit that is over.
 */
export async function planQuestionReplace(
  tx: Tx,
  scope: QuestionScope,
  edit: {
    questions?: EncounterQuestionEntry[];
    questionsRevision?: string;
    status?: EncounterStatus;
  },
): Promise<QuestionRefusal | (() => Promise<void>)> {
  const entries = edit.questions;
  const list = await lockList(tx, scope);
  if (!list) return "visit-not-found";
  if (!entries) return async () => {};
  if (edit.questionsRevision !== toQuestionList(list.rows).questionsRevision) {
    return "questions-changed";
  }
  const unchanged =
    entries.length === list.readable.length &&
    entries.every(
      (entry, i) =>
        entry.text === list.readable[i].text &&
        entry.done === list.readable[i].done,
    );
  if (unchanged) return async () => {};
  if (list.status !== "PLANNED" && edit.status !== "PLANNED") {
    return "questions-locked";
  }
  return () => replaceList(tx, scope, list.readable, entries);
}

async function replaceList(
  tx: Tx,
  scope: QuestionScope,
  current: readonly EncounterQuestionDTO[],
  entries: readonly EncounterQuestionEntry[],
): Promise<void> {
  const free = new Map(current.map((q) => [q.id, q]));
  // Rows named by id are claimed first, so an entry without one never takes
  // the row of an entry that names it.
  const claimed = entries.map((entry) => {
    const row = entry.id ? free.get(entry.id) : undefined;
    if (row) free.delete(row.id);
    return row;
  });
  const ids: string[] = [];
  for (const [i, entry] of entries.entries()) {
    let row = claimed[i];
    if (!row && !entry.id) {
      row = [...free.values()].find((q) => q.text === entry.text);
      if (row) free.delete(row.id);
    }
    if (!row) {
      const created = await tx.encounterQuestion.create({
        data: {
          userId: scope.userId,
          encounterId: scope.encounterId,
          textEncrypted: encryptToBytes(entry.text),
          done: entry.done,
          position: i,
        },
        select: { id: true },
      });
      ids.push(created.id);
      continue;
    }
    if (row.text !== entry.text || row.done !== entry.done) {
      await tx.encounterQuestion.update({
        where: { id: row.id },
        data: {
          ...(row.text !== entry.text
            ? { textEncrypted: encryptToBytes(entry.text) }
            : {}),
          done: entry.done,
        },
      });
    }
    ids.push(row.id);
  }
  if (free.size > 0) await deleteQuestions(tx, scope, [...free.keys()]);
  await writeOrder(tx, scope, ids);
}
