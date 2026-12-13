"use client";

/**
 * `<DenseIntradayFoldCard>` — the dense intraday fold as an operator setting
 * (1.51), on Admin › System status.
 *
 * A switch (fold on or off) and a select (how long raw samples stay), in the
 * row anatomy of the second-factor policy rows (`mfa-policy-settings.tsx`):
 * `SwitchRow` plus `SettingRow` with a `RowValueSelect`. The keep row's meta
 * line lists each year with the live dense rows per type and their estimated
 * size, as plain numbers, rather than a row per year. While `DENSE_INTRADAY_RETENTION_ENABLED=false` is set, both
 * controls are locked and the switch row names the variable.
 */
import { Layers } from "lucide-react";
import { toast } from "sonner";

import { SettingsCardHeader } from "@/components/settings/_card-header";
import { SettingsCard } from "@/components/settings/settings-card";
import { QueryErrorCard } from "@/components/ui/query-error-card";
import { RowValueSelect } from "@/components/ui/row-value";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { Skeleton } from "@/components/ui/skeleton";
import { SwitchRow } from "@/components/ui/switch-row";
import { localizedApiError } from "@/lib/api/localized-error";
import { showErrorToast } from "@/lib/errors/error-toast";
import { formatBytes } from "@/lib/format/bytes";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { DENSE_INTRADAY_FOLD_DAY_CHOICES } from "@/lib/measurements/dense-intraday-fold-choices";
import { metricName } from "@/lib/measurements/type-label-keys";
import type { DenseIntradayFoldUpdate } from "@/lib/validations/dense-intraday-fold";

import {
  foldDaysLabel,
  useDenseIntradayFold,
  useUpdateDenseIntradayFold,
} from "@/lib/queries/use-dense-intraday-fold";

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

  // One meta line on the keep row: "2026: Pulse 801, HRV 640, 1.4 MB; 2025: …".
  const yearsMeta = (state.estimate?.years ?? [])
    .map((year) => {
      const counts = Object.entries(year.counts).map(
        ([type, count]) => `${metricName(type, t).short} ${fmt.integer(count)}`,
      );
      if (year.bytes !== null) counts.push(formatBytes(year.bytes, locale));
      return `${year.year}: ${counts.join(", ")}`;
    })
    .join("; ");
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
          // The meta line is figures, not an explanation (text budget).
          data-record-meta=""
          meta={yearsMeta || undefined}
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
      </SettingRows>
    </SettingsCard>
  );
}
