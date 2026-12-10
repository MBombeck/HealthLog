"use client";

/**
 * Browser-side words for a treatment series: its status and its progress.
 * Literal `t()` calls, so `i18n-call-site-coverage` sees every key.
 */
import type { ScorePillTone } from "@/components/ui/score-pill";
import type { TreatmentSeriesStatus } from "@/lib/treatment-series/derive";

type Translate = (
  key: string,
  values?: Record<string, string | number>,
) => string;

export function seriesStatusText(
  t: Translate,
  status: TreatmentSeriesStatus,
): string {
  switch (status) {
    case "PLANNED":
      return t("treatmentSeries.status.planned");
    case "ACTIVE":
      return t("treatmentSeries.status.active");
    // A series past its last valid day is over like any other finished
    // course; the count beside it already says whether sessions were left.
    case "COMPLETED":
    case "EXPIRED":
      return t("treatmentSeries.status.completed");
  }
}

/**
 * Status is meaning, so it carries a tone (UI standards §3). Only a running
 * series is marked; a finished one is neutral like an ended medication or a
 * past visit, whether it ended by its count, by "End series" or by its last
 * valid day. Running out of a prescription is not a warning.
 */
export const SERIES_STATUS_TONE: Record<TreatmentSeriesStatus, ScorePillTone> =
  {
    PLANNED: "neutral",
    ACTIVE: "info",
    COMPLETED: "neutral",
    EXPIRED: "neutral",
  };

/** "3 of 6", or "3 sessions" for an open-ended series. */
export function seriesProgressText(
  t: Translate,
  done: number,
  planned: number | null,
): string {
  return planned !== null
    ? t("treatmentSeries.progress", { done, planned })
    : t("treatmentSeries.sessionsDoneCount", { count: done });
}

/** "Session 3 of 6" / "Session 3" on a visit that belongs to a series. */
export function sessionText(
  t: Translate,
  sessionNumber: number,
  planned: number | null,
): string {
  return planned !== null
    ? t("treatmentSeries.sessionOf", { number: sessionNumber, planned })
    : t("treatmentSeries.session", { number: sessionNumber });
}
