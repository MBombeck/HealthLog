"use client";

import { useMemo, useState } from "react";

import { useIsMobile } from "@/hooks/use-is-mobile";
import type {
  TimelineCompareResponse,
  TimelineResponse,
} from "@/lib/day/contract";

import { compareWindow, type CompareTarget } from "./compare-model";
import { withOwnLines } from "./series-format";
import type { TimeWindow } from "./timeline-geometry";
import { loadCompareView } from "./timeline-sheets.lazy";
import { useTimeline, useTimelineCompare } from "./use-timeline";

/** An open comparison, as the phone's sheet reads it. */
export interface Comparison {
  target: CompareTarget;
  /** Null while it loads. */
  compare: TimelineCompareResponse | null;
  error: unknown;
}

/** A comparison with the three months around its entry, for the chart. */
export interface ShownComparison {
  target: CompareTarget;
  compare: TimelineCompareResponse;
  timeline: TimelineResponse;
  window: TimeWindow;
}

/**
 * The comparison before and after one entry. It lives beside the page's own
 * zoom, range and selection and touches none of them, so closing it gives
 * back the page as it was. The chart changes only once both of its answers
 * are there (`shown`); a phone has no chart and asks for the numbers alone.
 */
export function useComparison(values: readonly string[], today: string) {
  const phone = useIsMobile();
  const [target, setTarget] = useState<CompareTarget | null>(null);
  const date = target?.item.start ?? null;
  const window = date ? compareWindow(date, today) : null;
  const numbers = useTimelineCompare(date, values);
  const around = useTimeline(
    "quarter",
    window?.from ?? null,
    window?.to ?? null,
    values,
    window !== null && !phone,
  );
  const failed = [numbers, around].find((q) => q.isError) ?? null;
  const compare = numbers.data ?? null;
  const error: unknown = failed?.error ?? null;
  const comparison = useMemo<Comparison | null>(
    () => target && { target, compare, error },
    [target, compare, error],
  );
  const raw = around.isPlaceholderData ? undefined : around.data;
  const timeline = useMemo(() => (raw ? withOwnLines(raw) : null), [raw]);
  const shown: ShownComparison | null =
    target && window && compare && timeline && !phone
      ? { target, compare, timeline, window }
      : null;
  return {
    phone,
    comparison,
    shown,
    retry: () => void failed?.refetch(),
    open: (next: CompareTarget) => {
      if (!phone) loadCompareView();
      setTarget(next);
    },
    close: () => setTarget(null),
  };
}
