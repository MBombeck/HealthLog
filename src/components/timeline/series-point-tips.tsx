"use client";

/**
 * One value line's point, read on its own (v1.42).
 *
 * The selection bar is the cross-section of a whole bucket; a point of one
 * line answers for that line only: its name, the value with its unit, the
 * stretch it is the mean of ("July 2026", "Week of 22 September 2026") and
 * the readings behind it. Nothing of the other lines, nothing of the day.
 *
 * The points are drawn in the SVG, which is hidden from assistive technology
 * (the tables beside it read the chart out). Each point gets a plain HTML
 * target over it, 24 px across whatever the dot's size:
 *
 *   - a pointer resting on it shows the card;
 *   - the keyboard reaches each line once (one tab stop per line), Left and
 *     Right walk its points, and focus shows the same card;
 *   - a tap shows the card, a second tap on the same point (or the card's
 *     "View the whole day") opens the day, the two-step every chart in the
 *     app uses on a phone;
 *   - a click with a mouse selects the day, as a click on the chart does,
 *     and a double click opens it.
 *
 * The card is placed above the point and kept inside the chart's width
 * (`tipLeft`), so it never adds a horizontal scroll of its own.
 *
 * A lab line's point (#1299) is one reading, not a mean: its card names the
 * day of the draw, the value, whether it lies outside its reference range
 * and the range itself, and the report it was read from. A tap pins the card
 * with a link to that report beside "View the whole day".
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import Link from "next/link";

import {
  RichChartTooltip,
  type RichTooltipRow,
} from "@/components/charts/chart-tooltip";
import { TooltipDayAction } from "@/components/day/chart-day";
import { InlineAction } from "@/components/ui/inline-action";
import { resolveIntlLocale } from "@/lib/format-locale";
import { useTranslations } from "@/lib/i18n/context";

import { useLabReference, useLabValueText, useLabVerdict } from "./lab-lines";
import { formatSeriesValue, type SeriesValueFormat } from "./series-format";
import { pregnancyStretches, pregnancyWeekOn } from "./pregnancy-week";
import { bucketAfter, formatDayMonthYear } from "./timeline-dates";
import type { TimelineLayout } from "./timeline-geometry";
import { useSeriesCountText } from "./use-series-value-format";
import {
  UsualRangeLine,
  useUsualRangeText,
  type HeldPoint,
  type UsualRange,
} from "./usual-range";

/** Hit target across, in px: bigger than the dot, a comfortable aim. */
export const POINT_TARGET = 24;
/** From the point to its card: clear of the number at a highest or lowest. */
const CARD_GAP = 20;

/**
 * The card's left edge for a point at `x`: centred on the point, then pushed
 * back inside `[0, containerWidth]`.
 */
export function tipLeft(
  x: number,
  cardWidth: number,
  containerWidth: number,
): number {
  const centred = x - cardWidth / 2;
  return Math.max(0, Math.min(centred, containerWidth - cardWidth));
}

/** The first day of a point's stretch that has happened, the day it opens. */
const dayOf = (t: string, today: string) => (t > today ? today : t);

interface Active {
  key: string;
  t: string;
  pinned: boolean;
}

/**
 * The card once the point `key`/`t` loses the pointer or the focus. Only that
 * point's own card goes, and then to the point the keyboard holds, if any: a
 * pointer leaving one point (or a scroll moving it from under a resting
 * pointer) never takes away the card of another point that has the focus. A
 * card pinned by a tap stays until a tap elsewhere.
 */
export function releaseCard(
  active: Active | null,
  key: string,
  t: string,
  focused: { key: string; t: string } | null,
): Active | null {
  if (!active || active.pinned) return active;
  if (active.key !== key || active.t !== t) return active;
  return focused ? { ...focused, pinned: false } : null;
}

/** One point's target and card, a value line's or a lab line's alike. */
interface TipPoint {
  /** The point's id within its line: a bucket start, or a reading's id. */
  t: string;
  x: number;
  y: number;
  /** The day a second tap, Enter or a double click opens. */
  day: string;
  ariaLabel: string;
  label: string;
  row: RichTooltipRow;
  /** Under the row: the report a reading came from. */
  report: { href: string; text: string } | null;
}

