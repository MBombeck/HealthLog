"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useTranslations } from "@/lib/i18n/context";
import { useWeekStart } from "@/hooks/use-week-start";
import { resolveIntlLocale } from "@/lib/format-locale";
import type { Locale } from "@/lib/i18n/config";
import {
  type IsoWeekday,
  isoWeekdayOf,
  weekdayName,
  weekdayOrder,
} from "@/lib/i18n/weekdays";
import type { CalendarDay } from "./types";
import {
  FERTILE_HUE,
  FLOW_HUE,
  INTERCOURSE_HUE,
  OVULATION_HUE,
  flowOpacity,
} from "./phase-tokens";

/**
 * v1.15.0 — the month calendar.
 *
 * Renders one month at a time over the calendar read's day grid. Logged
 * period days carry a filled rose pip; predicted period days carry the same
 * shape as a dashed outline with no fill, so a rose fill always means a logged
 * day; today has a solid neutral ring around its cell; the fertile window
 * (already goal-gated server-side — the API nulls it unless
 * TRYING_TO_CONCEIVE) renders as a soft green band; the predicted-ovulation
 * day gets an amber marker; per-day symptom presence shows a small dot;
 * intercourse shows a diamond; anything else logged that day (a test,
 * contraception, spotting, a temperature, a mucus or cervix reading, a note)
 * shows a hollow ring, so a day with only one of those logged no longer looks
 * like a day with nothing logged. Selecting a day calls `onSelectDay` (the
 * log-day sheet); without it the cells are not controls.
 *
 * a11y: each day is a real `<button>` with an aria-label restating the date
 * + its markers; the colour markers are paired with the aria text so the
 * grid is never colour-only. WCAG 2.5.5 — each cell is ≥ 40 px.
 */

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

/** The grid's first day of the week and its header row of short names. */
function useWeekHeader(locale: Locale): {
  firstDay: IsoWeekday;
  weekdays: string[];
} {
  const firstDay = useWeekStart();
  const weekdays = useMemo(
    () =>
      weekdayOrder(firstDay).map((day) => weekdayName(locale, day, "short")),
    [locale, firstDay],
  );
  return { firstDay, weekdays };
}

/**
 * The column of `d` in a grid whose weeks start on `firstDay` (the UI
 * language's first day of the week, as the date pickers use it).
 */
function columnOf(d: Date, firstDay: IsoWeekday): number {
  return (isoWeekdayOf(d.getDay()) - firstDay + 7) % 7;
}

/**
 * The calendar's frame while the page's read is in flight: the month header,
 * the weeks of `today`'s month in the grid's own cell size and the legend, so
 * the card keeps the height the month takes instead of growing from a line of
 * text.
 * The loading text stays for screen readers.
 */
export function CycleCalendarSkeleton({ today }: { today: string }) {
  const { t } = useTranslations();
  const firstDay = useWeekStart();
  const [y, m] = today.split("-").map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const weeks = Math.ceil(
    (columnOf(new Date(y, m - 1, 1), firstDay) + daysInMonth) / 7,
  );
  return (
    <div data-slot="cycle-calendar-skeleton">
      <span className="sr-only">{t("cycle.calendar.loading")}</span>
      <div aria-hidden="true" className="space-y-3">
        <div className="flex items-center justify-between">
          <Skeleton className="size-10 rounded-md pointer-coarse:min-h-11 pointer-coarse:min-w-11" />
          <Skeleton className="h-5 w-32" />
          <Skeleton className="size-10 rounded-md pointer-coarse:min-h-11 pointer-coarse:min-w-11" />
        </div>
        <div className="grid grid-cols-7 gap-1">
          {Array.from({ length: 7 }, (_, i) => (
            <div key={`weekday-${i}`} className="text-2xs pb-1">
              &nbsp;
            </div>
          ))}
          {Array.from({ length: weeks * 7 }, (_, i) => (
            <Skeleton key={i} className="aspect-square min-h-11 rounded-lg" />
          ))}
        </div>
        {/* The legend is static, so the frame carries the real one: without
            it the card grew by the legend's height (three wrapped lines on a
            phone) when the read landed, and pushed the wheel below it down. */}
        <CalendarLegend />
      </div>
    </div>
  );
}

