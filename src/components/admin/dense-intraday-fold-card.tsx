"use client";

/**
 * `<DenseIntradayFoldCard>` — the dense intraday fold as an operator setting
 * (1.51), on Admin › System status.
 *
 * A switch (fold on or off) and a select (how long raw samples stay), in the
 * row anatomy of the second-factor policy rows (`mfa-policy-settings.tsx`):
 * `SwitchRow` plus `SettingRow` with a `RowValueSelect`. Below them one row
 * per year with the live dense rows per type and their estimated size, as
 * plain numbers. While `DENSE_INTRADAY_RETENTION_ENABLED=false` is set, both
 * controls are locked and the switch row names the variable.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Layers } from "lucide-react";
import { toast } from "sonner";

import { SettingsCardHeader } from "@/components/settings/_card-header";
import { SettingsCard } from "@/components/settings/settings-card";
import { QueryErrorCard } from "@/components/ui/query-error-card";
import { RowValue, RowValueSelect } from "@/components/ui/row-value";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { Skeleton } from "@/components/ui/skeleton";
import { SwitchRow } from "@/components/ui/switch-row";
import { apiGet, apiPut } from "@/lib/api/api-fetch";
import { localizedApiError } from "@/lib/api/localized-error";
import { showErrorToast } from "@/lib/errors/error-toast";
import { formatBytes } from "@/lib/format/bytes";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { DENSE_INTRADAY_FOLD_DAY_CHOICES } from "@/lib/measurements/dense-intraday-fold-choices";
import { metricName } from "@/lib/measurements/type-label-keys";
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

export function DenseIntradayFoldCard() {
  const { t, locale } = useTranslations();
  const fmt = useFormatters();
  const fold = useDenseIntradayFold();
  const update = useUpdateDenseIntradayFold();
  const save = (change: DenseIntradayFoldUpdate) =>
    update.mutate(change, {
      onSuccess: () => toast.success(t("common.saved")),
      onError: (err) =>
        showErrorToast(localizedApiError(err, t, "admin.settingsSaveError"), {
          cause: err,
        }),
    });

  const header = (
    <SettingsCardHeader icon={Layers} title={t("admin.denseFold.title")} />
  );

  if (fold.isError) {
    return (
      <QueryErrorCard
        error={fold.error}
        title={t("admin.denseFold.loadError")}
        onRetry={() => void fold.refetch()}
      />
    );
  }

  const state = fold.data;
  if (!state) {
    return (
      <SettingsCard data-testid="admin-dense-fold" aria-busy>
        {header}
        <Skeleton className="h-28 w-full rounded-lg" />
      </SettingsCard>
    );
  }

  const locked = state.lockedByEnv;
  const busy = update.isPending;
  return (
    <SettingsCard
      data-testid="admin-dense-fold"
      data-active={state.active ? "true" : "false"}
      data-locked={locked ? "true" : "false"}
    >
      {header}
      <SettingRows>
        <SwitchRow
          label={t("admin.denseFold.enabled")}
          description={
            locked ? (
              <span data-slot="dense-fold-locked">
                {t("admin.denseFold.lockedByEnv")}
              </span>
            ) : undefined
          }
          checked={state.active}
          onCheckedChange={(checked) => save({ enabled: checked })}
          disabled={locked || busy}
        />
        <SettingRow
          label={t("admin.denseFold.keep")}
          labelFor="admin-dense-fold-days"
          trailing={
            <RowValueSelect
              id="admin-dense-fold-days"
              value={String(state.days)}
              onChange={(e) =>
                save({
                  days: Number(
                    e.target.value,
                  ) as DenseIntradayFoldUpdate["days"],
                })
              }
              disabled={locked || busy || !state.enabled}
            >
              {DENSE_INTRADAY_FOLD_DAY_CHOICES.map((days) => (
                <option key={days} value={days}>
                  {foldDaysLabel(days, t)}
                </option>
              ))}
            </RowValueSelect>
          }
        />
        {state.estimate?.years.map((year) => (
          <SettingRow
            key={year.year}
            data-slot="dense-fold-year"
            label={String(year.year)}
            meta={Object.entries(year.counts)
              .map(
                ([type, count]) =>
                  `${metricName(type, t).short} ${fmt.integer(count)}`,
              )
              .join(", ")}
            trailing={
              year.bytes === null ? null : (
                <RowValue>{formatBytes(year.bytes, locale)}</RowValue>
              )
            }
          />
        ))}
      </SettingRows>
    </SettingsCard>
  );
}