export function SeriesPointTips({
  layout,
  today,
  seriesLabel,
  seriesColor,
  fmt,
  usual = null,
  onHold,
  bucketLabel,
  onSelect,
  onOpenDay,
}: {
  layout: TimelineLayout;
  today: string;
  seriesLabel: (key: string) => string;
  seriesColor: (key: string) => string;
  fmt: SeriesValueFormat;
  /** The usual range of the line that is tapped or focused. */
  usual?: UsualRange | null;
  /** Which point of a value line is tapped or focused, or null. */
  onHold?: (point: HeldPoint | null) => void;
  /** The stretch a point is the mean of, worded ("July 2026"). */
  bucketLabel: (t: string) => string;
  onSelect: (date: string) => void;
  onOpenDay: (date: string) => void;
}) {
  const [active, setActive] = useState<Active | null>(null);
  // Per line, the point that holds its one tab stop.
  const [stops, setStops] = useState<Record<string, string>>({});
  const pointerType = useRef<string>("mouse");
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardWidth, setCardWidth] = useState(200);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  // The point the keyboard holds, the card a pointer leaving gives back to.
  const focused = useRef<{ key: string; t: string } | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);

  const usualText = useHeldRange({
    held:
      active && (active.pinned || active.key === focusedKey) ? active : null,
    today,
    layout,
    usual,
    fmt,
    onHold,
  });

  // The card's real width, once drawn, for the clamping below.
  useLayoutEffect(() => {
    const width = cardRef.current?.offsetWidth;
    if (width && width !== cardWidth) setCardWidth(width);
    // The range arrives after the card and makes it wider.
  }, [active, cardWidth, usualText]);

  useTapAway(active?.pinned ?? false, setActive);

  const lines = useTipLines({
    layout,
    today,
    seriesLabel,
    seriesColor,
    fmt,
    bucketLabel,
  });

  const line = lines.find((l) => l.key === active?.key);
  const point = line?.points.find((p) => p.t === active?.t);

  function move(
    event: KeyboardEvent<HTMLButtonElement>,
    key: string,
    index: number,
  ) {
    const points = lines.find((l) => l.key === key)?.points ?? [];
    let next: number | null = null;
    if (event.key === "ArrowLeft") next = Math.max(0, index - 1);
    else if (event.key === "ArrowRight")
      next = Math.min(points.length - 1, index + 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = points.length - 1;
    else if (event.key === "Escape") {
      setActive(null);
      return;
    } else return;
    event.preventDefault();
    const target = points[next];
    if (!target) return;
    setStops((s) => ({ ...s, [key]: target.t }));
    buttons.current.get(`${key}:${target.t}`)?.focus();
  }

  return (
    <div data-slot="timeline-point-tips">
      {lines.map((s) =>
        s.points.map((p, i) => {
          const id = `${s.key}:${p.t}`;
          const stop = stops[s.key] ?? s.points.at(-1)?.t;
          return (
            <button
              key={id}
              ref={(node) => {
                if (node) buttons.current.set(id, node);
                else buttons.current.delete(id);
              }}
              type="button"
              data-slot="timeline-point-target"
              data-series={s.key}
              data-t={p.t}
              tabIndex={p.t === stop ? 0 : -1}
              aria-label={p.ariaLabel}
              onPointerDown={(event) => {
                pointerType.current = event.pointerType;
                event.stopPropagation();
              }}
              onPointerEnter={(event) => {
                if (event.pointerType !== "mouse") return;
                setActive((a) =>
                  a?.pinned ? a : { key: s.key, t: p.t, pinned: false },
                );
              }}
              onPointerLeave={(event) => {
                if (event.pointerType !== "mouse") return;
                const held = focused.current;
                setActive((a) => releaseCard(a, s.key, p.t, held));
              }}
              onFocus={() => {
                focused.current = { key: s.key, t: p.t };
                setFocusedKey(s.key);
                setStops((st) => ({ ...st, [s.key]: p.t }));
                setActive({ key: s.key, t: p.t, pinned: false });
              }}
              onBlur={() => {
                focused.current = null;
                setFocusedKey(null);
                setActive((a) => releaseCard(a, s.key, p.t, null));
              }}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onOpenDay(p.day);
                  return;
                }
                move(event, s.key, i);
              }}
              onClick={(event) => {
                event.stopPropagation();
                if (pointerType.current === "mouse") {
                  // Not every browser focuses a button it is clicked on.
                  event.currentTarget.focus();
                  onSelect(p.day);
                  return;
                }
                // A tap shows the card; a second tap on the same point opens
                // the day.
                if (
                  active?.pinned &&
                  active.key === s.key &&
                  active.t === p.t
                ) {
                  onOpenDay(p.day);
                  return;
                }
                setActive({ key: s.key, t: p.t, pinned: true });
              }}
              onDoubleClick={(event) => {
                event.stopPropagation();
                onOpenDay(p.day);
              }}
              className="focus-visible:ring-ring/50 absolute rounded-full outline-none focus-visible:ring-2"
              style={{
                left: p.x - POINT_TARGET / 2,
                top: p.y - POINT_TARGET / 2,
                width: POINT_TARGET,
                height: POINT_TARGET,
              }}
            />
          );
        }),
      )}
      {line && point ? (
        <PointCard
          cardRef={cardRef}
          seriesKey={line.key}
          point={point}
          pinned={active?.pinned ?? false}
          usualText={usualText}
          left={tipLeft(point.x, cardWidth, layout.width)}
          layoutHeight={layout.height}
          onOpenDay={onOpenDay}
        />
      ) : null}
      {/* The card is not read out; its range is, once per line. */}
      <p className="sr-only" role="status">
        {usualText}
      </p>
    </div>
  );
}

