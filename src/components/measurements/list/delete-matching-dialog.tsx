"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, apiPost } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import {
  invalidateKeys,
  measurementDependentKeys,
  queryKeys,
  refetchInactiveDailyReads,
} from "@/lib/query-keys";

import type { MeasurementListFilters } from "./use-measurement-list-filters";

/** The list's filters as "Delete all matching" sends them. */
export interface DeleteMatchingFilter {
  type: string | undefined;
  sourceEq: string | undefined;
  from: string | undefined;
  to: string | undefined;
  valueMin: number | undefined;
  valueMax: number | undefined;
}

interface Preview {
  count: number;
  earliest: string | null;
  latest: string | null;
  types: string[];
  sources: string[];
}

/**
 * The list's own filters, as "Delete all matching" sends them. The value
 * range filters single readings only, as the read does.
 */
export function deleteMatchingFilterOf(
  filters: MeasurementListFilters,
): DeleteMatchingFilter {
  return {
    type: filters.typeFilter === "ALL" ? undefined : filters.typeFilter,
    sourceEq: filters.sourceEq,
    from: filters.fromIso,
    to: filters.toIso,
    valueMin: filters.isDayGroupedFilter ? undefined : filters.valueMin,
    valueMax: filters.isDayGroupedFilter ? undefined : filters.valueMax,
  };
}

/** Whether the filters narrow the list enough to offer the action. */
export function canDeleteMatching(filter: DeleteMatchingFilter): boolean {
  return (
    filter.type !== undefined ||
    filter.sourceEq !== undefined ||
    filter.from !== undefined ||
    filter.to !== undefined
  );
}

/** The request body: only the filters that are set. */
export function deleteMatchingBody(filter: DeleteMatchingFilter) {
  return {
    ...(filter.type !== undefined && { type: filter.type }),
    ...(filter.sourceEq !== undefined && { sourceEq: filter.sourceEq }),
    ...(filter.from !== undefined && { from: filter.from }),
    ...(filter.to !== undefined && { to: filter.to }),
    ...(filter.valueMin !== undefined && { valueMin: filter.valueMin }),
    ...(filter.valueMax !== undefined && { valueMax: filter.valueMax }),
  };
}

/**
 * "Delete all matching" (#1815): asks the server what the list's filters
 * match and names the count in the title, like the selection's delete
 * dialog; the filters themselves stay visible behind it. It deletes them on the server by the filter. The delete carries the count
 * shown; when a sync changed the match in between, the server refuses and the
 * dialog shows the new count instead.
 */
export function DeleteMatchingDialog({
  open,
  onOpenChange,
  filter,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filter: DeleteMatchingFilter;
}) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const previewKey = queryKeys.measurementsDeleteMatchingPreview(filter);

  const preview = useQuery({
    queryKey: previewKey,
    queryFn: () =>
      apiPost<Preview>("/api/measurements/delete-matching", {
        ...deleteMatchingBody(filter),
        preview: true,
      }),
    enabled: open,
    staleTime: 0,
  });

  const remove = useMutation({
    mutationFn: (expectedCount: number) =>
      apiPost<{ deleted: number }>("/api/measurements/delete-matching", {
        ...deleteMatchingBody(filter),
        expectedCount,
      }),
    onSuccess: ({ deleted }) => {
      void invalidateKeys(queryClient, measurementDependentKeys);
      void refetchInactiveDailyReads(queryClient);
      onOpenChange(false);
      toastWrittenOutcome(
        "success",
        t("measurements.bulkDeleteSuccess", { count: String(deleted) }),
      );
    },
    onError: (failure) => {
      if (
        failure instanceof ApiError &&
        failure.meta?.errorCode === "measurement.delete-matching.count_changed"
      ) {
        toast(t("measurements.deleteMatchingChanged"));
        void preview.refetch();
        return;
      }
      showErrorToast(t("measurements.deleteMatchingError"), {
        cause: failure,
      });
    },
  });

  const data = preview.data;
  const count = data?.count ?? 0;

  function confirm(e: React.MouseEvent) {
    // The dialog stays open while the request runs; it closes on success.
    e.preventDefault();
    if (!data || data.count === 0 || remove.isPending) return;
    remove.mutate(data.count);
  }

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-slot="delete-matching-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {data
              ? t("measurements.bulkDeleteConfirmTitle", {
                  count: String(count),
                })
              : t("measurements.deleteMatchingAction")}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("measurements.deleteMatchingConsequence")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {preview.isLoading ? (
          <Skeleton
            className="h-5 w-full"
            data-slot="delete-matching-loading"
          />
        ) : data && data.count === 0 ? (
          <p className="text-sm">{t("measurements.deleteMatchingNone")}</p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>
            {t("common.cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={confirm}
            disabled={!data || data.count === 0 || remove.isPending}
            data-testid="delete-matching-confirm"
          >
            {remove.isPending ? (
              <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
            ) : null}
            {t("common.delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
