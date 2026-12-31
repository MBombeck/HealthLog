"use client";

import {
  useDisplayTimezone,
  useFormatters,
  useTranslations,
} from "@/lib/i18n/context";
import { formatUpdatedLabel } from "@/lib/i18n/relative-time";

/**
 * When a written text was last renewed: one quiet line under it, at the
 * trailing edge, with no rule above. The one spelling for the briefing, the
 * assessment cards and the period review.
 *
 * The day boundary is taken in the zone the clock is rendered in, so "today"
 * and the time never disagree.
 */
export function UpdatedStamp({ at }: { at: string }) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const displayTz = useDisplayTimezone();
  return (
    <p
      data-slot="updated-stamp"
      className="text-muted-foreground text-right text-xs"
    >
      {formatUpdatedLabel(at, t, fmt.dateShort, fmt.time, displayTz)}
    </p>
  );
}