/** A card pinned by a tap goes away with a tap anywhere else. */
function useTapAway(pinned: boolean, setActive: (active: null) => void) {
  useEffect(() => {
    if (!pinned) return;
    const away = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (
        !target?.closest(
          '[data-slot="timeline-point-tip"], [data-slot="timeline-point-target"]',
        )
      ) {
        setActive(null);
      }
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [pinned, setActive]);
}

/**
 * Reports which point is held and words its range once it is there. A
 * lab line has its reference range on the card and is not reported.
 */
function useHeldRange({
  held,
  today,
  layout,
  usual,
  fmt,
  onHold,
}: {
  held: Active | null;
  today: string;
  layout: TimelineLayout;
  usual: UsualRange | null;
  fmt: SeriesValueFormat;
  onHold?: (point: HeldPoint | null) => void;
}): string | null {
  const series = layout.series.find((s) => s.key === held?.key);
  const key = series?.key ?? null;
  const day = key !== null && held ? dayOf(held.t, today) : null;
  useEffect(
    () => onHold?.(key !== null && day !== null ? { key, day } : null),
    [key, day, onHold],
  );
  return useUsualRangeText(
    key !== null && usual?.key === key ? usual : null,
    series?.unit ?? null,
    fmt,
    // Only a value line's point is named by a date.
    key !== null && bucketAfter(held!.t, layout.bucket) <= today,
  );
}

/** The card over one point, kept above it (below it at the chart's top). */
function PointCard({
  cardRef,
  seriesKey,
  point,
  pinned,
  usualText,
  left,
  layoutHeight,
  onOpenDay,
}: {
  cardRef: RefObject<HTMLDivElement | null>;
  seriesKey: string;
  point: TipPoint;
  pinned: boolean;
  usualText: string | null;
  left: number;
  layoutHeight: number;
  onOpenDay: (date: string) => void;
}) {
  return (
    <div
      ref={cardRef}
      data-slot="timeline-point-tip"
      data-series={seriesKey}
      data-t={point.t}
      className={
        pinned
          ? "absolute z-10 w-max max-w-60"
          : "pointer-events-none absolute z-10 w-max max-w-60"
      }
      style={{
        left,
        // Above the point, below it when the line sits at the top.
        ...(point.y > 120
          ? { bottom: layoutHeight - point.y + CARD_GAP }
          : { top: point.y + CARD_GAP }),
      }}
    >
      <RichChartTooltip
        active
        label={point.label}
        rows={[point.row]}
        action={
          <>
            {usualText ? <UsualRangeLine text={usualText} /> : null}
            {tipAction(point, pinned, () => onOpenDay(point.day))}
          </>
        }
      />
    </div>
  );
}

/**
 * Under a card's row: a reading's report (a link once the card is pinned, its
 * name while it only follows the pointer) and, pinned, the way into the day.
 */
function tipAction(
  point: TipPoint,
  pinned: boolean,
  openDay: () => void,
): ReactNode {
  if (!point.report)
    return pinned ? <TooltipDayAction onOpen={openDay} /> : undefined;
  return (
    <>
      <div className="mt-1.5" data-slot="timeline-point-tip-report">
        {pinned ? (
          <InlineAction asChild tone="muted" size="xs">
            <Link
              href={point.report.href}
              onPointerDown={(event) => event.stopPropagation()}
            >
              {point.report.text}
            </Link>
          </InlineAction>
        ) : (
          <span className="text-muted-foreground text-xs">
            {point.report.text}
          </span>
        )}
      </div>
      {pinned ? <TooltipDayAction onOpen={openDay} /> : null}
    </>
  );
}

/**
 * Every line's points as targets and cards, value lines first, then lab
 * lines, in the order they are drawn: a value line's point names its bucket
 * and the readings behind its mean, a lab line's point the day of its draw,
 * its verdict, its range and its report.
 */
function useTipLines({
  layout,
  today,
  seriesLabel,
  seriesColor,
  fmt,
  bucketLabel,
}: {
  layout: TimelineLayout;
  today: string;
  seriesLabel: (key: string) => string;
  seriesColor: (key: string) => string;
  fmt: SeriesValueFormat;
  bucketLabel: (t: string) => string;
}): Array<{ key: string; points: TipPoint[] }> {
  const { t: tr, locale } = useTranslations();
  const countText = useSeriesCountText();
  const intl = resolveIntlLocale(locale);
  const verdict = useLabVerdict();
  const labValueText = useLabValueText();
  const reference = useLabReference();

  // Inside a pregnancy a value point names its week beside its date.
  const stretches = pregnancyStretches(
    layout.lanes.flatMap((l) =>
      l.key === "cycle" ? l.spans.map((sp) => sp.item) : [],
    ),
  );
  const pointLabel = (t: string) => {
    const week = pregnancyWeekOn(stretches, dayOf(t, today));
    return week === null
      ? bucketLabel(t)
      : `${bucketLabel(t)}, ${tr("timeline.pregnancyWeek", { week })}`;
  };

  const words = (key: string, t: string, mean: number, unit: string | null) =>
    `${seriesLabel(key)}, ${pointLabel(t)}: ${formatSeriesValue(key, mean, unit, fmt)}`;

  return [
    ...layout.series.map((s) => ({
      key: s.key,
      points: s.points.map((p) => ({
        t: p.t,
        x: p.x,
        y: p.y,
        day: dayOf(p.t, today),
        ariaLabel: `${words(s.key, p.t, p.mean, s.unit)}, ${countText(s.key, p.count)}`,
        label: pointLabel(p.t),
        row: {
          name: seriesLabel(s.key),
          value: formatSeriesValue(s.key, p.mean, s.unit, fmt),
          color: seriesColor(s.key),
          delta: countText(s.key, p.count),
        },
        report: null,
      })),
    })),
    ...layout.labSeries.map((s) => ({
      key: s.key,
      points: s.points.map((p) => {
        const value = labValueText(p.value, p.sourceValue, s.unit);
        const detail = [verdict(p.rangeStatus), reference(p, s.unit)]
          .filter(Boolean)
          .join(", ");
        const report = p.report
          ? {
              href: p.report.href,
              text: p.report.title
                ? tr("timeline.labs.report", { title: p.report.title })
                : tr("timeline.labs.reportUntitled"),
            }
          : null;
        const date = formatDayMonthYear(p.date, intl);
        return {
          t: p.id,
          x: p.x,
          y: p.y,
          day: dayOf(p.date, today),
          ariaLabel: [
            `${seriesLabel(s.key)}, ${date}: ${value}`,
            detail,
            report?.text,
          ]
            .filter(Boolean)
            .join(", "),
          label: date,
          row: {
            name: seriesLabel(s.key),
            value,
            color: seriesColor(s.key),
            ...(detail ? { delta: detail } : {}),
          },
          report,
        };
      }),
    })),
  ];
}
