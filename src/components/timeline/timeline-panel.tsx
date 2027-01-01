"use client";

/**
 * The chart's card on a desktop or tablet: the chart, the bar under it and
 * the legend. While two stretches are compared the chart shows the three
 * months around the entry and the comparison's bar takes the selection
 * bar's place; a click on another day leaves it.
 */
import { useState } from "react";

import { QueryErrorRow } from "@/components/ui/query-error-row";
import { Card, CardContent } from "@/components/ui/card";
import type {
  TimelineLaneKey,
  TimelineResponse,
  TimelineZoom,
} from "@/lib/day/contract";

import { CompareButton } from "./compare-button";
import { isComparable, isTold } from "./compare-model";
import { SelectionBar } from "./selection-bar";
import type { SeriesValueFormat } from "./series-format";
import { TimelineChart } from "./timeline-chart";
import {
  bucketAfter,
  bucketStart,
  dayKey,
  dayNumber,
  timelineWeekStart,
} from "./timeline-dates";
import type { TimeWindow } from "./timeline-geometry";
import { itemsInPeriod } from "./timeline-interaction";
import { TimelineLegend } from "./timeline-legend";
import { CompareBar } from "./timeline-sheets.lazy";
import type { useComparison } from "./use-comparison";
import { useUsualRange } from "./use-timeline";
import type { HeldPoint } from "./usual-range";

/** The entries that begin in the selected bucket and can be compared. */
function comparableIn(
  timeline: TimelineResponse,
  selected: string,
  today: string,
) {
  const from = bucketStart(
    selected,
    timeline.bucket,
    timelineWeekStart(timeline),
  );
  const to = dayKey(dayNumber(bucketAfter(from, timeline.bucket)) - 1);
  return itemsInPeriod(timeline.lanes, from, to, today).filter(
    (entry) =>
      entry.item.start >= from && isComparable(timeline.lanes, entry, today),
  );
}

export function TimelinePanel({
  timeline,
  window,
  zoom,
  today,
  selected,
  hiddenLanes,
  lines,
  comparing,
  onSelect,
  onOpenDay,
  onEditLifeEvent,
}: {
  timeline: TimelineResponse;
  window: TimeWindow;
  zoom: TimelineZoom;
  today: string;
  selected: string;
  hiddenLanes: ReadonlySet<TimelineLaneKey>;
  lines: {
    seriesLabel: (key: string) => string;
    seriesColor: (key: string) => string;
    seriesFormat: SeriesValueFormat;
  };
  comparing: ReturnType<typeof useComparison>;
  onSelect: (date: string) => void;
  onOpenDay: (date: string) => void;
  onEditLifeEvent?: (id: string) => void;
}) {
  const [justClosed, setJustClosed] = useState(false);
  const [held, setHeld] = useState<HeldPoint | null>(null);
  const { comparison, shown } = comparing;
  const point = shown ? null : held;
  const usual = useUsualRange(point?.key ?? null, point?.day ?? null).data;
  const drawn = shown?.timeline ?? timeline;
  return (
    <Card className="md:gap-4">
      <CardContent className="space-y-4">
        <TimelineChart
          timeline={drawn}
          window={shown?.window ?? window}
          zoom={shown ? "quarter" : zoom}
          today={today}
          selected={shown?.compare.date ?? selected}
          hiddenLanes={hiddenLanes}
          compare={shown?.compare}
          usual={
            point && usual?.band
              ? { key: usual.key, day: point.day, ...usual.band }
              : null
          }
          held={held}
          onHold={setHeld}
          {...lines}
          onSelect={(date) => {
            comparing.close();
            onSelect(date);
          }}
          onOpenDay={onOpenDay}
        />
        {shown ? (
          <CompareBar
            target={shown.target}
            compare={shown.compare}
            today={today}
            {...lines}
            onClose={() => {
              setJustClosed(true);
              comparing.close();
            }}
          />
        ) : (
          <SelectionBar
            timeline={timeline}
            selected={selected}
            today={today}
            {...lines}
            onOpenDay={onOpenDay}
            onEditLifeEvent={onEditLifeEvent}
            compareButton={
              <CompareButton
                targets={comparableIn(timeline, selected, today)}
                pending={comparison !== null && !comparison.error}
                focused={justClosed}
                onCompare={comparing.open}
              />
            }
          />
        )}
        {!shown && comparison?.error ? (
          <QueryErrorRow
            inset
            error={comparison.error}
            onRetry={comparing.retry}
          />
        ) : null}
        <TimelineLegend
          bucket={drawn.bucket}
          hasSeries={drawn.series.length > 0}
          hasSymptoms={drawn.symptomSeries.length > 0}
          comparing={shown?.compare.values.some(isTold) ?? false}
          directed={!shown && drawn.series.some((s) => s.direction)}
          labSeries={drawn.labSeries}
          label={lines.seriesLabel}
        />
      </CardContent>
    </Card>
  );
}
