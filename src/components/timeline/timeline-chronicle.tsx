"use client";

/**
 * The timeline on a phone (v1.42, #613): an "Ongoing" block that folds away,
 * then the chronicle, newest first, with the bucket means beside the month
 * headers (a quarter named once, at its newest month, with its span), thin
 * rails beside the rows an episode or a course spans, and empty stretches
 * named rather than skipped. Built from `chronicle-model.ts`.
 *
 * A lab day's row lists the chosen lab lines' readings of that day under its
 * names, each as measured (#1299); its report is a step further, in the day.
 *
 * A dated row opens its day (the same `?day=` layer the chart hands off to);
 * a life event opens its edit sheet instead, because the event is the
 * person's own entry and that is where it is changed.
 */
import { useState } from "react";
import { ArrowLeftRight, ChevronDown, Flag, Sparkles } from "lucide-react";

import { DAY_NOTABLE_KEY } from "@/components/day/label-keys";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { DayNotableKind, TimelineResponse } from "@/lib/day/contract";
import { resolveIntlLocale } from "@/lib/format-locale";
import { useTranslations } from "@/lib/i18n/context";
import { metricName } from "@/lib/measurements/type-label-keys";
import { cn } from "@/lib/utils";

import {
  RAIL_LANES,
  buildChronicle,
  standingChips,
  type ChronicleEntry,
  type ChronicleGrouping,
  type ChronicleRails,
} from "./chronicle-model";
import { compareName, isComparable, type CompareTarget } from "./compare-model";
import { useItemWords } from "./item-words";
import { ChronicleLabReadings } from "./lab-lines";
import { TIMELINE_CHRONICLE_NOTABLE_KEY } from "./label-keys";
import {
  formatAtPrecision,
  formatDayMonth,
  formatMonthLong,
  formatMonthYear,
} from "./timeline-dates";
import { KIND_ICON } from "./lane-icons";
import { LANE_COLOR } from "./timeline-geometry";
import { MEAN_PARTS_ROW, MeanPartsLine, laneDotStyle } from "./mean-parts-line";
import { bucketText } from "./timeline-tables";
import {
  chronicleMeans,
  meanParts,
  type SeriesValueFormat,
} from "./series-format";

const RAIL_X: Record<(typeof RAIL_LANES)[number], number> = {
  illness: 6,
  medications: 13,
};

function Rails({ rails }: { rails: ChronicleRails }) {
  // One positioned layer over the row, so the rails never take a grid cell.
  return (
    <span className="pointer-events-none absolute inset-0" aria-hidden="true">
      {RAIL_LANES.map((lane) => {
        const mode = rails[lane];
        if (!mode) return null;
        const color = LANE_COLOR[lane];
        const span =
          mode === "full"
            ? { top: 0, bottom: 0 }
            : mode === "start"
              ? { top: 0, bottom: "50%" }
              : mode === "end"
                ? { top: "50%", bottom: 0 }
                : null;
        return (
          <span key={lane}>
            {span && (
              <span
                className="absolute w-[3px] rounded-sm"
                style={{
                  left: RAIL_X[lane],
                  ...span,
                  background: color,
                  opacity: 0.8,
                }}
              />
            )}
            {mode !== "full" && (
              <span
                className="absolute size-[7px] rounded-full"
                style={{
                  left: RAIL_X[lane] - 2,
                  top: "calc(50% - 3.5px)",
                  background: color,
                }}
              />
            )}
          </span>
        );
      })}
    </span>
  );
}

/** Names a notable row prints before it counts the rest (an import's day). */
const NAMED_MEASURES = 3;

/** "Weight: Highest value in a long while", as the day names its own. */
function notableTitle(
  kind: DayNotableKind,
  measures: readonly string[],
  t: (key: string) => string,
): string {
  if (measures.length === 0) return t(TIMELINE_CHRONICLE_NOTABLE_KEY[kind]);
  const names = measures
    .slice(0, NAMED_MEASURES)
    .map((measure) => metricName(measure, t).short)
    .join(", ");
  const rest = measures.length - NAMED_MEASURES;
  const text =
    kind === "firstValue"
      ? t(DAY_NOTABLE_KEY.firstValue)
      : t(TIMELINE_CHRONICLE_NOTABLE_KEY[kind]);
  return `${names}${rest > 0 ? ` +${rest}` : ""}: ${text}`;
}

/** A chronicle row's title and the muted line under it. */
function entryText(
  entry: ChronicleEntry,
  {
    t,
    tCount,
    words,
  }: {
    t: ReturnType<typeof useTranslations>["t"];
    tCount: ReturnType<typeof useTranslations>["tCount"];
    words: ReturnType<typeof useItemWords>;
  },
): {
  title: string;
  meta: string | null;
} {
  // The row opens its day; a line saying so under every notable row repeated
  // itself down the whole list.
  if (entry.kind === "notable") {
    return {
      title: notableTitle(entry.notable, entry.measures, t),
      meta: null,
    };
  }
  const { item, role } = entry;
  const { label, sub, tag } = words(item);
  if (role === "end") {
    // A pause that ends is the medication taken up again, not ended.
    return {
      title:
        item.kind === "pause"
          ? t("day.event.resumed", { label: item.label })
          : t("timeline.chronicle.ended", { label }),
      meta: entry.days
        ? tCount("timeline.chronicle.afterDays", entry.days)
        : null,
    };
  }
  // A life event's category sits on the muted line under its title.
  const meta = [
    sub ?? tag ?? null,
    item.startKnown ? null : t("timeline.startUnknown"),
  ]
    .filter(Boolean)
    .join(", ");
  return { title: label, meta: meta || null };
}

