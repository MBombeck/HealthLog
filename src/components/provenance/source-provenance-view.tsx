"use client";

import { useState } from "react";
import Link from "next/link";
import { GitCompareArrows, Layers, Plug } from "lucide-react";

import { TileHeader } from "@/components/insights/tile-header";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { EmptyState } from "@/components/ui/empty-state";
import { InlineAction } from "@/components/ui/inline-action";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { TagChip } from "@/components/ui/tag-chip";
import {
  useDayProvenance,
  useSourceComparison,
} from "@/hooks/use-source-provenance";
import { useAuth } from "@/hooks/use-auth";
import { hasCount } from "@/lib/data/shown";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { useInsightsPresence } from "@/lib/queries/use-insights-presence";
import { MEASUREMENT_SOURCE_SETTINGS_LABEL_KEYS } from "@/lib/i18n/source-labels";
import { CUMULATIVE_HK_TYPES } from "@/lib/measurements/apple-health-mapping";
import { MEASUREMENT_TYPE_LABEL_KEYS } from "@/lib/measurements/type-label-keys";
import {
  PROVENANCE_TYPES,
  type ProvenanceType,
} from "@/lib/provenance/ranked-types";
import { DEFAULT_TIMEZONE, shiftDateKey, userDayKey } from "@/lib/tz/format";
import type { DayProvenanceResponse } from "@/lib/validations/source-provenance";

type RangeDays = "30" | "90" | "365";

/** The next range to try when one holds fewer than two sources. */
const WIDER: Record<RangeDays, RangeDays | null> = {
  "30": "90",
  "90": "365",
  "365": null,
};

/**
 * Today as `type`'s days are cut: a summed metric (steps, energy, distance)
 * by the person's own day, every other one by the UTC day the pick is made for.
 */
function todayOf(type: ProvenanceType, timeZone: string): string {
  if (CUMULATIVE_HK_TYPES.has(type)) return userDayKey(new Date(), timeZone);
  // eslint-disable-next-line healthlog/no-utc-day-key -- UTC by design: the ladder pick of a type measured in readings is per UTC day, and this page explains that pick
  return new Date().toISOString().slice(0, 10);
}

/**
 * Why a source was not the day's one. Without a ladder reason of its own a
 * source of a day with a pick is one whose summed day is 0 (`explainPick`).
 */
function PassReasonLine({
  day,
  row,
}: {
  day: DayProvenanceResponse;
  row: DayProvenanceResponse["sources"][number];
}) {
  const { t } = useTranslations();
  if (day.picked === null || row.source === day.picked) return null;
  return (
    <p className="text-muted-foreground text-xs" data-slot="provenance-pass">
      {row.pass
        ? t(`sourceProvenance.pass.${row.pass}`)
        : t("sourceProvenance.pass.counted_nothing")}
    </p>
  );
}

/**
 * The provenance view (#1204, #1108, #576): for one metric, which sources
 * delivered values on a day, which one the source priority picked and why,
 * and two sources side by side over a range. Read-only; the settings that
 * decide the pick stay in Settings > Source priority.
 *
 * Only metrics with values are offered (`src/lib/data/shown.ts`); without
 * any the page is one empty state. The comparison appears once a range holds
 * two sources: a range with fewer widens to the next one.
 */
