"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { LucideIcon } from "lucide-react";

import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { InlineAction } from "@/components/ui/inline-action";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { Skeleton } from "@/components/ui/skeleton";
import { TileHeader } from "@/components/insights/tile-header";
import { NutrientDailyBarChartDynamic } from "@/components/charts/nutrient-daily-bar-chart-dynamic";
import { rangeWindowDays } from "@/components/charts/chart-range-tabs";
import { useWeekBucketStart } from "@/hooks/use-week-start";
import { apiGet } from "@/lib/api/api-fetch";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { useTargetAdjust } from "@/lib/insights/target-adjust-context";
import { nutrientHref } from "@/lib/links/hrefs";
import { NUTRIENT_SHARE_MIN_DAYS } from "@/lib/nutrients/period-summary";
import { nutrientChartPoints } from "@/lib/nutrients/chart-points";
import { formatNutrientAmount } from "@/lib/nutrients/format-amount";
import { NUTRIENT_CATALOG, type NutrientCode } from "@/lib/nutrients/catalog";
import { queryKeys } from "@/lib/query-keys";

import { NutrientTargetSheet } from "./nutrient-target-sheet";
import type {
  EffectiveNutrientTargetDto,
  NutrientDailySeries,
  NutrientPeriodSummaryDto,
} from "./types";
import { nutrientUnitLabel } from "./unit-label";

/** An amount of a code with its unit, the way every nutrient surface prints it. */
export function useNutrientAmount(): (
  code: NutrientCode,
  value: number,
) => string {
  const { t } = useTranslations();
  const fmt = useFormatters();
  return (code, value) => {
    const unit = NUTRIENT_CATALOG[code].unit;
    return `${formatNutrientAmount(fmt, value, unit)} ${nutrientUnitLabel(unit, t)}`;
  };
}

/**
 * The one short label under a nutrient's mean: the share of the target, or
 * for a limit the days above it, or for alcohol the days with any; under
 * seven logged days, only the days logged. Every number is the server's.
 */
export function useNutrientSummaryLabel(): (
  code: NutrientCode,
  summary: NutrientPeriodSummaryDto,
  target: EffectiveNutrientTargetDto | null,
) => string {
  const { t } = useTranslations();
  const amount = useNutrientAmount();
  return (code, summary, target) => {
    if (code === "alcohol") {
      return t("nutrients.summary.onDays", { count: summary.daysWithIntake });
    }
    if (
      target?.direction === "limit" &&
      summary.daysAboveLimit !== null &&
      summary.loggedDays >= NUTRIENT_SHARE_MIN_DAYS
    ) {
      return t("nutrients.summary.aboveLimit", {
        value: amount(code, target.value),
        count: summary.daysAboveLimit,
      });
    }
    if (summary.percent !== null) {
      return t(
        summary.percentOf === "personal"
          ? "nutrients.summary.shareTarget"
          : "nutrients.summary.shareReference",
        { percent: summary.percent },
      );
    }
    return t("nutrients.summary.onDays", { count: summary.loggedDays });
  };
}

/** One code's series over a range: the read every nutrient chart shares. */
export function useNutrientDaily(
  code: NutrientCode,
  range: number,
  enabled = true,
) {
  const days = rangeWindowDays(range);
  return useQuery({
    queryKey: queryKeys.nutrientDaily(code, days),
    queryFn: () =>
      apiGet<NutrientDailySeries>(
        `/api/nutrients/daily?nutrient=${code}&days=${days}`,
      ),
    staleTime: 60_000,
    enabled,
  });
}

/**
 * A nutrient's card on the overview: title, the range's mean with its one
 * label, and the bars. "Details" leads to the code's own page, where every
 * day, its source and the person's own target sit. Drawn only when the range
 * holds a logged day, so the page carries no empty frames.
 */
export function NutrientSeriesCard({
  code,
  icon,
  title,
  range,
  picker,
  editableTarget = false,
}: {
  code: NutrientCode;
  icon: LucideIcon;
  title: string;
  range: number;
  picker?: ReactNode;
  /** The page header's gear edits this code's target (energy and macros). */
  editableTarget?: boolean;
}) {
  const { t } = useTranslations();
  const amount = useNutrientAmount();
  const labelOf = useNutrientSummaryLabel();
  const weekStart = useWeekBucketStart();
  const query = useNutrientDaily(code, range);
  const name = t(`nutrients.names.${code}`);
  const details = t("medications.detail.overview.details");
  const unit = nutrientUnitLabel(NUTRIENT_CATALOG[code].unit, t);
  const slot = `nutrients-${code}-card`;

  const [editing, setEditing] = useState(false);
  const register = useTargetAdjust()?.register;
  const loaded = query.data !== undefined;
  const gearLabel = t("nutrients.macros.gearLabel", { name });
  useEffect(() => {
    if (!editableTarget || !register || !loaded) return;
    return register({
      type: "NUTRIENT_TARGET",
      openEditor: () => setEditing(true),
      label: gearLabel,
    });
  }, [editableTarget, register, loaded, gearLabel]);

  const head = (
    <CardHeader>
      <TileHeader
        icon={icon}
        title={title}
        right={
          <InlineAction asChild size="sm">
            <Link
              href={nutrientHref(code, range)}
              aria-label={`${name}: ${details}`}
              data-slot="nutrients-card-link"
            >
              {details}
            </Link>
          </InlineAction>
        }
      />
    </CardHeader>
  );

  if (query.isError && !query.data) {
    return (
      <Card data-slot={slot}>
        {head}
        <CardContent className="space-y-4">
          {picker}
          <QueryErrorRow
            inset
            error={query.error}
            slot={`nutrients-${code}-error`}
            message={t("nutrients.page.loadError")}
            onRetry={() => void query.refetch()}
          />
        </CardContent>
      </Card>
    );
  }
  if (!query.data) {
    return (
      <Card data-slot={slot}>
        {head}
        <CardContent className="space-y-3" aria-hidden="true">
          {picker}
          <Skeleton className="h-8 w-32" />
          <Skeleton className="h-[240px] w-full" />
        </CardContent>
      </Card>
    );
  }

  const data = query.data;
  const summary = data.summary;
  if (!summary || summary.loggedDays === 0 || summary.mean === null) {
    return null;
  }
  const target = data.effectiveTarget ?? null;
  const { bucket, points } = nutrientChartPoints(data.days, {
    range,
    firstDay: data.firstDay ?? null,
    weekStart,
  });

  return (
    <Card data-slot={slot} data-code={code}>
      {head}
      <CardContent className="space-y-4">
        {picker}
        <div className="space-y-1">
          <p
            className="text-2xl font-bold tabular-nums"
            data-slot="nutrients-mean"
          >
            {t("nutrients.summary.mean", { value: amount(code, summary.mean) })}
          </p>
          <p
            className="text-muted-foreground text-xs tabular-nums"
            data-slot="nutrients-summary-label"
          >
            {labelOf(code, summary, target)}
          </p>
        </div>
        <NutrientDailyBarChartDynamic
          points={points}
          bucket={bucket}
          unit={unit}
          valueLabel={name}
          referenceValue={target?.value ?? null}
          dayLinks
        />
        {editing ? (
          <NutrientTargetSheet
            code={code}
            name={name}
            unit={unit}
            current={data.personalTarget ?? null}
            onOpenChange={(open) => {
              if (!open) setEditing(false);
            }}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}
