"use client";

import { Suspense, useState } from "react";
import { notFound, useParams, useSearchParams } from "next/navigation";
import { List, Sigma } from "lucide-react";

import { ChartRangeTabs } from "@/components/charts/chart-range-tabs";
import { NutrientDailyBarChartDynamic } from "@/components/charts/nutrient-daily-bar-chart-dynamic";
import { SubPageShell } from "@/components/insights/sub-page-shell";
import { TileHeader } from "@/components/insights/tile-header";
import { NutrientTargetSheet } from "@/components/insights/nutrients/nutrient-target-sheet";
import {
  useNutrientAmount,
  useNutrientDaily,
} from "@/components/insights/nutrients/nutrient-series";
import { rangeFromParam } from "@/components/insights/nutrients/range-param";
import type { NutrientDailySeries } from "@/components/insights/nutrients/types";
import { nutrientUnitLabel } from "@/components/insights/nutrients/unit-label";
import { BackLink } from "@/components/ui/back-link";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ListGroup, ListItem } from "@/components/ui/list-row";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { RowValue } from "@/components/ui/row-value";
import { Skeleton } from "@/components/ui/skeleton";
import { useWeekBucketStart } from "@/hooks/use-week-start";
import type { ChartRangePoints } from "@/lib/dashboard/chart-overlay-prefs";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { NUTRIENT_SOURCE_LABEL_KEYS } from "@/lib/i18n/source-labels";
import { nutrientsHref } from "@/lib/links/hrefs";
import { nutrientChartPoints } from "@/lib/nutrients/chart-points";
import {
  NUTRIENT_CATALOG,
  isNutrientCode,
  type NutrientCode,
} from "@/lib/nutrients/catalog";
import { NUTRIENT_SHARE_MIN_DAYS } from "@/lib/nutrients/period-summary";
import { isNutrientSource } from "@/lib/nutrients/sources";

/**
 * `/insights/nutrients/[code]` — one nutrient over a range, in the score
 * page's mechanics: the chart card with the range in its head, a "Period"
 * card (the mean per logged day with its share, the days logged, the days
 * over a limit), a "Reference" card (the person's own target, which opens
 * the target sheet, the reference and the upper level), and the closing
 * rows "All values" (every logged day with the source that counted) and
 * "Calculation". Every figure is the server's summary.
 */
export default function NutrientPage() {
  return (
    <Suspense fallback={null}>
      <NutrientPageBody />
    </Suspense>
  );
}

function NutrientPageBody() {
  const params = useParams<{ code: string }>();
  if (!isNutrientCode(params.code)) notFound();
  return <NutrientDetail code={params.code} />;
}

