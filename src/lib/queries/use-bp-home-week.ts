"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "@/hooks/use-auth";
import { apiGet, apiPost } from "@/lib/api/api-fetch";
import type { BpHomeWeekView } from "@/lib/bp-home-week/rule";
import { queryKeys } from "@/lib/query-keys";
import type { BpHomeWeekStart } from "@/lib/validations/bp-home-week";

const PATH = "/api/measurements/blood-pressure/home-week";

interface BpHomeWeekResponse {
  week: BpHomeWeekView | null;
}

/** The guided blood pressure week as the server worked it out, or null. */
export function useBpHomeWeek() {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: queryKeys.bpHomeWeek(),
    queryFn: () => apiGet<BpHomeWeekResponse>(PATH),
    staleTime: 60_000,
    // A window opens and a waiting reading lapses by the clock alone.
    refetchInterval: (query) =>
      query.state.data?.week?.status === "active" ? 60_000 : false,
    enabled: isAuthenticated,
  });
}

/** Start a week, or end the running one. */
export function useBpHomeWeekMutations() {
  const queryClient = useQueryClient();
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.bpHomeWeek() });
    // The start page's offer goes with the start.
    void queryClient.invalidateQueries({ queryKey: queryKeys.dailyDigest() });
  };
  const start = useMutation({
    mutationFn: (body: BpHomeWeekStart) =>
      apiPost<BpHomeWeekResponse>(PATH, body),
    // Refused because one runs already: the page then shows that one.
    onSettled: refresh,
  });
  const cancel = useMutation({
    mutationFn: (id: string) =>
      apiPost<BpHomeWeekResponse>(`${PATH}/${id}/cancel`, {}),
    onSettled: refresh,
  });
  return { start, cancel };
}
