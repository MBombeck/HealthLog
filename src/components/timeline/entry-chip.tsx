"use client";

/**
 * One entry of a period as a chip: its lane's colour, its name and when,
 * and a category or a count set apart. A button where it leads somewhere.
 */
import type { TimelineItem, TimelineLaneKey } from "@/lib/day/contract";
import { resolveIntlLocale } from "@/lib/format-locale";
import { useTranslations } from "@/lib/i18n/context";

import { useItemWords } from "./item-words";
import { laneDotStyle } from "./mean-parts-line";
import { formatAtPrecision, formatDayMonth } from "./timeline-dates";

export function EntryChip({
  lane,
  item,
  tagged = true,
  onClick,
}: {
  lane: TimelineLaneKey;
  item: TimelineItem;
  /** Shows the category or count beside the name. */
  tagged?: boolean;
  onClick?: () => void;
}) {
  const { t, locale } = useTranslations();
  const words = useItemWords();
  const intl = resolveIntlLocale(locale);
  const at = (date: string) =>
    item.precision === "DAY"
      ? formatDayMonth(date, intl)
      : formatAtPrecision(date, item.precision, intl);
  const when = item.open
    ? t("timeline.selection.since", { date: at(item.start) })
    : item.end && item.end !== item.start
      ? t("timeline.selection.range", {
          from: at(item.start),
          to: at(item.end),
        })
      : at(item.start);
  const { label, sub, tag } = words(item);
  const name = [
    // Named after the disease it guards against, it would read as that disease.
    lane === "vaccinations" ? t("links.related.kind.vaccination") : null,
    label,
    sub,
  ]
    .filter(Boolean)
    .join(" ");
  const body = (
    <>
      <span
        className="size-1.5 shrink-0 rounded-full"
        style={laneDotStyle(lane)}
        aria-hidden="true"
      />
      {`${name}, ${when}`}
      {/* A life event's category and a lab day's count are a chip of their
          own inside the entry, never run on after its title. */}
      {tagged && tag ? (
        <span
          data-slot="timeline-selection-tag"
          className="border-border text-muted-foreground rounded-full border px-1.5 leading-4"
        >
          {tag}
        </span>
      ) : null}
    </>
  );
  if (!onClick) {
    return (
      <span className="bg-muted text-foreground text-2xs inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium">
        {body}
      </span>
    );
  }
  return (
    <button
      type="button"
      data-slot="timeline-selection-chip"
      data-item={item.id}
      onClick={onClick}
      className="bg-muted text-foreground text-2xs hover:bg-accent focus-visible:ring-ring/50 inline-flex min-h-11 items-center gap-1.5 rounded-full px-2.5 py-1 font-medium outline-none focus-visible:ring-2 sm:min-h-7"
    >
      {body}
    </button>
  );
}