function NutrientDetail({ code }: { code: NutrientCode }) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const amount = useNutrientAmount();
  const weekStart = useWeekBucketStart();
  const searchParams = useSearchParams();
  const [range, setRange] = useState<ChartRangePoints>(() =>
    rangeFromParam(searchParams.get("range")),
  );
  const [sheet, setSheet] = useState<"values" | "method" | "target" | null>(
    null,
  );
  const query = useNutrientDaily(code, range);
  const name = t(`nutrients.names.${code}`);
  const unit = nutrientUnitLabel(NUTRIENT_CATALOG[code].unit, t);
  const data = query.data;
  const summary = data?.summary;

  return (
    <SubPageShell
      title={name}
      backLink={
        <BackLink
          href={nutrientsHref(range)}
          label={t("nutrients.page.title")}
          dataSlot="nutrient-page-back"
        />
      }
    >
      <div data-slot="nutrient-page" data-code={code} className="space-y-4">
        <Card data-slot="nutrient-page-head">
          <CardHeader>
            <TileHeader
              title={t("nutrients.detail.chartTitle", { name, unit })}
              right={
                <ChartRangeTabs
                  value={range}
                  onChange={(next) => setRange(next)}
                />
              }
            />
          </CardHeader>
          <CardContent>
            {query.isError && !data ? (
              <QueryErrorRow
                inset
                error={query.error}
                slot="nutrient-page-error"
                message={t("nutrients.page.loadError")}
                onRetry={() => void query.refetch()}
              />
            ) : !data || !summary ? (
              <Skeleton className="h-[240px] w-full" aria-hidden="true" />
            ) : summary.loggedDays === 0 ? (
              <EmptyState
                variant="plain"
                data-slot="nutrient-page-empty"
                title={t("charts.noData")}
              />
            ) : (
              <NutrientDailyBarChartDynamic
                {...nutrientChartPoints(data.days, {
                  range,
                  firstDay: data.firstDay ?? null,
                  weekStart,
                })}
                unit={unit}
                valueLabel={name}
                referenceValue={data.effectiveTarget?.value ?? null}
                dayLinks
              />
            )}
          </CardContent>
        </Card>
        {data && summary ? (
          <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
            <PeriodSection code={code} data={data} />
            <div className="space-y-4">
              <section
                className="space-y-3"
                data-slot="nutrient-page-reference"
                aria-labelledby="nutrient-page-reference-title"
              >
                <GroupTitle id="nutrient-page-reference-title">
                  {t("nutrients.detail.reference")}
                </GroupTitle>
                <ListGroup>
                  <ListItem
                    data-row="personal"
                    title={t("nutrients.detail.personalTarget")}
                    onSelect={() => setSheet("target")}
                    trailing={
                      <RowValue chevron className="tabular-nums">
                        {data.personalTarget
                          ? amount(code, data.personalTarget.value)
                          : t("nutrients.detail.setTarget")}
                      </RowValue>
                    }
                  />
                  {data.reference ? (
                    <ListItem
                      data-row="reference"
                      title={data.reference.authority ?? "EFSA"}
                      trailing={
                        <RowValue className="tabular-nums">
                          {amount(code, data.reference.value)}
                        </RowValue>
                      }
                    />
                  ) : null}
                  {data.upperLimit ? (
                    <ListItem
                      data-row="upper-limit"
                      title={t("nutrients.detail.upperLimit")}
                      trailing={
                        <RowValue className="tabular-nums">
                          {amount(code, data.upperLimit.value)}
                        </RowValue>
                      }
                    />
                  ) : null}
                </ListGroup>
              </section>
              <ListGroup data-slot="nutrient-page-closing">
                <ListItem
                  data-row="all-values"
                  icon={<RowIcon icon={List} />}
                  title={t("insights.scorePage.allValues")}
                  trailing={fmt.integer(summary.loggedDays)}
                  onSelect={() => setSheet("values")}
                />
                <ListItem
                  data-row="method"
                  icon={<RowIcon icon={Sigma} />}
                  title={t("insights.scorePage.calculation")}
                  onSelect={() => setSheet("method")}
                />
              </ListGroup>
            </div>
          </div>
        ) : null}
        {data ? (
          <>
            <ValuesSheet
              open={sheet === "values"}
              onOpenChange={(open) => setSheet(open ? "values" : null)}
              code={code}
              data={data}
            />
            <MethodSheet
              open={sheet === "method"}
              onOpenChange={(open) => setSheet(open ? "method" : null)}
              code={code}
              data={data}
            />
            {sheet === "target" ? (
              <NutrientTargetSheet
                code={code}
                name={name}
                unit={unit}
                current={data.personalTarget ?? null}
                onOpenChange={(open) => setSheet(open ? "target" : null)}
              />
            ) : null}
          </>
        ) : null}
      </div>
    </SubPageShell>
  );
}

/** The glyph tile a closing row leads with, as on the score page. */
function RowIcon({ icon: Icon }: { icon: typeof Sigma }) {
  return (
    <span className="bg-muted text-muted-foreground flex size-8 items-center justify-center rounded-lg">
      <Icon className="size-4" aria-hidden />
    </span>
  );
}

function GroupTitle({
  id,
  children,
}: {
  id: string;
  children: React.ReactNode;
}) {
  return (
    <h2 id={id} className="text-foreground px-1 text-sm font-semibold">
      {children}
    </h2>
  );
}

/**
 * "All values": every finished logged day of the range, newest first, with
 * the source that counted for it (a tracker's day total, a manual entry, a
 * supplement).
 */
function ValuesSheet({
  open,
  onOpenChange,
  code,
  data,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  code: NutrientCode;
  data: NutrientDailySeries;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const amount = useNutrientAmount();
  const days = data.days.filter((d) => d.logged && !d.partial).reverse();
  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("insights.scorePage.allValues")}
    >
      <ListGroup data-slot="nutrient-page-values">
        {days.map((d) => (
          <ListItem
            key={d.day}
            data-day={d.day}
            title={fmt.dateWithWeekdaySmart(`${d.day}T12:00:00Z`)}
            meta={Object.keys(d.bySource ?? {})
              .filter(isNutrientSource)
              .map((source) => t(NUTRIENT_SOURCE_LABEL_KEYS[source]))
              .join(", ")}
            trailing={amount(code, d.amount)}
          />
        ))}
      </ListGroup>
    </ResponsiveSheet>
  );
}

