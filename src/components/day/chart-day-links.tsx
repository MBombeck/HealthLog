"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import type { DateKey } from "@/lib/day/contract";
import { prefersReducedMotion } from "@/lib/charts/reduced-motion";

import {
  chartPointDoorDays,
  DayRug,
  TooltipDayAction,
  useCoarsePointer,
  type ChartDayAxis,
} from "./chart-day";
import { openDay, useOpenDay, type DayFocus } from "./day-layer-controller";
import { isOpenableDay } from "./day-url";
import { useTodayKey } from "./use-today-key";

/**
 * The day view's doors on any Recharts chart drawn in days, in one place.
 *
 * `HealthChart` was the first chart to open its days; every other chart with
 * a date axis (the sleep stages, a lab marker, the mood line, a bar per day)
 * takes the same doors through this hook, so a click, a tap, the tooltip's
 * button, the dashed line through the open day and the row of dots under the
 * axis behave the same on every page:
 *
 *   - fine pointer: a click on the plot opens the day of the point under the
 *     cursor; hovering shows the tooltip as before;
 *   - touch: a tap shows the value and pins the tooltip, whose button
 *     ("View the whole day", a calm 44 px row) opens the day. Two steps on
 *     purpose (the maintainer's call, after trying one on the beta): a
 *     point is a small target, and one tap that opened a sheet would open
 *     days by accident. A press anywhere outside the chart puts the tooltip
 *     away (`usePinnedTooltip`), and so does opening the day;
 *   - the open day is marked with `OPEN_DAY_LINE` (a dashed vertical line)
 *     at `openIndex`;
 *   - `ChartDayFooter` draws the row of day dots.
 *
 * The caller says, per drawn point and in data order, which calendar day the
 * point opens, or `null` when it opens none (a synthetic "now" point, a day
 * with nothing on it). A week or month average opens the newest day in it
 * with a reading (`chartPointDoorDays`). A day in the future never opens.
 */

/** The props of the dashed line through the open day, for `<ReferenceLine>`. */
export const OPEN_DAY_LINE = {
  stroke: "var(--muted-foreground)",
  strokeDasharray: "3 3",
  strokeOpacity: 0.7,
  ifOverflow: "discard",
} as const;

/** What a chart's click handler receives from Recharts. */
interface ChartClickState {
  activeTooltipIndex?: unknown;
  activeLabel?: unknown;
}

export interface ChartDayLinksOptions {
  /** Off for a mini chart, a coarse bucket, or a surface on the NOT-here list. */
  enabled: boolean;
  /** Per drawn point, in data order: its calendar day, or null. */
  days: ReadonlyArray<DateKey | null>;
  /** What the day shows at its top when opened from point `index`. */
  focusFor?: (index: number) => Omit<DayFocus, "date"> | null;
  /**
   * For a chart whose plotted series are not the chart's `data` (several
   * `<Line data>` arrays on one time axis): the point index of the click's
   * x value. Defaults to Recharts' `activeTooltipIndex`.
   */
  indexOfClick?: (state: ChartClickState) => number | null;
}

export interface ChartDayLinks {
  active: boolean;
  /** The calendar day of each drawn point, as the chart passed them in. */
  days: ReadonlyArray<DateKey | null>;
  coarse: boolean;
  /** Index of the open day's point, for the dashed line. */
  openIndex: number | undefined;
  /** The open day itself, for charts that mark it by value. */
  openDay: DateKey | null;
  /** Open the day of point `index` (no-op without a day). */
  open: (index: number) => void;
  /** True when point `index` has a day that opens. */
  canOpen: (index: number) => boolean;
  /** Spread on the element around `<ResponsiveContainer>`. */
  plotProps: {
    ref: React.RefObject<HTMLDivElement | null>;
    "data-day-links"?: "true";
    onClickCapture?: () => void;
  };
  /** Class for the same element: a pointer cursor on a fine pointer. */
  plotClassName: string;
  /** Pass as the Recharts chart's `onClick`. */
  onChartClick:
    ((state: ChartClickState | null | undefined) => void) | undefined;
  /**
   * Spread on `<Tooltip>`: on touch it stays where the tap put it and takes
   * taps. It does not glide there either: Recharts slides the tooltip from
   * where it last was for 400 ms, which turned "View the whole day" into a
   * moving target under the finger. Reduced motion stops the glide on every
   * pointer.
   */
  tooltipProps: {
    trigger: "click" | "hover";
    wrapperStyle?: React.CSSProperties;
    isAnimationActive?: boolean;
    active?: false;
  };
  /** The tooltip's button for point `index`, on a touch screen only. */
  tooltipAction: (index: number | undefined) => ReactNode | undefined;
}

/**
 * Recharts never lets go of a clicked point: with `trigger="click"` the
 * tooltip stayed until the page was left, and the Coach button stayed hidden
 * with it. So a press outside the plot dismisses it here, and the next tap on
 * the chart brings it back. `active: false` hides what Recharts still holds.
 */
