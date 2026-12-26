"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";
import { apiDelete, apiGet } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import { invalidateCycleDataPurge, queryKeys } from "@/lib/query-keys";

/**
 * Whether any cycle data is stored, tracking on or off. Read fresh on every
 * mount: logging a day does not evict this key.
 */
export function useHasCycleData(enabled: boolean): boolean {
  const { data } = useQuery({
    queryKey: queryKeys.cyclePrefs(),
    enabled,
    queryFn: () =>
      apiGet<{ hasCycleData: boolean }>("/api/auth/me/cycle-prefs"),
    staleTime: 0,
  });
  return data?.hasCycleData === true;
}

/**
 * Delete all cycle data. The reads are evicted on a failure too: a request
 * that timed out may have deleted everything, and only the server knows.
 */
export function useDeleteCycleData() {
  const qc = useQueryClient();
  const { t } = useTranslations();
  return useMutation({
    mutationFn: () => apiDelete<{ purged: boolean }>("/api/cycle/all"),
    onSuccess: () =>
      toastWrittenOutcome("success", t("cycle.deleteAll.success")),
    onError: (failure) =>
      showErrorToast(t("cycle.deleteAll.error"), { cause: failure }),
    onSettled: () => invalidateCycleDataPurge(qc),
  });
}
