"use client";

/**
 * The fold setting's read and write (1.51), shared by the admin card and the
 * server setup's data step. Kept apart from the card so the setup page does
 * not carry the card's rows and formatters.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiGet, apiPut } from "@/lib/api/api-fetch";
import { queryKeys } from "@/lib/query-keys";
import type {
  DenseIntradayFoldState,
  DenseIntradayFoldUpdate,
} from "@/lib/validations/dense-intraday-fold";

const ENDPOINT = "/api/admin/dense-intraday-fold";

export function useDenseIntradayFold() {
  return useQuery({
    queryKey: queryKeys.adminDenseIntradayFold(),
    queryFn: () => apiGet<DenseIntradayFoldState>(ENDPOINT),
    // The first estimate counts every raw sample and takes seconds; its card
    // has a skeleton of its own.
    meta: { holdsReveal: false },
  });
}

/** The write; each caller says what follows it (a toast, the next step). */
export function useUpdateDenseIntradayFold() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (update: DenseIntradayFoldUpdate) =>
      apiPut<DenseIntradayFoldState>(ENDPOINT, update),
    onSuccess: (next) => {
      // The write's answer carries no estimate; keep the one on screen.
      queryClient.setQueryData<DenseIntradayFoldState>(
        queryKeys.adminDenseIntradayFold(),
        (prev) => ({ ...next, estimate: prev?.estimate ?? null }),
      );
    },
  });
}

/** "90 days", "180 days", "1 year". */
export function foldDaysLabel(
  days: number,
  t: (key: string, values?: Record<string, string | number>) => string,
): string {
  return days === 365
    ? t("admin.denseFold.oneYear")
    : t("admin.denseFold.days", { count: days });
}
