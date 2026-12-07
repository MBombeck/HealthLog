"use client";

import { useQuery } from "@tanstack/react-query";

import { useAuth } from "@/hooks/use-auth";
import { apiGet } from "@/lib/api/api-fetch";
import { queryKeys } from "@/lib/query-keys";
import type { ScreenTimeResponse } from "@/lib/validations/screen-time";

/** The screen-time days of the last `days` local days, as the server read them. */
export function useScreenTimeDays(days: number) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: queryKeys.screenTimeDays(days),
    queryFn: () => apiGet<ScreenTimeResponse>(`/api/screen-time?days=${days}`),
    staleTime: 60_000,
    enabled: isAuthenticated,
  });
}
