"use client";

/**
 * What the chart's bar and the phone's sheet both say about a comparison:
 * the table of averages, what else happened in the same weeks, and the way
 * to a medication's effect.
 */
import Link from "next/link";

import { InlineAction } from "@/components/ui/inline-action";
import { useOpenHref } from "@/hooks/use-open-href";
import type { TimelineCompareResponse } from "@/lib/day/contract";
import { resolveIntlLocale } from "@/lib/format-locale";
import { useTranslations } from "@/lib/i18n/context";
import { recordHref } from "@/lib/links/hrefs";

import {
  compareAlongside,
  compareName,
  isTold,
  sharedTooFew,
  sideDays,
  toldTexts,
  type CompareTarget,
} from "./compare-model";
import { EntryChip } from "./entry-chip";
import { useItemWords } from "./item-words";
import type { SeriesValueFormat } from "./series-format";
import { formatDayMonth, formatDayMonthYearLong } from "./timeline-dates";

/** "Metoprolol 50 mg" and "from 16 November 2026". */
export function useCompareTitle(target: CompareTarget): {
  name: string;
  from: string;
} {
  const { t, locale } = useTranslations();
  const words = useItemWords();
  return {
    name: compareName(words(target.item)),
    from: t("timeline.compare.from", {
      date: formatDayMonthYearLong(
        target.item.start,
        resolveIntlLocale(locale),
      ),
    }),
  };
}

/** The heads of the two sides; the second says when it stops early. */
export function useCompareSides(compare: TimelineCompareResponse): {
  before: string;
  after: string;
} {
  const { t, locale } = useTranslations();
  return {
    before: t("timeline.compare.before"),
    after: compare.after.complete
      ? t("timeline.compare.after")
      : t("timeline.compare.afterUntil", {
          date: formatDayMonth(compare.after.to, resolveIntlLocale(locale)),
        }),
  };
}

/** The way to the medication's effect page; nothing without one. */
export function CompareEffectLink({
  target,
  compare,
}: {
  target: CompareTarget;
  compare: TimelineCompareResponse;
}) {
  const { t } = useTranslations();
  const openHref = useOpenHref();
  const id = target.item.group ?? target.item.id;
  const href =
    target.lane === "medications" && compare.effectMedicationIds.includes(id)
      ? openHref(recordHref("medicationEffect", id))
      : null;
  if (!href) return null;
  return (
    <InlineAction asChild>
      <Link href={href} data-slot="timeline-compare-effect">
        {t("medications.efficacy.insights.link")}
      </Link>
    </InlineAction>
  );
}

/** The other entries of the same weeks, named so nobody has to guess. */
export function CompareAlongside({
  compare,
  target,
  today,
}: {
  compare: TimelineCompareResponse;
  target: CompareTarget;
  today: string;
}) {
  const { t } = useTranslations();
  const entries = compareAlongside(compare, target, today);
  if (entries.length === 0) return null;
  return (
    <div
      className="flex basis-full flex-wrap items-center gap-x-3 gap-y-2"
      data-slot="timeline-compare-alongside"
    >
      <span className="text-muted-foreground text-xs">
        {t("timeline.compare.alongside")}
      </span>
      {entries.map(({ lane, item }) => (
        <EntryChip
          key={`${lane}-${item.id}`}
          lane={lane}
          item={item}
          tagged={false}
        />
      ))}
    </div>
  );
}

/** Why there is no average, where no value has one. */
export function CompareTooFew({
  compare,
}: {
  compare: TimelineCompareResponse;
}) {
  const { t, locale } = useTranslations();
  const sides = useCompareSides(compare);
  const shared = sharedTooFew(compare.values);
  if (!shared) return null;
  const { complete, to } = compare.after;
  const { days } = shared;
  let reason: string;
  if (!days) {
    const plain = t("timeline.compare.tooFewAll");
    reason = complete ? plain : `${plain} (${sides.after})`;
  } else if (complete) {
    reason = t("timeline.compare.tooFew", days);
  } else {
    reason = t("timeline.compare.tooFewUntil", {
      ...days,
      date: formatDayMonth(to, resolveIntlLocale(locale)),
    });
  }
  return (
    <p className="text-foreground text-sm" data-slot="timeline-compare-too-few">
      {reason}
    </p>
  );
}

/**
 * Each value with both averages and the difference. The days behind an
 * average are named only where some are missing.
 */
export function CompareTable({
  compare,
  seriesLabel,
  seriesColor,
  seriesFormat,
}: {
  compare: TimelineCompareResponse;
  seriesLabel: (key: string) => string;
  seriesColor: (key: string) => string;
  seriesFormat: SeriesValueFormat;
}) {
  const { t } = useTranslations();
  const sides = useCompareSides(compare);
  const total = sideDays(compare);
  const same = t("timeline.compare.same");
  if (sharedTooFew(compare.values)) return null;
  return (
    <table className="w-full text-sm" data-slot="timeline-compare-table">
      <thead>
        <tr className="text-muted-foreground text-left text-xs">
          <th scope="col" className="pb-2 font-medium">
            {t("timeline.compare.average")}
          </th>
          <th scope="col" className="pb-2 pl-3 text-right font-medium">
            {sides.before}
          </th>
          <th scope="col" className="pb-2 pl-3 text-right font-medium">
            {sides.after}
          </th>
        </tr>
      </thead>
      <tbody>
        {compare.values.map((value) => {
          const told = isTold(value)
            ? toldTexts(value, seriesFormat, same)
            : null;
          return (
            <tr
              key={value.key}
              className="border-border border-t align-top"
              data-series={value.key}
            >
              <th
                scope="row"
                colSpan={told ? 1 : 3}
                className="py-2.5 text-left font-medium"
              >
                <span className="inline-flex items-center gap-2">
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ background: seriesColor(value.key) }}
                    aria-hidden="true"
                  />
                  {seriesLabel(value.key)}
                </span>
                <span
                  className="text-muted-foreground block pl-4 text-xs font-normal tabular-nums"
                  data-slot={
                    told
                      ? "timeline-compare-difference"
                      : "timeline-compare-too-few"
                  }
                >
                  {told
                    ? told.difference
                    : t("timeline.compare.tooFew", {
                        before: value.before.days,
                        after: value.after.days,
                      })}
                </span>
              </th>
              {told &&
                (["before", "after"] as const).map((side) => (
                  <td
                    key={side}
                    className="py-2.5 pl-3 text-right tabular-nums"
                  >
                    {[told[side], told.unit].filter(Boolean).join(" ")}
                    {value[side].days < total[side] && (
                      <span className="text-muted-foreground block text-xs">
                        {t("timeline.compare.daysOf", {
                          days: value[side].days,
                          total: total[side],
                        })}
                      </span>
                    )}
                  </td>
                ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
