"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Gauge, ListOrdered, Pencil } from "lucide-react";
import { toast } from "sonner";
import { showErrorToast } from "@/lib/errors/error-toast";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { RowMenu } from "@/components/ui/row-menu";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { QueryErrorCard } from "@/components/ui/query-error-card";
import { EmptyState } from "@/components/ui/empty-state";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { PageAddButton } from "@/components/ui/page-customize";
import { MetricStatStrip } from "@/components/insights/metric-stat-strip";
import { apiDelete, apiGet } from "@/lib/api/api-fetch";
import { summarize, type DataSummary } from "@/lib/analytics/trends";
import { useTranslations } from "@/lib/i18n/context";
import { MetricRelationsCard } from "@/components/insights/metric-relations-card";
import { CUSTOM_METRIC_CHANNEL_PREFIX } from "@/lib/insights/correlation-channels";
import { queryKeys } from "@/lib/query-keys";

import dynamic from "next/dynamic";
import type { ComponentProps } from "react";
import { ChartErrorBoundary } from "@/components/charts/chart-error-state";
import { ChartSkeleton } from "@/components/charts/chart-skeleton";
import { importWithRetry } from "@/lib/retry-import";

import { CustomMetricEntryForm } from "./custom-metric-entry-form";
import { CustomMetricForm } from "@/components/dashboard/quick-entry-forms.lazy";
import type {
  CustomMetricDto,
  CustomMetricEntryDto,
  CustomMetricEntryListResponse,
} from "./types";

// Defer the recharts chart through `next/dynamic` (ssr:false) so recharts is
// off the detail page's first-load JS; the skeleton shell holds the layout.
const CustomMetricChartLazy = dynamic(
  () =>
    importWithRetry(() => import("@/components/charts/chart-runtime")).then(
      (mod) => ({
        default: mod.CustomMetricChart,
      }),
    ),
  { ssr: false, loading: () => <ChartSkeleton /> },
);
function CustomMetricChart(
  props: ComponentProps<typeof CustomMetricChartLazy>,
) {
  return (
    <ChartErrorBoundary>
      <CustomMetricChartLazy {...props} />
    </ChartErrorBoundary>
  );
}

const ENTRIES_PAGE_SIZE = 200;

/** The chart, and what the metric was found to go with, once opted in. */
function MetricTrend({
  metric,
  entries,
}: {
  metric: CustomMetricDto;
  entries: CustomMetricEntryDto[];
}) {
  return (
    <>
      <Card>
        <CardContent>
          <CustomMetricChart
            entries={entries}
            name={metric.name}
            unit={metric.unit}
            targetLow={metric.targetLow}
            targetHigh={metric.targetHigh}
            decimals={metric.decimals}
          />
        </CardContent>
      </Card>
      {metric.correlationEnabled ? (
        <MetricRelationsCard
          channels={[`${CUSTOM_METRIC_CHANNEL_PREFIX}${metric.id}`]}
        />
      ) : null}
    </>
  );
}

/**
 * v1.25.5 — per-custom-metric detail: heading + unit + static description,
 * numbers-first stat strip, the LIVE trend chart with the target band, and the
 * "show all values" sub-page link. Controls, left → right: Delete · Edit · Show
 * all values · Add value. Numeric-only. Mirrors the labs biomarker detail.
 */
