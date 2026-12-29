"use client";

/**
 * v1.40 — person-defined symptoms: read and write hooks.
 *
 * Reads unwrap the envelope through `apiGet`; every key comes from the
 * factory (`queryKeys.symptom*`, under the `["illness"]` root). Every write
 * evicts the whole illness tree, because the episode detail lists the
 * occurrences filed against it and the definition summaries count them, and
 * the day and timeline roots, which show each occurrence.
 */
import { TOASTS_ERROR } from "@/lib/api/mutation-feedback";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";

import { apiDelete, apiGet, apiPatch } from "@/lib/api/api-fetch";
import { useIdempotentPost } from "@/lib/api/use-idempotent-post";
import { invalidateKeys, queryKeys } from "@/lib/query-keys";
import { latestIntensityById } from "./symptom-chip-filter";
import type {
  SymptomDefinitionDTO,
  SymptomEventDTO,
} from "@/lib/symptoms/shared";

export interface SymptomDefinitionList {
  definitions: SymptomDefinitionDTO[];
  limit: number;
}

export interface SymptomEventList {
  events: SymptomEventDTO[];
  limit: number;
  hasMore: boolean;
}

export interface SymptomEventCreateInput {
  definitionId: string;
  intensity: number;
  occurredAt?: string;
  note?: string | null;
  episodeId?: string | null;
}

export interface SymptomEventUpdateInput {
  occurredAt?: string;
  intensity?: number;
  note?: string | null;
  episodeId?: string | null;
}

/** The record's symptom list; `includeHidden` adds the hidden ones. */
export function useSymptomDefinitions(includeHidden = false, enabled = true) {
  return useQuery({
    queryKey: queryKeys.symptomDefinitions(includeHidden),
    enabled,
    queryFn: () =>
      apiGet<SymptomDefinitionList>(
        `/api/symptoms/definitions?includeHidden=${includeHidden}`,
      ),
  });
}

/** Occurrences per request while walking a window. */
const SYMPTOM_EVENTS_PAGE_SIZE = 500;

/**
 * Every occurrence inside `[from, to]` (ISO instants), newest first, read page
 * by page. The route answers at most one page and says `hasMore`; each
 * further page asks up to the oldest instant already read (`to` is
 * inclusive, so the boundary instant comes back and is dropped by id). A
 * chronic episode can hold more than one page, and a single capped read
 * showed only its newest part.
 */
export async function loadSymptomEvents(
  from: string,
  to: string,
  episodeId: string | null,
  fetchPage: (url: string) => Promise<SymptomEventList> = (url) =>
    apiGet<SymptomEventList>(url),
): Promise<SymptomEventList> {
  const seen = new Set<string>();
  const events: SymptomEventDTO[] = [];
  let upTo = to;
  for (;;) {
    const params = new URLSearchParams({
      from,
      to: upTo,
      limit: String(SYMPTOM_EVENTS_PAGE_SIZE),
    });
    if (episodeId) params.set("episodeId", episodeId);
    const page = await fetchPage(`/api/symptoms/events?${params}`);
    let added = 0;
    for (const event of page.events) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      events.push(event);
      added += 1;
    }
    const oldest = page.events[page.events.length - 1];
    // A page that adds nothing (a full page of one instant) cannot move the
    // bound, so it ends the walk rather than repeating forever.
    if (!page.hasMore || !oldest || added === 0) {
      return { events, limit: SYMPTOM_EVENTS_PAGE_SIZE, hasMore: false };
    }
    upTo = oldest.occurredAt;
  }
}

/**
 * Occurrences inside `[from, to]` (ISO instants), optionally only those filed
 * against one episode. Every one of them, newest first.
 */
export function useSymptomEvents(
  from: string,
  to: string,
  options: { episodeId?: string | null; enabled?: boolean } = {},
) {
  const episodeId = options.episodeId ?? null;
  return useQuery({
    queryKey: queryKeys.symptomEvents(from, to, episodeId),
    enabled: options.enabled ?? true,
    queryFn: () => loadSymptomEvents(from, to, episodeId),
  });
}

/** Enough of the newest occurrences to find each symptom's last intensity. */
const LATEST_EVENTS_LIMIT = 200;

/**
 * Each symptom's most recent intensity, for the entry form to start that
 * symptom's slider on. An empty map while it loads or when it fails: the
 * slider then starts unset, as it always did.
 */
