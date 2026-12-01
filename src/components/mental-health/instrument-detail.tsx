"use client";

/**
 * The per-questionnaire history, opened from a card's History action and
 * hosted in a `ResponsiveSheet` by the page: last score and range, the
 * change against the meaningful-change threshold, the trend chart and dated
 * history (`AssessmentHistory`), and the required attribution. Results live
 * only here, behind a deliberate tap; the card and the start of a check-in
 * never show them, so a past score cannot anchor new answers.
 */
import {
  useFormatters,
  useTranslations,
  useDisplayTimezone,
} from "@/lib/i18n/context";
import { relativeCalendarDate } from "@/lib/i18n/relative-time";
import { INSTRUMENTS } from "@/lib/mental-health/instruments";

import { AssessmentHistory } from "./assessment-history";
import type { AssessmentRow, AssessmentTrendDto, InstrumentId } from "./types";
import { AssessmentTrendNote } from "./assessment-trend-note";

export function InstrumentDetail({
  instrument,
  rows,
  trend,
}: {
  instrument: InstrumentId;
  /** ALL assessments; the pinned history filters to this instrument. */
  rows: AssessmentRow[];
  /** v1.44 — the server's change against the meaningful-change threshold. */
  trend?: AssessmentTrendDto;
}) {
  const { t } = useTranslations();
  const { date: formatDate } = useFormatters();
  // Issue #490 — day-boundary zone for the relative "today / yesterday"
  // bucket must match the zone `formatDate` renders in (mirror → Berlin).
  const displayTz = useDisplayTimezone();
  const def = INSTRUMENTS[instrument];
  const last = rows.find((r) => r.instrument === instrument);

  return (
    <div className="flex flex-col gap-4" data-slot="instrument-detail">
      {/* Last result, in the card's label/value grammar — score + band word
          on one slot, the relative day on the other. Neutral text, no tint. */}
      {last && (
        <div className="space-y-1.5 text-sm">
          <div className="text-muted-foreground flex items-baseline justify-between gap-3">
            <span className="min-w-0 flex-shrink truncate font-medium">
              {t("mentalHealth.lastResult")}
            </span>
            <span className="text-foreground text-right">
              {relativeCalendarDate(last.takenAt, t, formatDate, displayTz)}
            </span>
          </div>
          <div className="text-muted-foreground flex items-baseline justify-between gap-3">
            <span className="min-w-0 flex-shrink truncate font-medium">
              {t("mentalHealth.lastScore")}
            </span>
            <span
              className="text-foreground text-right"
              data-slot="instrument-detail-last-score"
            >
              {last.totalScore}
              {", "}
              {t(`mentalHealth.band.${last.instrument}.${last.severityBand}`)}
            </span>
          </div>
        </div>
      )}

      {trend ? <AssessmentTrendNote trend={trend} /> : null}

      <AssessmentHistory rows={rows} instrument={instrument} />

      {/* Required attribution, the same line as the check-in and result. */}
      <p className="text-muted-foreground text-xs leading-snug">
        {def.attribution}
      </p>
    </div>
  );
}