export function CustomMetricDetail({
  customMetricId,
}: {
  customMetricId: string;
}) {
  const { t } = useTranslations();
  const router = useRouter();
  const queryClient = useQueryClient();

  const [addOpen, setAddOpen] = useState(false);
  const [addFooterEl, setAddFooterEl] = useState<HTMLDivElement | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [editFooterEl, setEditFooterEl] = useState<HTMLDivElement | null>(null);
  const [editDirty, setEditDirty] = useState(false);

  const {
    data: metric,
    isError: metricError,
    error: metricFailure,
    refetch: refetchMetric,
  } = useQuery({
    queryKey: queryKeys.customMetricDetail(customMetricId),
    queryFn: () =>
      apiGet<CustomMetricDto>(`/api/custom-metrics/${customMetricId}`),
  });

  const {
    data: list,
    isLoading,
    isError: listError,
    error: listFailure,
    refetch: refetchList,
  } = useInfiniteQuery({
    queryKey: queryKeys.customMetricEntries({
      customMetricId,
      sortDir: "desc",
    }),
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      apiGet<CustomMetricEntryListResponse>(
        `/api/custom-metrics/${encodeURIComponent(
          customMetricId,
        )}/entries?limit=${ENTRIES_PAGE_SIZE}&offset=${pageParam}&sortDir=desc`,
      ),
    getNextPageParam: (lastPage) => {
      const next = lastPage.meta.offset + lastPage.meta.limit;
      return next < lastPage.meta.total ? next : undefined;
    },
  });

  const entries: CustomMetricEntryDto[] = useMemo(
    () => list?.pages.flatMap((p) => p.entries) ?? [],
    [list],
  );

  const summary = useMemo<DataSummary | null>(
    () =>
      entries.length > 0
        ? summarize(
            entries.map((r) => ({
              date: new Date(r.measuredAt),
              value: r.value,
            })),
          )
        : null,
    [entries],
  );

  function afterAdd() {
    setAddOpen(false);
    queryClient.invalidateQueries({
      queryKey: queryKeys.customMetricEntries({
        customMetricId,
        sortDir: "desc",
      }),
    });
    queryClient.invalidateQueries({
      queryKey: queryKeys.customMetricDetail(customMetricId),
    });
  }

  function afterEditMetric() {
    setEditOpen(false);
    queryClient.invalidateQueries({
      queryKey: queryKeys.customMetricDetail(customMetricId),
    });
    queryClient.invalidateQueries({ queryKey: queryKeys.customMetrics() });
  }

  const deleteMetric = useMutation({
    mutationFn: () => apiDelete(`/api/custom-metrics/${customMetricId}`),
    onSuccess: () => {
      toast.success(t("customMetrics.deletedToast"));
      queryClient.invalidateQueries({ queryKey: queryKeys.customMetrics() });
      router.push("/measurements");
    },
    onError: (failure) =>
      showErrorToast(t("common.deleteFailed"), { cause: failure }),
  });

  // The unit and the person's own description are record data, so they are
  // the header's meta line; there is no generic sentence in their place.
  const meta =
    [metric?.unit, metric?.description?.trim()].filter(Boolean).join(", ") ||
    undefined;

  if (metricError || listError) {
    return (
      <div className="space-y-6">
        <PageHeader
          title={metric?.name ?? t("customMetrics.detail.title")}
          meta={meta}
        />
        <QueryErrorCard
          error={metricError ? metricFailure : listFailure}
          onRetry={() => {
            if (metricError) void refetchMetric();
            if (listError) void refetchList();
          }}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={metric?.name ?? <Skeleton className="h-7 w-32" />}
        meta={meta}
        actions={
          <>
            <CustomMetricMenu
              customMetricId={customMetricId}
              hasValues={entries.length > 0}
              canEdit={!!metric}
              deleting={deleteMetric.isPending}
              onEdit={() => setEditOpen(true)}
              onDelete={() => deleteMetric.mutate()}
            />
            <PageAddButton onPhone="icon" onClick={() => setAddOpen(true)}>
              {t("customMetrics.addValue")}
            </PageAddButton>
          </>
        }
      />

      {isLoading ? (
        <Card>
          <CardContent>
            <Skeleton className="h-60 w-full" />
          </CardContent>
        </Card>
      ) : entries.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              variant="plain"
              title={t("customMetrics.detail.emptyTitle")}
              action={
                <Button onClick={() => setAddOpen(true)}>
                  {t("customMetrics.addValue")}
                </Button>
              }
            />
          </CardContent>
        </Card>
      ) : (
        <>
          <MetricStatStrip
            summary={summary}
            unit={metric?.unit ?? ""}
            seriesLabel={metric?.name}
            icon={Gauge}
          />
          {metric ? <MetricTrend metric={metric} entries={entries} /> : null}
        </>
      )}

      <ResponsiveSheet
        open={addOpen}
        onOpenChange={setAddOpen}
        title={t("customMetrics.addValue")}
        description={t("customMetrics.entry.addDescription")}
        footer={
          <div ref={setAddFooterEl} className="flex w-full justify-end gap-2" />
        }
      >
        {metric ? (
          <CustomMetricEntryForm
            customMetricId={customMetricId}
            metric={metric}
            footerSlot={addFooterEl}
            onSuccess={afterAdd}
            onCancel={() => setAddOpen(false)}
          />
        ) : null}
      </ResponsiveSheet>

      <ResponsiveSheet
        open={editOpen}
        onOpenChange={setEditOpen}
        dirty={editDirty}
        title={t("customMetrics.editTitle")}
        description={t("customMetrics.defineDescription")}
        footer={
          <div
            ref={setEditFooterEl}
            className="flex w-full justify-end gap-2"
          />
        }
      >
        {metric ? (
          <CustomMetricForm
            existing={metric}
            footerSlot={editFooterEl}
            onSuccess={afterEditMetric}
            onCancel={() => setEditOpen(false)}
            onDirtyChange={setEditDirty}
          />
        ) : null}
      </ResponsiveSheet>
    </div>
  );
}

/** Edit, all values, and delete, as in the lab marker's head. */
function CustomMetricMenu({
  customMetricId,
  hasValues,
  canEdit,
  deleting,
  onEdit,
  onDelete,
}: {
  customMetricId: string;
  hasValues: boolean;
  /** False until the metric has loaded. */
  canEdit: boolean;
  deleting: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslations();
  return (
    <RowMenu
      label={t("common.moreOptions")}
      slot="custom-metric-more-actions"
      remove={{
        label: t("customMetrics.delete"),
        title: t("customMetrics.deleteConfirmTitle"),
        body: t("customMetrics.deleteConfirmDescription"),
        pending: deleting,
        onConfirm: onDelete,
      }}
    >
      <DropdownMenuItem onSelect={onEdit} disabled={!canEdit}>
        <Pencil aria-hidden="true" />
        {t("customMetrics.edit")}
      </DropdownMenuItem>
      {hasValues ? (
        <DropdownMenuItem asChild>
          <Link
            href={`/custom-metrics/${customMetricId}/values`}
            data-slot="custom-metric-show-all-values"
          >
            <ListOrdered aria-hidden="true" />
            {t("customMetrics.showAllValues")}
          </Link>
        </DropdownMenuItem>
      ) : null}
    </RowMenu>
  );
}