function usePinnedTooltip(plotRef: React.RefObject<HTMLDivElement | null>) {
  const [tip, setTip] = useState<"untouched" | "pinned" | "dismissed">(
    "untouched",
  );
  useEffect(() => {
    if (tip !== "pinned") return;
    const away = (event: PointerEvent) => {
      if (!plotRef.current?.contains(event.target as Node)) setTip("dismissed");
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [tip, plotRef]);
  return {
    pin: () => setTip("pinned"),
    dismiss: () => setTip("dismissed"),
    dismissed: tip === "dismissed",
  };
}

export function useChartDayLinks({
  enabled,
  days,
  focusFor,
  indexOfClick,
}: ChartDayLinksOptions): ChartDayLinks {
  const coarse = useCoarsePointer();
  const openKey = useOpenDay();
  const today = useTodayKey();
  const plotRef = useRef<HTMLDivElement>(null);
  const pinned = usePinnedTooltip(plotRef);

  const canOpen = useCallback(
    (index: number) => enabled && isOpenableDay(days[index] ?? null, today),
    [enabled, days, today],
  );

  const open = useCallback(
    (index: number) => {
      if (!canOpen(index)) return;
      const date = days[index] as DateKey;
      const focus = focusFor?.(index) ?? null;
      openDay(date, {
        focus: focus ? { ...focus, date } : null,
        trigger: plotRef.current,
      });
    },
    [canOpen, days, focusFor],
  );

  const openIndex = useMemo(() => {
    if (!enabled || openKey === null) return undefined;
    const at = days.lastIndexOf(openKey);
    return at === -1 ? undefined : at;
  }, [enabled, openKey, days]);

  const onChartClick =
    enabled && !coarse
      ? (state: ChartClickState | null | undefined) => {
          if (!state) return;
          const index = indexOfClick
            ? indexOfClick(state)
            : Number(state.activeTooltipIndex);
          if (index === null || !Number.isInteger(index)) return;
          open(index);
        }
      : undefined;

  return {
    active: enabled,
    days,
    coarse,
    openIndex,
    openDay: enabled ? openKey : null,
    open,
    canOpen,
    plotProps: {
      ref: plotRef,
      "data-day-links": enabled ? "true" : undefined,
      onClickCapture: enabled && coarse ? pinned.pin : undefined,
    },
    plotClassName: enabled && !coarse ? "cursor-pointer" : "",
    onChartClick,
    tooltipProps:
      enabled && coarse
        ? {
            trigger: "click",
            wrapperStyle: { pointerEvents: "auto", zIndex: 20 },
            isAnimationActive: false,
            ...(pinned.dismissed && { active: false }),
          }
        : prefersReducedMotion()
          ? { trigger: "hover", isAnimationActive: false }
          : { trigger: "hover" },
    tooltipAction: (index) =>
      enabled && coarse && index !== undefined && canOpen(index) ? (
        <TooltipDayAction
          onOpen={() => {
            pinned.dismiss();
            open(index);
          }}
        />
      ) : undefined,
  };
}

/**
 * `useChartDayLinks` for a chart that can draw weeks or months: every point
 * opens a day (`chartPointDoorDays`), and the day is headed by its own record
 * from `daily`, the window's days with a reading, never by a week's mean.
 */
export function useChartPointDoors<R>({
  enabled,
  points,
  daily,
  focusFor,
}: {
  enabled: boolean;
  points: ReadonlyArray<{ timestamp: number }>;
  daily: ReadonlyArray<readonly [DateKey, R]>;
  focusFor: (record: R | undefined) => Omit<DayFocus, "date"> | null;
}): ChartDayLinks {
  const byDay = new Map(daily);
  const days = enabled ? chartPointDoorDays(points, [...byDay.keys()]) : [];
  return useChartDayLinks({
    enabled,
    days,
    focusFor: (index) => focusFor(byDay.get(days[index] as DateKey)),
  });
}

/**
 * The row of day dots under a day-linked chart. Nothing when
 * the chart is not day-linked or draws no points.
 */
export function ChartDayFooter({
  links,
  points,
  axis = "index",
  insetLeft,
  insetRight,
}: {
  links: Pick<ChartDayLinks, "active" | "coarse"> &
    Partial<Pick<ChartDayLinks, "days">>;
  /** The drawn points' noon-UTC day anchors (or instants), in data order. */
  points: ReadonlyArray<{ timestamp: number }>;
  axis?: ChartDayAxis;
  insetLeft: number;
  insetRight: number;
}) {
  if (!links.active || points.length === 0) return null;
  return (
    <DayRug
      points={points}
      pointDays={links.days}
      axis={axis}
      insetLeft={insetLeft}
      insetRight={insetRight}
    />
  );
}

/** A day key's noon-UTC anchor, the timestamp a daily point is drawn at. */
export function dayAnchor(day: DateKey): number {
  return Date.parse(`${day}T12:00:00.000Z`);
}
