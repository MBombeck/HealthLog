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
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { Encounter } from "@/hooks/use-encounters";
import { apiDelete, apiGet, apiPatch } from "@/lib/api/api-fetch";
import { useIdempotentPost } from "@/lib/api/use-idempotent-post";
import type { EncounterQuestionListDTO } from "@/lib/encounters/questions";
import type { RelatedLink } from "@/lib/links/related";
import { queryKeys } from "@/lib/query-keys";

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

export function useQuestionWrite(encounterId: string) {
  const qc = useQueryClient();
  const post = useIdempotentPost();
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
    mutationFn: (write: QuestionWrite) => {
      if (write.kind === "add") {
        return post<EncounterQuestionListDTO>(base, { text: write.text });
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
    // list. No daily read carries them, so the visit reads are enough.
    onSettled: () => {
      if (isLast()) {
        void qc.invalidateQueries({ queryKey: queryKeys.encounters() });
      }
    },
  });
}
