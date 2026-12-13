"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Scale } from "lucide-react";

import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { TileHeader } from "@/components/insights/tile-header";
import { NutrientDailyBarChartDynamic } from "@/components/charts/nutrient-daily-bar-chart-dynamic";
import { apiGet } from "@/lib/api/api-fetch";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { formatNutrientAmount } from "@/lib/nutrients/format-amount";
import type { EnergyBalance } from "@/lib/nutrients/energy-balance";
import { energyBalanceGap } from "@/lib/nutrients/energy-balance-gap";
import type { NutrientChartPoint } from "@/lib/nutrients/chart-points";
import { queryKeys } from "@/lib/query-keys";

/** The line for a window with intake but no balance, by what is missing. */
const GAP_MESSAGE = {
  today: "nutrients.energyBalance.needsFinishedDay",
  profile: "nutrients.energyBalance.needsProfile",
  active: "nutrients.energyBalance.needsExpenditure",
} as const;

/** The card's own choice on "All": a daily balance over years says nothing. */
const OWN_RANGES = ["7", "30", "90"] as const;
type OwnRange = (typeof OWN_RANGES)[number];

/**
 * The daily energy balance on `/insights/nutrients`: what was eaten against
 * resting plus active energy, as a chart card like its neighbours. The mean
 * balance per day with a balance is the headline, the days with one its
 * label, the signed daily balance the bars; intake and use sit in the
 * tooltip. It follows the page's range; on "All" it carries its own
 * 7 / 30 / 90. Every number is the server's (`GET /api/nutrients/energy-
 * balance`); a balance is never coloured as good or bad.
 */
export function EnergyBalanceCard({ range }: { range: number }) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const [own, setOwn] = useState<OwnRange>("90");
  const days = range > 0 ? range : Number(own);
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: queryKeys.energyBalance(days),
    queryFn: () =>
      apiGet<EnergyBalance>(`/api/nutrients/energy-balance?days=${days}`),
    staleTime: 60_000,
  });

  const head = (
    <CardHeader>
      <TileHeader
        icon={Scale}
        title={t("nutrients.energyBalance.title")}
        right={
          range === 0 ? (
            <Segmented
              size="sm"
              mode="toggle"
              label={t("charts.rangeLabel")}
              optionSlot={() => "chart-range-tab"}
              value={own}
              onChange={(next) => setOwn(next as OwnRange)}
              options={OWN_RANGES.map((value) => ({
                value,
                label: t(`charts.days${value}Label`),
              }))}
            />
          ) : undefined
        }
      />
    </CardHeader>
  );

  if (isError && !data) {
    return (
      <Card data-slot="nutrients-energy-balance-card">
        {head}
        <CardContent>
          <QueryErrorRow
            inset
            error={error}
            slot="nutrients-energy-balance-error"
            message={t("nutrients.energyBalance.loadError")}
            onRetry={() => void refetch()}
          />
        </CardContent>
      </Card>
    );
  }
  if (isLoading || !data) {
    return <Skeleton className="h-40 w-full" aria-hidden="true" />;
  }
  if (!data.days.some((d) => d.intakeKcal !== null)) return null;

  const kcal = (value: number) =>
    `${value > 0 ? "+" : ""}${formatNutrientAmount(fmt, value)} kcal`;
  const complete = data.days.filter((d) => !d.partial);
  // The chart starts at the first day anything was eaten.
  const first = complete.findIndex((d) => d.intakeKcal !== null);
  const shown = first < 0 ? [] : complete.slice(first);
  const byDay = new Map(shown.map((d) => [d.day, d]));
  const points: NutrientChartPoint[] = shown.map((d) => ({
    key: d.day,
    amount: d.balanceKcal,
    count: d.balanceKcal === null ? 0 : 1,
  }));
  const mean = data.summary.meanBalanceKcal;

  return (
    <Card data-slot="nutrients-energy-balance-card">
      {head}
      <CardContent className="space-y-4">
        {mean === null ? (
          <p className="text-sm" data-slot="nutrients-energy-balance-missing">
            {t(GAP_MESSAGE[energyBalanceGap(data)])}
          </p>
        ) : (
          <>
            <div className="space-y-1">
              <p
                className="text-2xl font-bold tabular-nums"
                data-slot="nutrients-energy-balance-headline"
              >
                {t("nutrients.summary.mean", { value: kcal(mean) })}
              </p>
              <p className="text-muted-foreground text-xs tabular-nums">
                {t("nutrients.summary.onDays", {
                  count: data.summary.daysWithBalance,
                })}
              </p>
            </div>
            <NutrientDailyBarChartDynamic
              points={points}
              bucket="day"
              unit="kcal"
              valueLabel={t("nutrients.energyBalance.title")}
              signed
              dayLinks
              extraRows={(key) => {
                const day = byDay.get(key);
                if (!day || day.balanceKcal === null) return [];
                return [
                  {
                    name: t("nutrients.energyBalance.eaten"),
                    value: `${formatNutrientAmount(fmt, day.intakeKcal as number)} kcal`,
                    color: "var(--muted-foreground)",
                  },
                  {
                    name: t("nutrients.energyBalance.used"),
                    value: `${formatNutrientAmount(fmt, day.expenditureKcal as number)} kcal`,
                    color: "var(--muted-foreground)",
                  },
                ];
              }}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}