type Translate = ReturnType<typeof useTranslations>["t"];

const CELL_DATE_FORMATS = new Map<Locale, Intl.DateTimeFormat>();

/**
 * A day cell's accessible name: the long date, then its markers. The long
 * date contains the day number the cell shows (WCAG 2.5.3, label in name);
 * the ISO key it used to read out ("2026-10-01") did not.
 */
function cellLabel(
  date: string,
  markers: readonly string[],
  locale: Locale,
): string {
  let format = CELL_DATE_FORMATS.get(locale);
  if (!format) {
    format = new Intl.DateTimeFormat(resolveIntlLocale(locale), {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
    CELL_DATE_FORMATS.set(locale, format);
  }
  const day = format.format(new Date(`${date}T12:00:00Z`));
  return markers.length ? `${day}, ${markers.join(", ")}` : day;
}

/** `LABEL (VALUE)`, or the bare label when there is no value to name. */
function named(t: Translate, labelKey: string, valueKey?: string): string {
  return valueKey ? `${t(labelKey)} (${t(valueKey)})` : t(labelKey);
}

/**
 * The entries a day holds beyond flow, symptoms, intercourse and the
 * predictions, each spelled out for the cell's aria-label. Empty means the
 * other-entries ring stays off. Every field here is one the day log can hold
 * and the grid has no marker of its own for.
 */
/**
 * A logged period day's marker. The flow grade is restated in the aria text
 * so the shading is never colour-only (the legend covers it; the cell names
 * it too).
 */
function periodMarker(day: CalendarDay, t: Translate): string {
  const flowKey =
    day.flow && day.flow !== "NONE"
      ? `cycle.calendar.flow${day.flow.charAt(0)}${day.flow.slice(1).toLowerCase()}`
      : null;
  return flowKey
    ? `${t("cycle.calendar.legendPeriod")} (${t(flowKey)})`
    : t("cycle.calendar.legendPeriod");
}

export function otherEntryLabels(day: CalendarDay, t: Translate): string[] {
  const out: string[] = [];
  if (day.intermenstrualBleeding)
    out.push(t("cycle.sheet.intermenstrualBleeding"));
  if (day.basalBodyTempC != null) out.push(t("cycle.sheet.temperature"));
  if (day.ovulationTest)
    out.push(
      named(
        t,
        "cycle.sheet.ovulationTest",
        `cycle.ovulationTest.${day.ovulationTest}`,
      ),
    );
  if (day.cervicalMucus)
    out.push(named(t, "cycle.sheet.mucus", `cycle.mucus.${day.cervicalMucus}`));
  if (day.cervixPosition || day.cervixFirmness || day.cervixOpening)
    out.push(t("cycle.sheet.cervix"));
  if (day.pregnancyTest)
    out.push(
      named(
        t,
        "cycle.sheet.pregnancyTest",
        `cycle.testResult.${day.pregnancyTest}`,
      ),
    );
  if (day.progesteroneTest)
    out.push(
      named(
        t,
        "cycle.sheet.progesteroneTest",
        `cycle.testResult.${day.progesteroneTest}`,
      ),
    );
  if (day.contraceptive)
    out.push(
      named(
        t,
        "cycle.sheet.contraceptive",
        `cycle.contraceptive.${day.contraceptive}`,
      ),
    );
  if (day.hasNote) out.push(t("cycle.sheet.note"));
  return out;
}

export interface CycleCalendarProps {
  days: CalendarDay[];
  /** YYYY-MM-DD of today (server tz-anchored) for the "today" ring. */
  today: string;
  /**
   * YYYY-MM-DD of the CONFIRMED (retrospective) ovulation estimate, or null.
   * Set only when the prediction carries `ovulationConfirmed` — that day then
   * renders as the distinct light oval instead of the predicted dot.
   */
  confirmedOvulation?: string | null;
  /**
   * Open the day. Omitted inside somebody else's record: no grant level
   * admits a cycle write, so the cells stay readable and stop being controls
   * rather than opening a sheet whose every button the server would refuse.
   */
  onSelectDay?: (date: string) => void;
  /**
   * The month the grid moved to (`YYYY-MM`). The page's anchored read covers
   * a fixed span around today, so a month outside it arrives with no days —
   * the caller uses this to fetch that month rather than render empty cells
   * over entries that exist.
   */
  onVisibleMonthChange?: (month: string) => void;
  className?: string;
}

export function CycleCalendar({
  days,
  today,
  confirmedOvulation,
  onSelectDay,
  onVisibleMonthChange,
  className,
}: CycleCalendarProps) {
  const { t, locale } = useTranslations();
  const { firstDay, weekdays } = useWeekHeader(locale);
  const byDate = useMemo(() => new Map(days.map((d) => [d.date, d])), [days]);

  // Anchor the visible month on today's month.
  const [monthAnchor, setMonthAnchor] = useState(() => {
    const [y, m] = today.split("-").map(Number);
    return new Date(y, m - 1, 1);
  });

  const grid = useMemo(() => {
    const first = new Date(
      monthAnchor.getFullYear(),
      monthAnchor.getMonth(),
      1,
    );
    const lead = columnOf(first, firstDay);
    const daysInMonth = new Date(
      monthAnchor.getFullYear(),
      monthAnchor.getMonth() + 1,
      0,
    ).getDate();
    const cells: (Date | null)[] = [];
    for (let i = 0; i < lead; i++) cells.push(null);
    for (let day = 1; day <= daysInMonth; day++) {
      cells.push(
        new Date(monthAnchor.getFullYear(), monthAnchor.getMonth(), day),
      );
    }
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }, [monthAnchor, firstDay]);

  const monthLabel = monthAnchor.toLocaleDateString(resolveIntlLocale(locale), {
    month: "long",
    year: "numeric",
  });

  function shiftMonth(delta: number) {
    const next = new Date(
      monthAnchor.getFullYear(),
      monthAnchor.getMonth() + delta,
      1,
    );
    setMonthAnchor(next);
    // The page reads a window anchored on today, so a month outside it has no
    // days until somebody asks for them.
    onVisibleMonthChange?.(
      `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}`,
    );
  }

  return (
    <div data-slot="cycle-calendar" className={cn("space-y-3", className)}>
      <div className="flex items-center justify-between">
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("cycle.calendar.prevMonth")}
          onClick={() => shiftMonth(-1)}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <span className="text-sm font-semibold capitalize">{monthLabel}</span>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("cycle.calendar.nextMonth")}
          onClick={() => shiftMonth(1)}
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>

      <div
        role="grid"
        aria-label={monthLabel}
        className="grid grid-cols-7 gap-1"
      >
        {/* Rows are `display: contents`: they give the grid its ARIA rows
            (grid > row > columnheader | gridcell) without touching the
            seven-column CSS grid the cells lay out in. */}
        <div role="row" className="contents">
          {weekdays.map((wk, i) => (
            <div
              key={i}
              role="columnheader"
              className="text-muted-foreground text-2xs pb-1 text-center font-medium"
            >
              {wk}
            </div>
          ))}
        </div>

        {Array.from({ length: Math.ceil(grid.length / 7) }, (_, r) => (
          <div key={`row-${r}`} role="row" className="contents">
            {grid.slice(r * 7, r * 7 + 7).map((cell, j) => {
              const i = r * 7 + j;
              if (!cell) return <div key={`empty-${i}`} aria-hidden="true" />;
              const date = ymd(cell);
              const info = byDate.get(date);
              const isToday = date === today;
              // A CONFIRMED-ovulation day is the predicted-ovulation day that also
              // matches the prediction's retrospective estimate. It supersedes the
              // predicted dot with the distinct light oval (Apple's idiom).
              const isConfirmedOvulation =
                !!info?.isPredictedOvulation &&
                confirmedOvulation != null &&
                date === confirmedOvulation;
              const isPredictedOvulationDot =
                !!info?.isPredictedOvulation && !isConfirmedOvulation;

              const isPredictedPeriod =
                !!info?.isPredictedPeriod && !info.isPeriodLogged;

              const markers: string[] = [];
              if (info?.isPeriodLogged) markers.push(periodMarker(info, t));
              if (isPredictedPeriod)
                markers.push(t("cycle.calendar.legendPredicted"));
              if (info?.isFertileWindow)
                markers.push(t("cycle.calendar.legendFertile"));
              if (isConfirmedOvulation)
                markers.push(t("cycle.calendar.legendOvulationConfirmed"));
              else if (isPredictedOvulationDot)
                markers.push(t("cycle.calendar.legendOvulation"));
              if (info?.hasSymptoms)
                markers.push(t("cycle.calendar.legendSymptoms"));
              const hasIntercourse = !!info?.sexualActivity;
              if (hasIntercourse)
                markers.push(t("cycle.calendar.legendIntercourse"));
              const others = info ? otherEntryLabels(info, t) : [];
              markers.push(...others);

              const aria = cellLabel(date, markers, locale);
              const flowLevel =
                info?.isPeriodLogged && info.flow && info.flow !== "NONE"
                  ? info.flow
                  : info?.isPeriodLogged
                    ? "UNGRADED"
                    : undefined;

              const content = (
                <>
                  {/* Fertile window: a soft full-cell band (calm fill, not a hard
                  ring) so the window reads as a continuous range across days. */}
                  {info?.isFertileWindow ? (
                    <span
                      aria-hidden="true"
                      className="absolute inset-0.5 rounded-md opacity-15"
                      style={{ backgroundColor: FERTILE_HUE }}
                    />
                  ) : null}

                  {/* Logged-period filled pip behind the number — shaded by flow on
                  the single-hue opacity ladder (SPOTTING→HEAVY). */}
                  {info?.isPeriodLogged ? (
                    <span
                      aria-hidden="true"
                      className="absolute inset-1 rounded-md"
                      style={{
                        backgroundColor: FLOW_HUE,
                        opacity: flowOpacity(info.flow),
                      }}
                    />
                  ) : null}

                  {/* Confirmed-ovulation oval: a restrained light oval ringed in the
                  ovulatory hue, deliberately distinct from the predicted dot. */}
                  {isConfirmedOvulation ? (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-1 inset-y-2 rounded-full ring-2 ring-inset"
                      style={
                        {
                          backgroundColor: OVULATION_HUE,
                          opacity: 0.22,
                          "--tw-ring-color": OVULATION_HUE,
                        } as React.CSSProperties
                      }
                    />
                  ) : null}

                  <span
                    className={cn("relative z-10", isToday && "text-primary")}
                  >
                    {cell.getDate()}
                  </span>

                  {/* Predicted-period day: an outline, never a fill. A pale fill
                  read as one more flow grade of a logged day. */}
                  {isPredictedPeriod ? (
                    <span
                      aria-hidden="true"
                      className="absolute inset-1 rounded-md border-2 border-dashed"
                      style={{ borderColor: FLOW_HUE }}
                    />
                  ) : null}

                  {/* Marker row: predicted-ovulation + symptom dots. The confirmed
                  oval lives behind the number, so it needs no row dot. */}
                  <span
                    aria-hidden="true"
                    className="relative z-10 mt-0.5 flex h-2 items-center gap-0.5"
                  >
                    {isPredictedOvulationDot ? (
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: OVULATION_HUE }}
                      />
                    ) : null}
                    {info?.hasSymptoms ? (
                      <span className="bg-muted-foreground/70 h-1 w-1 rounded-full" />
                    ) : null}
                    {hasIntercourse ? (
                      <span
                        data-slot="cycle-calendar-intercourse"
                        className="mx-px size-2 rotate-45"
                        style={{ backgroundColor: INTERCOURSE_HUE }}
                      />
                    ) : null}
                    {others.length > 0 ? (
                      <span
                        data-slot="cycle-calendar-other"
                        className="border-muted-foreground size-1.5 rounded-full border"
                      />
                    ) : null}
                  </span>
                </>
              );

              const cellClass = cn(
                "relative flex aspect-square min-h-11 flex-col items-center justify-center rounded-lg text-sm transition-colors",
                // A border, so the focus ring outside it stays visible.
                isToday && "border-primary border-2 font-semibold",
              );
              const cellAttrs = {
                role: "gridcell" as const,
                "aria-label": aria,
                "aria-current": isToday ? ("date" as const) : undefined,
                "data-date": date,
                "data-flow-level": flowLevel,
                "data-fertile": info?.isFertileWindow ? "true" : undefined,
                "data-predicted": isPredictedPeriod ? "true" : undefined,
                "data-ovulation": isConfirmedOvulation
                  ? "confirmed"
                  : isPredictedOvulationDot
                    ? "predicted"
                    : undefined,
                "data-intercourse": hasIntercourse ? "true" : undefined,
                "data-other-entries": others.length > 0 ? "true" : undefined,
              };

              return onSelectDay ? (
                <button
                  key={date}
                  type="button"
                  {...cellAttrs}
                  onClick={() => onSelectDay(date)}
                  className={cn(
                    cellClass,
                    "hover:bg-accent focus-visible:ring-ring/50 focus-visible:ring-2 focus-visible:outline-none",
                  )}
                >
                  {content}
                </button>
              ) : (
                <div key={date} {...cellAttrs} className={cellClass}>
                  {content}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <CalendarLegend />
    </div>
  );
}

function CalendarLegend() {
  const { t } = useTranslations();
  // Each swatch mirrors its grid affordance: period = filled, predicted =
  // a dashed outline, fertile = a soft band fill, predicted-ovulation = a
  // filled dot, confirmed-ovulation = a ringed light oval (distinct from the dot), symptom
  // = the small grey marker dot the grid draws, intercourse = the
  // diamond, other entries = the hollow ring.
  const items: {
    hue: string;
    labelKey: string;
    variant:
      | "fill"
      | "dashed"
      | "band"
      | "oval"
      | "dot"
      | "smallDot"
      | "diamond"
      | "ring";
  }[] = [
    { hue: FLOW_HUE, labelKey: "cycle.calendar.legendPeriod", variant: "fill" },
    {
      hue: FLOW_HUE,
      labelKey: "cycle.calendar.legendPredicted",
      variant: "dashed",
    },
    {
      hue: FERTILE_HUE,
      labelKey: "cycle.calendar.legendFertile",
      variant: "band",
    },
    {
      hue: OVULATION_HUE,
      labelKey: "cycle.calendar.legendOvulation",
      variant: "dot",
    },
    {
      hue: OVULATION_HUE,
      labelKey: "cycle.calendar.legendOvulationConfirmed",
      variant: "oval",
    },
    {
      hue: "var(--muted-foreground)",
      labelKey: "cycle.calendar.legendSymptom",
      variant: "smallDot",
    },
    {
      hue: INTERCOURSE_HUE,
      labelKey: "cycle.calendar.legendIntercourse",
      variant: "diamond",
    },
    {
      hue: "var(--muted-foreground)",
      labelKey: "cycle.calendar.legendOtherEntries",
      variant: "ring",
    },
  ];
  return (
    <ul className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
      {items.map((it) => (
        <li
          key={it.labelKey}
          data-legend={it.labelKey}
          className="flex items-center gap-1.5"
        >
          <span
            aria-hidden="true"
            className={cn(
              it.variant === "oval" &&
                "h-2.5 w-3.5 rounded-full ring-[1.5px] ring-inset",
              // The cell markers are rounded squares, and so are their swatches;
              // round is left to the dots and rings.
              (it.variant === "fill" ||
                it.variant === "dashed" ||
                it.variant === "band") &&
                "size-3 rounded-xs",
              it.variant === "dot" && "size-2.5 rounded-full",
              it.variant === "smallDot" && "h-1 w-1 rounded-full",
              it.variant === "diamond" && "mx-0.5 size-2 rotate-45",
              it.variant === "ring" && "size-2 rounded-full border",
              it.variant === "dashed" && "border border-dashed",
              it.variant === "band" && "opacity-30",
            )}
            style={
              it.variant === "oval"
                ? ({
                    backgroundColor: it.hue,
                    opacity: 0.3,
                    "--tw-ring-color": it.hue,
                  } as React.CSSProperties)
                : it.variant === "ring" || it.variant === "dashed"
                  ? { borderColor: it.hue }
                  : { backgroundColor: it.hue }
            }
          />
          {t(it.labelKey)}
        </li>
      ))}
    </ul>
  );
}
