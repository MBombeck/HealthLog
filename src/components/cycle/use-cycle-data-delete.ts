"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";
import { ApiError, apiDelete, apiGet } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import { invalidateCycleDataPurge, queryKeys } from "@/lib/query-keys";

interface CycleDataState {
  hasCycleData: boolean;
  /** Rises with every deletion; null before the first. */
  cycleDataDeletedAt: string | null;
}

const readState = () => apiGet<CycleDataState>("/api/auth/me/cycle-prefs");

/** The server refused, so nothing was deleted. Any other failure is open. */
function isRefusal(failure: unknown): boolean {
  return (
    failure instanceof ApiError && failure.status >= 400 && failure.status < 500
  );
}

/**
 * Whether a deletion went through since `before` was read. Only a later mark
 * says so: the same one may mean the request is still running, and an empty
 * record may have been empty all along. Both marks are the server's.
 */
async function wasDeletedSince(before: string | null): Promise<boolean> {
  const after = await readState().then(
    (state) => state.cycleDataDeletedAt,
    () => null,
  );
  if (after === null) return false;
  return before === null || Date.parse(after) > Date.parse(before);
}

class UnclearDeletionError extends Error {}

/**
 * Whether any cycle data is stored, tracking on or off. Read fresh on every
 * mount: logging a day does not evict this key.
 */
export function useHasCycleData(enabled: boolean): boolean {
  const { data } = useQuery({
    queryKey: queryKeys.cyclePrefs(),
    enabled,
    queryFn: readState,
    staleTime: 0,
  });
  return data?.hasCycleData === true;
}

/**
 * Delete all cycle data. A request that timed out may have deleted everything
 * and only the server knows, so an open answer is checked against the mark
 * read before, and the reads are evicted on a failure too.
 */
export function useDeleteCycleData() {
  const qc = useQueryClient();
  const { t } = useTranslations();
  return useMutation({
    mutationFn: async () => {
      const before = (await readState()).cycleDataDeletedAt;
      try {
        await apiDelete<{ purged: boolean }>("/api/cycle/all");
      } catch (failure) {
        if (isRefusal(failure)) throw failure;
        if (await wasDeletedSince(before)) return;
        throw new UnclearDeletionError("cycle deletion unclear", {
          cause: failure,
        });
      }
    },
    onSuccess: () =>
      toastWrittenOutcome("success", t("cycle.deleteAll.success")),
    onError: (failure) =>
      failure instanceof UnclearDeletionError
        ? showErrorToast(t("cycle.deleteAll.unclear"), { cause: failure.cause })
        : showErrorToast(t("cycle.deleteAll.error"), { cause: failure }),
    onSettled: () => invalidateCycleDataPurge(qc),
  });
}
