"use client";

/**
 * The small arrow beside a line's last value: the value really rose or fell
 * over the span shown. Neutral ink, the shape alone carries the meaning, and
 * a screen reader hears it in words. Without a real change there is none.
 */
import { ArrowDown, ArrowUp } from "lucide-react";

import type { TimelineDirection } from "@/lib/day/contract";
import { useTranslations } from "@/lib/i18n/context";

export const DIRECTION_ICON: Record<TimelineDirection, typeof ArrowUp> = {
  up: ArrowUp,
  down: ArrowDown,
};

export const DIRECTION_LABEL_KEY: Record<TimelineDirection, string> = {
  up: "timeline.direction.up",
  down: "timeline.direction.down",
};

export function DirectionSign({ direction }: { direction: TimelineDirection }) {
  const { t } = useTranslations();
  const Icon = DIRECTION_ICON[direction];
  return (
    <span
      className="text-foreground inline-flex shrink-0"
      data-slot="timeline-direction"
      data-direction={direction}
    >
      <Icon className="size-3.5" aria-hidden="true" />
      <span className="sr-only">{`, ${t(DIRECTION_LABEL_KEY[direction])}`}</span>
    </span>
  );
}

/** What the arrow means, in the legend. */
export function DirectionNote() {
  const { t } = useTranslations();
  return (
    <span
      className="inline-flex items-center gap-1.5"
      data-slot="timeline-legend-direction"
    >
      <span className="text-foreground inline-flex" aria-hidden="true">
        <ArrowUp className="size-3.5" />
        <ArrowDown className="size-3.5" />
      </span>
      {t("timeline.direction.legend")}
    </span>
  );
}