export function useLatestSymptomIntensities(
  enabled = true,
): Map<string, number> {
  const query = useQuery({
    queryKey: queryKeys.symptomLatestEvents(),
    enabled,
    queryFn: () =>
      apiGet<SymptomEventList>(
        `/api/symptoms/events?limit=${LATEST_EVENTS_LIMIT}`,
      ),
  });
  return latestIntensityById(query.data?.events ?? []);
}

/**
 * What a symptom write reaches: the illness tree its keys live under, and the
 * day and the timeline, which list every occurrence. Nothing on the dashboard
 * or the Today digest reads symptoms.
 */
export function invalidateSymptomReads(qc: QueryClient) {
  return invalidateKeys(qc, [
    queryKeys.illness(),
    queryKeys.dayRoot(),
    queryKeys.timelineRoot(),
  ]);
}

// Not returned, so a save reports as soon as it lands rather than after
// every read it touches has refetched.
function useInvalidateSymptoms() {
  const qc = useQueryClient();
  return () => void invalidateSymptomReads(qc);
}

export function useCreateSymptomDefinition() {
  const invalidate = useInvalidateSymptoms();
  // One key until a save lands, so a retry after a timeout is not a second
  // symptom.
  const post = useIdempotentPost();
  return useMutation({
    mutationFn: (input: { label: string; icon?: string | null }) =>
      post<SymptomDefinitionDTO>("/api/symptoms/definitions", input),
    onSuccess: invalidate,
  });
}

/** `meta`: {@link TOASTS_ERROR} where the caller shows no failure itself. */
export function useUpdateSymptomDefinition(meta?: typeof TOASTS_ERROR) {
  const invalidate = useInvalidateSymptoms();
  return useMutation({
    meta,
    mutationFn: ({
      id,
      input,
    }: {
      id: string;
      input: {
        label?: string;
        icon?: string | null;
        isActive?: boolean;
        sortOrder?: number;
      };
    }) =>
      apiPatch<SymptomDefinitionDTO>(`/api/symptoms/definitions/${id}`, input),
    onSuccess: invalidate,
  });
}

export function useDeleteSymptomDefinition() {
  const invalidate = useInvalidateSymptoms();
  return useMutation({
    meta: TOASTS_ERROR,
    mutationFn: ({ id, purge }: { id: string; purge: boolean }) =>
      apiDelete<{ deleted: true; purged: boolean; eventsDeleted: number }>(
        `/api/symptoms/definitions/${id}${purge ? "?purge=true" : ""}`,
      ),
    onSuccess: invalidate,
  });
}

/**
 * A save that stopped part way: the definitions whose occurrence landed
 * before `cause` refused the next one.
 */
export class SymptomSaveError extends Error {
  constructor(
    readonly saved: string[],
    readonly cause: unknown,
  ) {
    super("Symptom save stopped part way");
  }
}

/**
 * Log one occurrence per input, one after the other, through the ordinary
 * create route. Each create runs under one `Idempotency-Key` until it is
 * answered, so retrying after a timeout replays it instead of writing it
 * twice. A refusal stops the run with a {@link SymptomSaveError} naming what
 * already landed, so the form can keep only the rest.
 */
export function useLogSymptomEvents() {
  const invalidate = useInvalidateSymptoms();
  const post = useIdempotentPost();
  return useMutation({
    mutationFn: async (inputs: SymptomEventCreateInput[]) => {
      const saved: string[] = [];
      const events: SymptomEventDTO[] = [];
      try {
        for (const input of inputs) {
          events.push(
            await post<SymptomEventDTO>("/api/symptoms/events", input),
          );
          saved.push(input.definitionId);
        }
      } catch (cause) {
        throw new SymptomSaveError(saved, cause);
      }
      return events;
    },
    onSettled: invalidate,
  });
}

export function useUpdateSymptomEvent() {
  const invalidate = useInvalidateSymptoms();
  return useMutation({
    mutationFn: ({
      id,
      input,
    }: {
      id: string;
      input: SymptomEventUpdateInput;
    }) => apiPatch<SymptomEventDTO>(`/api/symptoms/events/${id}`, input),
    onSuccess: invalidate,
  });
}

export function useDeleteSymptomEvent() {
  const invalidate = useInvalidateSymptoms();
  return useMutation({
    meta: TOASTS_ERROR,
    mutationFn: (id: string) =>
      apiDelete<{ deleted: true }>(`/api/symptoms/events/${id}`),
    onSuccess: invalidate,
  });
}