export function SourceProvenanceView({
  initialType,
  initialDate,
}: {
  /** The metric a link asked for (`?type=`); null opens on the first with values. */
  initialType: ProvenanceType | null;
  initialDate: string | null;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const [type, setType] = useState<ProvenanceType | null>(initialType);
  const [pickedDate, setDate] = useState<string | null>(initialDate);

  const { isAuthenticated, user } = useAuth();
  const presence = useInsightsPresence(isAuthenticated);
  // A failed presence answer hides nothing.
  const withValues = presence.isError
    ? [...PROVENANCE_TYPES]
    : PROVENANCE_TYPES.filter((value) =>
        hasCount(presence.data?.metrics[value]),
      );
  // A metric a link asked for stays offered and shown even without values,
  // so the page never swaps it for another one unannounced.
  const available =
    initialType && !withValues.includes(initialType)
      ? [initialType, ...withValues]
      : withValues;
  const shownType: ProvenanceType = type ?? available[0] ?? "ACTIVITY_STEPS";
  const today = todayOf(shownType, user?.timezone || DEFAULT_TIMEZONE);
  const date = pickedDate ?? today;

  const day = useDayProvenance(shownType, date);
  const sourceLabel = useSourceLabel();
  const typeLabel = (value: ProvenanceType) =>
    t(MEASUREMENT_TYPE_LABEL_KEYS[value]);
  const sortedTypes = [...available].sort((x, y) =>
    typeLabel(x).localeCompare(typeLabel(y)),
  );

  const formatValue = useFormatValue();

  if (presence.isPending) {
    return <Skeleton className="h-24 w-full rounded-lg" />;
  }
  if (withValues.length === 0) {
    return (
      <EmptyState
        data-slot="provenance-empty"
        icon={<Layers className="size-6" />}
        title={t("timeline.noDataYet")}
        action={
          <Button size="sm" asChild>
            <Link href="/settings/integrations">
              <Plug className="size-4" />
              {t("metricCatalog.connectCta")}
            </Link>
          </Button>
        }
      />
    );
  }

  return (
    <div className="space-y-6" data-slot="source-provenance">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="provenance-type">
            {t("sourceProvenance.metric")}
          </Label>
          <NativeSelect
            id="provenance-type"
            data-slot="provenance-type"
            value={shownType}
            onChange={(e) => setType(e.target.value as ProvenanceType)}
          >
            {sortedTypes.map((value) => (
              <option key={value} value={value}>
                {typeLabel(value)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="provenance-date">{t("sourceProvenance.day")}</Label>
          <DateField
            id="provenance-date"
            value={date}
            max={today}
            onChange={(value) => value && setDate(value)}
          />
        </div>
      </div>

      <Card data-slot="provenance-day">
        <CardHeader>
          <TileHeader icon={Layers} title={t("sourceProvenance.dayTitle")} />
        </CardHeader>
        <CardContent className="space-y-3">
          {day.isError ? (
            <QueryErrorRow
              inset
              error={day.error}
              message={t("sourceProvenance.loadError")}
              onRetry={() => day.refetch()}
            />
          ) : !day.data ? (
            <Skeleton className="h-24 w-full rounded-lg" />
          ) : day.data.sources.length === 0 ? (
            <EmptyState
              variant="plain"
              title={t("sourceProvenance.dayEmpty")}
              data-slot="provenance-day-empty"
            />
          ) : (
            <>
              {/* A lone source needs no verdict: its row says "Used". */}
              {day.data.pickReason && day.data.pickReason !== "only_source" ? (
                <p className="text-sm" data-slot="provenance-verdict">
                  {day.data.pickReason === "not_ranked"
                    ? t("sourceProvenance.reason.not_ranked")
                    : t(`sourceProvenance.reason.${day.data.pickReason}`, {
                        source: sourceLabel(day.data.picked ?? ""),
                      })}
                </p>
              ) : null}
              <ul className="divide-border divide-y rounded-lg border">
                {day.data.sources.map((row) => (
                  <li
                    key={row.source}
                    data-slot="provenance-source-row"
                    data-source={row.source}
                    data-picked={
                      row.source === day.data?.picked ? "true" : "false"
                    }
                    className="flex items-start justify-between gap-3 p-3"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                        {sourceLabel(row.source)}
                        {row.source === day.data?.picked ? (
                          <TagChip>{t("sourceProvenance.used")}</TagChip>
                        ) : null}
                      </p>
                      <p className="text-muted-foreground text-xs">
                        {t("sourceProvenance.readings", {
                          count: fmt.integer(row.readings),
                          devices: row.devices.join(", "),
                        })}
                      </p>
                      <PassReasonLine day={day.data} row={row} />
                    </div>
                    <p className="shrink-0 text-sm tabular-nums">
                      {formatValue(row.value, day.data?.aggregation ?? "mean")}{" "}
                      <span className="text-muted-foreground text-xs">
                        {row.unit}
                      </span>
                    </p>
                  </li>
                ))}
              </ul>
            </>
          )}
          <InlineAction asChild tone="primary" size="xs">
            <Link href="/settings/sources" data-slot="provenance-settings-link">
              {t("sourceProvenance.openSettings")}
            </Link>
          </InlineAction>
        </CardContent>
      </Card>

      <ProvenanceCompareCard
        key={shownType}
        type={shownType}
        today={today}
        onPickDay={setDate}
      />
    </div>
  );
}

/** The day's sources as the settings name them. */
function useSourceLabel() {
  const { t } = useTranslations();
  return (source: string) => {
    const key =
      MEASUREMENT_SOURCE_SETTINGS_LABEL_KEYS[
        source as keyof typeof MEASUREMENT_SOURCE_SETTINGS_LABEL_KEYS
      ];
    return key ? t(key) : source;
  };
}

/** A value in the metric's own aggregation; a day a source missed is "–". */
function useFormatValue() {
  const fmt = useFormatters();
  return (value: number | null, aggregation: "sum" | "mean") =>
    value === null
      ? "–"
      : aggregation === "sum"
        ? fmt.integer(Math.round(value))
        : fmt.number(value, 1);
}

/**
 * Two sources side by side over a range. A range with fewer than two sources
 * widens to the next one; past the widest there is nothing to compare and the
 * card is not drawn (`src/lib/data/shown.ts`).
 */
function ProvenanceCompareCard({
  type,
  today,
  onPickDay,
}: {
  type: ProvenanceType;
  /** The newest day of the range, as the metric's days are cut. */
  today: string;
  onPickDay: (date: string) => void;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const sourceLabel = useSourceLabel();
  const formatValue = useFormatValue();
  const [range, setRange] = useState<RangeDays>("30");
  const [a, setA] = useState<string | undefined>(undefined);
  const [b, setB] = useState<string | undefined>(undefined);
  const to = today;
  const from = shiftDateKey(to, -(Number(range) - 1));
  const compare = useSourceComparison({ type, from, to, a, b });

  // Widened during render (a derived-state update React settles before
  // painting), so the narrower empty range never shows.
  const sources = compare.data?.sources.length;
  const wider = sources !== undefined && sources < 2 ? WIDER[range] : null;
  if (wider) setRange(wider);

  if (sources !== undefined && sources < 2) return null;

  return (
    <Card data-slot="provenance-compare">
      <CardHeader>
        <TileHeader
          icon={GitCompareArrows}
          title={t("sourceProvenance.compareTitle")}
          right={
            <Segmented
              size="sm"
              label={t("sourceProvenance.range")}
              slot="provenance-range"
              value={range}
              onChange={setRange}
              // The charts' short range labels ("30d"), spelled out in
              // the title: three long ones beside the title push the card
              // past a 390 px phone.
              options={(["30", "90", "365"] as const).map((days) => ({
                value: days,
                label: t("charts.daysNLabel", { days }),
                title: t("sourceProvenance.rangeDays", { days }),
              }))}
            />
          }
        />
      </CardHeader>
      <CardContent className="space-y-4">
        {compare.isError ? (
          <QueryErrorRow
            inset
            error={compare.error}
            message={t("sourceProvenance.loadError")}
            onRetry={() => compare.refetch()}
          />
        ) : !compare.data ? (
          <Skeleton className="h-32 w-full rounded-lg" />
        ) : (
          <>
            <div className="grid grid-cols-2 gap-4">
              {(["a", "b"] as const).map((side) => (
                <div key={side} className="grid gap-1.5">
                  <Label htmlFor={`provenance-${side}`}>
                    {t(`sourceProvenance.side.${side}`)}
                  </Label>
                  <NativeSelect
                    id={`provenance-${side}`}
                    data-slot={`provenance-${side}`}
                    value={
                      (side === "a" ? compare.data?.a : compare.data?.b) ?? ""
                    }
                    onChange={(e) =>
                      side === "a" ? setA(e.target.value) : setB(e.target.value)
                    }
                  >
                    {compare.data?.sources.map((s) => (
                      <option key={s.source} value={s.source}>
                        {sourceLabel(s.source)}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              ))}
            </div>
            <CompareSummary
              data={compare.data}
              sourceLabel={sourceLabel}
              formatValue={formatValue}
            />
            <div className="max-h-80 overflow-y-auto overscroll-contain rounded-lg border">
              <table
                className="w-full text-sm"
                data-slot="provenance-compare-table"
              >
                <thead className="bg-muted text-muted-foreground sticky top-0 text-xs">
                  <tr>
                    <th scope="col" className="p-2 text-left font-medium">
                      {t("sourceProvenance.day")}
                    </th>
                    <th scope="col" className="p-2 text-right font-medium">
                      {sourceLabel(compare.data.a ?? "")}
                    </th>
                    <th scope="col" className="p-2 text-right font-medium">
                      {sourceLabel(compare.data.b ?? "")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-border divide-y">
                  {[...compare.data.days].reverse().map((d) => (
                    <tr key={d.date} data-slot="provenance-compare-row">
                      <th scope="row" className="p-2 text-left font-normal">
                        <InlineAction
                          type="button"
                          tone="primary"
                          size="sm"
                          data-slot="provenance-compare-day"
                          onClick={() => onPickDay(d.date)}
                        >
                          {fmt.dateShortSmartCalendar(d.date)}
                        </InlineAction>
                      </th>
                      {(["a", "b"] as const).map((side) => {
                        const source = compare.data?.[side];
                        const used = source !== null && d.picked === source;
                        return (
                          <td
                            key={side}
                            className={
                              used
                                ? "p-2 text-right font-semibold tabular-nums"
                                : "p-2 text-right tabular-nums"
                            }
                          >
                            {formatValue(
                              d[side],
                              compare.data?.aggregation ?? "mean",
                            )}
                            {used ? (
                              <span className="sr-only">
                                {" "}
                                {t("sourceProvenance.used")}
                              </span>
                            ) : null}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-muted-foreground text-xs">
              {t("sourceProvenance.compareNote")}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** The comparison's figures: shared days, each mean, the gap, the picks. */
function CompareSummary({
  data,
  sourceLabel,
  formatValue,
}: {
  data: NonNullable<ReturnType<typeof useSourceComparison>["data"]>;
  sourceLabel: (source: string) => string;
  formatValue: ReturnType<typeof useFormatValue>;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  return (
    <dl
      className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm"
      data-slot="provenance-compare-summary"
    >
      <dt className="text-muted-foreground text-xs">
        {t("sourceProvenance.daysBoth")}
      </dt>
      <dd className="tabular-nums">{fmt.integer(data.summary.daysBoth)}</dd>
      <dt className="text-muted-foreground text-xs">
        {t("sourceProvenance.meanOf", {
          source: sourceLabel(data.a ?? ""),
        })}
      </dt>
      <dd className="tabular-nums">
        {formatValue(data.summary.meanA, data.aggregation)}
      </dd>
      <dt className="text-muted-foreground text-xs">
        {t("sourceProvenance.meanOf", {
          source: sourceLabel(data.b ?? ""),
        })}
      </dt>
      <dd className="tabular-nums">
        {formatValue(data.summary.meanB, data.aggregation)}
      </dd>
      <dt className="text-muted-foreground text-xs">
        {t("sourceProvenance.meanAbsDiff")}
      </dt>
      <dd className="tabular-nums">
        {formatValue(data.summary.meanAbsoluteDifference, "mean")}{" "}
        <span className="text-muted-foreground text-xs">{data.unit}</span>
      </dd>
      <dt className="text-muted-foreground text-xs">
        {t("sourceProvenance.pickedDays")}
      </dt>
      <dd className="tabular-nums">
        {t("sourceProvenance.pickedSplit", {
          a: fmt.integer(data.summary.pickedA),
          b: fmt.integer(data.summary.pickedB),
        })}
      </dd>
    </dl>
  );
}
