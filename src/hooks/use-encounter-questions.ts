"use client";

/**
 * The questions of one visit: read with the visit's detail, written one at a
 * time through the item routes, so a question another device added is never
 * overwritten.
 *
 * A tick shows at once. The writes of one visit run one after another, and an
 * answer replaces the list only when no other write is waiting: the answer to
 * the first of three quick ticks would take the other two back otherwise.
 */
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { Encounter } from "@/hooks/use-encounters";
import { ApiError, apiDelete, apiGet, apiPatch } from "@/lib/api/api-fetch";
import { useIdempotentPost } from "@/lib/api/use-idempotent-post";
import type { EncounterQuestionListDTO } from "@/lib/encounters/questions";
import type { RelatedLink } from "@/lib/links/related";
import { queryKeys } from "@/lib/query-keys";
import { randomId } from "@/lib/random-id";

export type EncounterDetail = Encounter & { related?: RelatedLink[] };

export type QuestionWrite =
  | { kind: "add"; text: string }
  | {
      kind: "change";
      id: string;
      text?: string;
      done?: boolean;
      index?: number;
    }
  | { kind: "remove"; id: string };

export function useEncounterDetail(encounterId: string) {
  return useQuery({
    queryKey: queryKeys.encounter(encounterId),
    queryFn: () =>
      apiGet<EncounterDetail>(
        `/api/encounters/${encodeURIComponent(encounterId)}`,
      ),
  });
}

/**
 * For the visit's own Save: `stored` sends every question still in a field,
 * a refused one that came back into it included, waits for every write under
 * way and is true when all of them were stored and no words are left in the
 * card that no field can take (`visit-question-stranded`): the sheet would
 * close over them.
 * The visit's edit goes out after them, because it can lock the list and a
 * question that arrives behind it is refused.
 */
export function useQuestionsStored(encounterId: string | undefined) {
  const qc = useQueryClient();
  const [waiting, setWaiting] = useState(false);
  const settle = () => {
    // The field somebody is in sends when it is left, which a tap on a button
    // does not do on every phone. Any other holds text only when it was
    // refused, and sends it again.
    const field = document.activeElement;
    for (const form of document.querySelectorAll<HTMLFormElement>(
      '[data-slot="visit-questions"] form',
    )) {
      const text = form.querySelector<HTMLElement>("input, textarea");
      if (text && text === field) text.blur();
      else form.requestSubmit();
    }
    const cache = qc.getMutationCache();
    const writes = encounterId
      ? cache.findAll({
          mutationKey: queryKeys.encounterQuestions(encounterId),
          status: "pending",
        })
      : [];
    return new Promise<boolean>((resolve) => {
      let stop = () => {};
      const check = () => {
        if (writes.some((write) => write.state.status === "pending")) return;
        stop();
        resolve(writes.every((write) => write.state.status === "success"));
      };
      stop = cache.subscribe(check);
      check();
    });
  };
  const stored = async () => {
    setWaiting(true);
    const all = await settle();
    setWaiting(false);
    const stranded = document.querySelector(
      '[data-slot="visit-question-stranded"]',
    );
    stranded?.scrollIntoView({ block: "nearest" });
    return all && !stranded;
  };
  /**
   * For the sheet's question before it closes: whether the card holds words
   * the server does not, in a field, stranded or still on their way.
   */
  const unsaved = () =>
    document.querySelector('[data-slot="visit-questions"] [data-unsaved]') !==
      null ||
    (encounterId !== undefined &&
      qc
        .getMutationCache()
        .findAll({
          mutationKey: queryKeys.encounterQuestions(encounterId),
          status: "pending",
        })
        .some(({ state }) => "text" in (state.variables as QuestionWrite)));
  return { waiting, stored, unsaved };
}

export function useQuestionWrite(encounterId: string) {
  const qc = useQueryClient();
  const post = useIdempotentPost();
  // The id each unstored question goes out under. A gateway's 502 settles the
  // Idempotency-Key although the server may have stored the question, and the
  // second try is told apart from a new question by this id alone.
  const unstored = useRef(new Map<string, string>());
  const detailKey = queryKeys.encounter(encounterId);
  const mutationKey = queryKeys.encounterQuestions(encounterId);
  const base = `/api/encounters/${encodeURIComponent(encounterId)}/questions`;
  const isLast = () => qc.isMutating({ mutationKey }) === 1;
  const show = (
    next: (visit: EncounterDetail) => Partial<EncounterQuestionListDTO>,
  ) =>
    qc.setQueryData<EncounterDetail>(detailKey, (visit) =>
      visit ? { ...visit, ...next(visit) } : visit,
    );

  return useMutation({
    mutationKey,
    scope: { id: mutationKey.join(":") },
    mutationFn: async (write: QuestionWrite) => {
      if (write.kind === "add") {
        const { text } = write;
        const externalId = unstored.current.get(text) ?? randomId();
        unstored.current.set(text, externalId);
        try {
          const list = await post<EncounterQuestionListDTO>(base, {
            text,
            externalId,
          });
          unstored.current.delete(text);
          return list;
        } catch (error) {
          // Stored after all and deleted since. Sent once more it is a new
          // question, under an id of its own.
          if (error instanceof ApiError && error.status === 410) {
            unstored.current.delete(text);
          }
          throw error;
        }
      }
      const path = `${base}/${encodeURIComponent(write.id)}`;
      if (write.kind === "remove") {
        return apiDelete<EncounterQuestionListDTO>(path);
      }
      const { text, done, index } = write;
      return apiPatch<EncounterQuestionListDTO>(path, { text, done, index });
    },
    onMutate: async (write) => {
      if (write.kind !== "change" || write.done === undefined) return;
      const { id, done } = write;
      await qc.cancelQueries({ queryKey: detailKey });
      show(({ questions = [] }) => ({
        questions: questions.map((q) => (q.id === id ? { ...q, done } : q)),
      }));
    },
    onSuccess: ({ questions, questionsRevision }) => {
      if (isLast()) show(() => ({ questions, questionsRevision }));
    },
    // Settled either way: a refusal means the list on screen is not the
    // stored one, and the report's offer reads the questions off the visit
    // list. No daily read carries them, and the report picker asks anew each
    // time it opens, so the visit reads are enough.
    onSettled: () => {
      if (isLast()) {
        void qc.invalidateQueries({ queryKey: queryKeys.encounters() });
      }
    },
  });
}
