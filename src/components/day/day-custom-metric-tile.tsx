"use client";

import { RecordLink } from "@/components/layout/record-link";
import { formatMetricValue } from "@/lib/custom-metrics/format-value";
import type { DayResponse } from "@/lib/day/contract";
import { useFormatters, useTranslations } from "@/lib/i18n/context";

import { NumberLine } from "./day-number-line";

type DayCustomMetric = NonNullable<DayResponse["customMetrics"]>[number];

/**
 * One of the person's own metrics among the day's value tiles: its name, the
 * day's value in its own unit and, with several entries, how many the mean
 * rests on, over the same usual-range line as a measurement. Opens the
 * metric's page.
 */
export function DayCustomMetricTile({ metric }: { metric: DayCustomMetric }) {
  const { t, tCount } = useTranslations();
  const fmt = useFormatters();
  const shown = (value: number) =>
    formatMetricValue(value, metric.decimals, fmt.number);
  return (
    <li data-slot="day-custom-metric" className="flex min-w-0">
      <RecordLink
        href={`/custom-metrics/${metric.metricId}`}
        data-slot="day-value-link"
        className="bg-muted/60 flex min-h-11 w-full min-w-0 flex-col rounded-lg px-3 py-2.5"
        linkClassName="hover:bg-muted focus-visible:ring-ring/50 transition-colors focus-visible:ring-[3px] focus-visible:outline-none"
      >
        <span className="text-muted-foreground truncate text-xs">
          {metric.name}
        </span>
        <span className="truncate text-base font-semibold tabular-nums">
          {shown(metric.value)}
          <span className="text-muted-foreground ml-0.5 text-xs font-medium">
            {metric.unit}
          </span>
        </span>
        {metric.count > 1 ? (
          <span className="text-muted-foreground truncate text-xs">
            {tCount("timeline.values.readings", metric.count)}
          </span>
        ) : null}
        {metric.band ? (
          <>
            <NumberLine value={metric.value} band={metric.band} />
            <span className="sr-only">
              {t("day.usualRange", {
                lo: shown(metric.band.lo),
                hi: shown(metric.band.hi),
              })}
            </span>
          </>
        ) : null}
      </RecordLink>
    </li>
  );
}
