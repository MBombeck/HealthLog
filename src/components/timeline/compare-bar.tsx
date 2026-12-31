"use client";

/**
 * The bar under the chart while two stretches are compared: it takes the
 * selection bar's place, names the entry and the weeks, leads to a
 * medication's effect and gives the page back. The numbers stand in the
 * chart (`compare-overlay.tsx`); a hidden table reads them out.
 */
import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import { useTranslations } from "@/lib/i18n/context";
import type { TimelineCompareResponse } from "@/lib/day/contract";

import {
  CompareAlongside,
  CompareEffectLink,
  CompareTable,
  CompareTooFew,
  useCompareSides,
  useCompareTitle,
} from "./compare-parts";
import { sharedTooFew, type CompareTarget } from "./compare-model";
import type { SeriesValueFormat } from "./series-format";

export function CompareBar({
  target,
  compare,
  today,
  onClose,
  ...lines
}: {
  target: CompareTarget;
  compare: TimelineCompareResponse;
  today: string;
  onClose: () => void;
  seriesLabel: (key: string) => string;
  seriesColor: (key: string) => string;
  seriesFormat: SeriesValueFormat;
}) {
  const { t } = useTranslations();
  const { name, from } = useCompareTitle(target);
  const sides = useCompareSides(compare);
  // The button that opened this is gone with the bar it stood in.
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => close.current?.focus({ preventScroll: true }), []);
  return (
    <div
      className="border-border flex flex-wrap items-center gap-x-3 gap-y-2 border-t pt-3"
      role="group"
      aria-label={`${name}, ${from}`}
      data-slot="timeline-compare-bar"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <span className="text-sm font-semibold">{`${name}, ${from}`}</span>
      <CompareEffectLink target={target} compare={compare} />
      <Button
        ref={close}
        variant="outline"
        className="ml-auto"
        onClick={onClose}
        data-slot="timeline-compare-close"
      >
        {t("timeline.compare.close")}
      </Button>
      <div className="text-muted-foreground basis-full text-xs">
        {sharedTooFew(compare.values) ? (
          <CompareTooFew compare={compare} />
        ) : (
          t("timeline.compare.span", sides)
        )}
      </div>
      <CompareAlongside compare={compare} target={target} today={today} />
      <div className="sr-only">
        <CompareTable compare={compare} {...lines} />
      </div>
    </div>
  );
}