/**
 * The means ride on the month headers, each bucket on the newest month it
 * overlaps; the year view lists none.
 */
function headerMeans(
  timeline: TimelineResponse,
  grouping: ChronicleGrouping,
  rows: ReturnType<typeof buildChronicle>,
): ReturnType<typeof chronicleMeans> {
  if (grouping !== "month") return new Map();
  return chronicleMeans(
    timeline.series,
    timeline.bucket,
    rows.flatMap((r) => (r.type === "header" ? [r.group] : [])),
  );
}

/** What runs without a start that matters, once above the list. */
function StandingBlock({ timeline }: { timeline: TimelineResponse }) {
  const { t, tCount } = useTranslations();
  const words = useItemWords();
  const [standingOpen, setStandingOpen] = useState(true);
  const chips = standingChips(timeline, (item) => words(item).label);
  if (chips.length === 0) return null;
  return (
    <Card density="compact" data-slot="timeline-standing">
      <button
        type="button"
        aria-expanded={standingOpen}
        aria-controls="timeline-standing-chips"
        onClick={() => setStandingOpen((v) => !v)}
        className="focus-visible:ring-ring/50 flex min-h-11 items-center justify-between rounded-md px-4 text-left outline-none focus-visible:ring-2"
      >
        <span className="text-muted-foreground text-xs font-medium">
          {t("timeline.standing")}
        </span>
        <ChevronDown
          className={cn(
            "text-muted-foreground size-4 motion-safe:transition-transform",
            standingOpen && "rotate-180",
          )}
          aria-hidden="true"
        />
      </button>
      {standingOpen && (
        <ul
          id="timeline-standing-chips"
          className="flex flex-wrap gap-1.5 px-4"
        >
          {chips.map((chip) => (
            <li
              key={`${chip.lane}-${chip.id}`}
              className="bg-muted text-foreground text-2xs inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium"
            >
              <span
                className="size-1.5 shrink-0 rounded-full"
                style={laneDotStyle(chip.lane)}
                aria-hidden="true"
              />
              {chip.count > 1
                ? tCount("timeline.standingAllergies", chip.count)
                : chip.label}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Opens the comparison for the entry a row names, at the row's end. */
function CompareRowButton({
  name,
  onClick,
}: {
  name: string;
  onClick: () => void;
}) {
  const { t } = useTranslations();
  return (
    <Button
      variant="ghost"
      size="icon-lg"
      className="text-muted-foreground shrink-0 justify-end"
      aria-label={t("timeline.compare.openFor", { name })}
      onClick={onClick}
      data-slot="timeline-compare-open"
    >
      <ArrowLeftRight className="size-4" aria-hidden="true" />
    </Button>
  );
}

export function TimelineChronicle({
  timeline,
  today,
  grouping,
  selected,
  seriesColor,
  seriesLabel,
  seriesFormat,
  onOpenDay,
  onEditLifeEvent,
  onCompare,
}: {
  timeline: TimelineResponse;
  today: string;
  grouping: ChronicleGrouping;
  selected: string | null;
  /** The colour of each value line, as on the chart (`series-colors.ts`). */
  seriesColor: (key: string) => string;
  /** The name of a value line, for the ones the person named. */
  seriesLabel: (key: string) => string;
  /** How a value reads (`useSeriesValueFormat`). */
  seriesFormat: SeriesValueFormat;
  onOpenDay: (date: string) => void;
  onEditLifeEvent: ((id: string) => void) | null;
  /** Opens the comparison before and after an entry. */
  onCompare: (target: CompareTarget) => void;
}) {
  const { t, tCount, locale } = useTranslations();
  const words = useItemWords();
  const intl = resolveIntlLocale(locale);
  const rows = buildChronicle(timeline, today, grouping);
  const means = headerMeans(timeline, grouping, rows);

  const groupLabel = (group: string) =>
    grouping === "month" ? formatMonthYear(group, intl) : group.slice(0, 4);
  const gapLabel = (from: string, to: string) => {
    if (from === to)
      return t("timeline.chronicle.emptySingle", { period: groupLabel(from) });
    const sameYear = from.slice(0, 4) === to.slice(0, 4);
    const fromText =
      grouping === "month" && sameYear
        ? formatMonthLong(from, intl)
        : groupLabel(from);
    return t("timeline.chronicle.empty", {
      from: fromText,
      to: groupLabel(to),
    });
  };

  return (
    <div className="space-y-4" data-slot="timeline-chronicle">
      <StandingBlock timeline={timeline} />

      <ol className="relative" aria-label={t("timeline.table.caption")}>
        {rows.map((row) => {
          if (row.type === "gap") {
            return (
              <li
                key={`gap-${row.from}`}
                data-slot="timeline-chronicle-gap"
                className="relative pt-2 pl-6"
              >
                <Rails rails={row.rails} />
                <p className="text-muted-foreground border-border rounded-lg border border-dashed px-3 py-2.5 text-xs">
                  {gapLabel(row.from, row.to)}
                </p>
              </li>
            );
          }
          if (row.type === "header") {
            const bucketMeans = means.get(row.group);
            const parts = bucketMeans
              ? meanParts(bucketMeans.values, seriesFormat, seriesLabel)
              : [];
            return (
              <li
                key={`h-${row.group}`}
                className="relative flex items-baseline justify-between gap-3 pt-4 pb-1.5 pl-6"
                data-slot="timeline-chronicle-month"
                data-group={row.group}
              >
                <Rails rails={row.rails} />
                <h3 className="shrink-0 text-sm font-semibold whitespace-nowrap">
                  {groupLabel(row.group)}
                </h3>
                {bucketMeans && parts.length > 0 && (
                  <span
                    className={cn(MEAN_PARTS_ROW, "min-w-0 justify-end")}
                    data-slot="timeline-chronicle-means"
                    data-bucket={bucketMeans.start}
                  >
                    {timeline.bucket === "month"
                      ? null
                      : `${bucketText(bucketMeans.start, timeline.bucket, intl, t)}: `}
                    <MeanPartsLine parts={parts} seriesColor={seriesColor} />
                  </span>
                )}
              </li>
            );
          }
          const { entry } = row;
          const { title, meta } = entryText(entry, { t, tCount, words });
          const Icon =
            entry.kind === "notable"
              ? Sparkles
              : (KIND_ICON[entry.item.kind] ?? Flag);
          const precision =
            entry.kind === "item" ? entry.item.precision : "DAY";
          const dateText =
            precision === "DAY"
              ? formatDayMonth(entry.date, intl)
              : formatAtPrecision(entry.date, precision, intl);
          const isLifeEvent =
            entry.kind === "item" && entry.item.kind === "lifeEvent";
          const action =
            isLifeEvent && onEditLifeEvent && entry.kind === "item"
              ? () => onEditLifeEvent(entry.item.id)
              : precision === "DAY"
                ? () => onOpenDay(entry.date)
                : null;
          const highlighted = selected === entry.date;
          const body = (
            <>
              <Rails rails={row.rails} />
              <span className="text-muted-foreground text-xs leading-5 whitespace-nowrap tabular-nums">
                {dateText}
              </span>
              {/* Every entry of a kind carries its lane's colour, as on the
                  chart: a medication is the medication colour wherever it
                  is listed, never the colour of a rail passing beside it. */}
              <Icon
                className="text-muted-foreground mt-0.5 size-4"
                style={
                  entry.kind === "item"
                    ? { color: LANE_COLOR[entry.lane] }
                    : undefined
                }
                data-lane={entry.kind === "item" ? entry.lane : undefined}
                aria-hidden="true"
              />
              <span className="min-w-0">
                <span
                  className={cn(
                    "block text-sm leading-5",
                    entry.kind === "notable" ? "font-normal" : "font-medium",
                  )}
                >
                  {title}
                </span>
                {meta && (
                  <span className="text-muted-foreground mt-0.5 block text-xs">
                    {meta}
                  </span>
                )}
                <ChronicleLabReadings
                  entry={entry}
                  labSeries={timeline.labSeries}
                  seriesColor={seriesColor}
                  className={cn(MEAN_PARTS_ROW, "mt-1")}
                />
              </span>
            </>
          );
          const rowClass = cn(
            "relative grid w-full grid-cols-[3.25rem_1rem_1fr] items-start gap-x-2.5 rounded-lg py-2.5 pr-3 pl-6 text-left",
            highlighted && "bg-muted",
          );
          const key =
            entry.kind === "item"
              ? `${entry.item.id}-${entry.role}`
              : `notable-${entry.date}-${entry.notable}`;
          return (
            <li
              key={key}
              className="flex items-center"
              data-slot="timeline-chronicle-row"
              data-date={entry.date}
            >
              {action ? (
                <button
                  type="button"
                  onClick={action}
                  className={cn(
                    rowClass,
                    "hover:bg-accent focus-visible:ring-ring/50 min-h-11 outline-none focus-visible:ring-2",
                  )}
                >
                  {body}
                </button>
              ) : (
                <div className={rowClass}>{body}</div>
              )}
              {entry.kind === "item" &&
                entry.role !== "end" &&
                isComparable(timeline.lanes, entry, today) && (
                  <CompareRowButton
                    name={compareName(words(entry.item))}
                    onClick={() => onCompare(entry)}
                  />
                )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
