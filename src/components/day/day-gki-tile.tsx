"use client";

import { RecordLink } from "@/components/layout/record-link";
import type { DayResponse } from "@/lib/day/contract";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import {
  GKI_COMPONENT_UNIT,
  ketoneFractionDigits,
} from "@/lib/measurements/glucose-ketone-index";

type DayGki = NonNullable<DayResponse["glucoseKetoneIndex"]>[number];

/**
 * The day's glucose-ketone index (#1367), one tile beside the value tiles.
 * Every figure is the server's: the index and the two readings it was built
 * from. A day with one fingerstick shows its index and the pair; a day with
 * several shows the latest index and how many there were, and the ketones page
 * lists each. Nothing grades the number.
 */
export function DayGkiTile({ points }: { points: readonly DayGki[] }) {
  const { t, tCount } = useTranslations();
  const fmt = useFormatters();
  const latest = points[points.length - 1];
  if (!latest) return null;
  const pair = {
    glucose: fmt.number(latest.glucoseMmol, 1),
    ketones: fmt.number(
      latest.ketonesMmol,
      ketoneFractionDigits(latest.ketonesMmol),
    ),
    unit: GKI_COMPONENT_UNIT,
  };
  return (
    <li data-slot="day-gki" className="flex min-w-0">
      <RecordLink
        href="/insights/ketones"
        data-slot="day-value-link"
        className="bg-muted/60 flex min-h-11 w-full min-w-0 flex-col rounded-lg px-3 py-2.5"
        linkClassName="hover:bg-muted focus-visible:ring-ring/50 transition-colors focus-visible:ring-[3px] focus-visible:outline-none"
      >
        <span className="text-muted-foreground truncate text-xs">
          {t("measurements.glucoseKetoneIndex")}
        </span>
        <span className="truncate text-base font-semibold tabular-nums">
          {fmt.number(latest.value, 1)}
        </span>
        {points.length > 1 ? (
          <span className="text-muted-foreground truncate text-xs tabular-nums">
            {tCount("day.gkiCount", points.length)}
          </span>
        ) : (
          <>
            {/* The tile is about 150 px of text wide: the numbers alone fit,
                the worded pair is for assistive tech. */}
            <span
              aria-hidden="true"
              className="text-muted-foreground truncate text-xs tabular-nums"
            >
              {t("day.gkiPairShort", pair)}
            </span>
            <span className="sr-only">{t("day.gkiPair", pair)}</span>
          </>
        )}
      </RecordLink>
    </li>
  );
}