/** "Calculation": the sources of the lines and the rule for the share, as rows. */
function MethodSheet({
  open,
  onOpenChange,
  code,
  data,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  code: NutrientCode;
  data: NutrientDailySeries;
}) {
  const { t } = useTranslations();
  const amount = useNutrientAmount();
  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("insights.scorePage.calculation")}
    >
      <div data-slot="nutrient-method-sheet" className="space-y-4">
        <MethodGroup title={t("insights.scorePage.methodCriteria")}>
          <ListItem
            data-row="mean"
            title={t("nutrients.detail.mean")}
            trailing={t("nutrients.detail.perLoggedDay")}
          />
          <ListItem
            data-row="share-from"
            title={t("nutrients.detail.shareFrom")}
            trailing={t("nutrients.summary.days", {
              count: NUTRIENT_SHARE_MIN_DAYS,
            })}
          />
        </MethodGroup>
        {data.reference || data.upperLimit ? (
          <MethodGroup title={t("insights.scorePage.methodSource")}>
            {data.reference ? (
              <ListItem
                data-row="reference"
                title={data.reference.source}
                trailing={amount(code, data.reference.value)}
              />
            ) : null}
            {data.upperLimit ? (
              <ListItem
                data-row="upper-limit"
                title={data.upperLimit.source}
                trailing={amount(code, data.upperLimit.value)}
              />
            ) : null}
          </MethodGroup>
        ) : null}
      </div>
    </ResponsiveSheet>
  );
}

function MethodGroup({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <h3 className="text-foreground px-1 text-sm font-semibold">{title}</h3>
      <ListGroup>{children}</ListGroup>
    </section>
  );
}

/** "Period": the mean with its share, the days logged, the days over a limit. */
function PeriodSection({
  code,
  data,
}: {
  code: NutrientCode;
  data: NutrientDailySeries;
}) {
  const { t } = useTranslations();
  const amount = useNutrientAmount();
  const summary = data.summary;
  if (!summary || summary.loggedDays === 0 || summary.mean === null) {
    return null;
  }
  const mean = summary.mean;
  return (
    <section
      className="space-y-3"
      data-slot="nutrient-page-period"
      aria-labelledby="nutrient-page-period-title"
    >
      <GroupTitle id="nutrient-page-period-title">
        {t("nutrients.detail.period")}
      </GroupTitle>
      <ListGroup>
        <ListItem
          data-row="mean"
          title={t("nutrients.detail.mean")}
          meta={
            summary.percent === null
              ? undefined
              : t(
                  summary.percentOf === "personal"
                    ? "nutrients.summary.shareTarget"
                    : "nutrients.summary.shareReference",
                  { percent: summary.percent },
                )
          }
          trailing={
            <RowValue className="tabular-nums">{amount(code, mean)}</RowValue>
          }
        />
        <ListItem
          data-row="logged"
          title={t("nutrients.detail.logged")}
          trailing={
            <RowValue className="tabular-nums">
              {t("nutrients.detail.loggedOf", {
                logged: summary.loggedDays,
                count: summary.coverageDays,
              })}
            </RowValue>
          }
        />
        {data.effectiveTarget?.direction === "limit" &&
        summary.daysAboveLimit !== null &&
        summary.daysAboveLimit > 0 ? (
          <ListItem
            data-row="above-limit"
            title={t("nutrients.detail.above", {
              value: amount(code, data.effectiveTarget.value),
            })}
            trailing={
              <RowValue className="tabular-nums">
                {t("nutrients.summary.days", {
                  count: summary.daysAboveLimit,
                })}
              </RowValue>
            }
          />
        ) : null}
        {summary.daysAboveUpperLimit !== null &&
        summary.daysAboveUpperLimit > 0 ? (
          <ListItem
            data-row="above-upper-limit"
            title={t("nutrients.detail.aboveUpperLimit")}
            trailing={
              <RowValue className="tabular-nums">
                {t("nutrients.summary.days", {
                  count: summary.daysAboveUpperLimit,
                })}
              </RowValue>
            }
          />
        ) : null}
      </ListGroup>
    </section>
  );
}
