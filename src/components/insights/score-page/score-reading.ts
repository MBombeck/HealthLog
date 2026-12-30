import type { Formatters } from "@/lib/format-locale";
import { formatDurationMinutes } from "@/lib/i18n/duration";
import { measurementUnitLabel } from "@/lib/measurements/unit-label";
import type {
  ScoreDetailComponent,
  ScoreDetailId,
  ScoreDetailObserved,
} from "@/lib/insights/score-detail/types";

/**
 * The meta line of a score part: the served reading against the served
 * usual ("54 bpm, usual 58"), formatted for the reader. It formats and
 * never derives: no usual, no difference and no band is worked out here
 * (`score-detail-client-compute-guard.test.ts`). Pure; client-safe.
 */

export type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

const NBSP = " ";

/** One served value in its unit, as the reader reads it. */
function formatValue(
  value: number,
  unit: string,
  t: Translate,
  fmt: Formatters,
): string {
  switch (unit) {
    case "min":
      return formatDurationMinutes(value, t);
    case "clock": {
      const minutes = ((Math.round(value) % 1440) + 1440) % 1440;
      const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
      const mm = String(minutes % 60).padStart(2, "0");
      return fmt.wallTime(`${hh}:${mm}`);
    }
    case "sd-min":
      // A spread reads in the same duration words as every other length
      // of time on the page ("±55 Min."), never "±55 min".
      return t("insights.scorePage.spreadMinutes", {
        value: formatDurationMinutes(value, t),
      });
    case "%":
      return fmt.percent(value / 100, 0);
    case "breaths/min":
      return `${fmt.number(value, 1)}${NBSP}${measurementUnitLabel("RESPIRATORY_RATE", unit, t)}`;
    case "score":
      return fmt.integer(value);
    default:
      return `${fmt.number(value)}${NBSP}${unit}`;
  }
}

/** A health score pillar's reading, in the words its pillar uses. */
function pillarReading(
  key: string,
  observed: ScoreDetailObserved,
  t: Translate,
  fmt: Formatters,
): string {
  if (observed.label) return observed.label;
  switch (key) {
    case "ACTIVITY":
      // Decided by the exercise part: its weekly minutes, as a duration.
      if (observed.unit === "min/week") {
        return `${formatDurationMinutes(observed.value, t)}${t("charts.perWeek")}`;
      }
      // A grouped count ("6.647"); the plural still reads its number.
      return t("insights.healthScore.observedActivity", {
        value: fmt.integer(Math.round(observed.value)),
      });
    case "SLEEP":
      return t("insights.healthScore.observedSleep", {
        value: formatDurationMinutes(observed.value, t),
      });
    case "ADIPOSITY":
      return t("insights.healthScore.observedAdiposity", {
        value: fmt.number(observed.value, 2),
      });
    case "GLYCAEMIA":
      return observed.unit === "%"
        ? `HbA1c ${fmt.percent(observed.value / 100, 1)}`
        : t("insights.healthScore.fastingObserved", {
            value: fmt.number(observed.value, 1),
            unit: observed.unit,
          });
    default:
      return formatValue(observed.value, observed.unit, t, fmt);
  }
}

/** The reading, named where a bare number would not say what it is. */
function observedText(
  metric: ScoreDetailId,
  part: ScoreDetailComponent,
  observed: ScoreDetailObserved,
  t: Translate,
  fmt: Formatters,
): string {
  if (metric === "HEALTH_SCORE") {
    return pillarReading(part.key, observed, t, fmt);
  }
  const value = formatValue(observed.value, observed.unit, t, fmt);
  if (observed.unit === "score" && metric === "READINESS") {
    if (part.key === "sleep") {
      return t("insights.scorePage.sleepScoreValue", { value });
    }
    if (part.key === "mood") {
      return t("insights.scorePage.stabilityValue", { value });
    }
  }
  return value;
}

/** "54 bpm, usual 58", or the reading alone; null when the day keeps none. */
export function scorePartMeta(
  metric: ScoreDetailId,
  part: ScoreDetailComponent,
  t: Translate,
  fmt: Formatters,
): string | null {
  const observed = part.observed;
  if (!observed) return null;
  // A part that is itself a 0 to 100 score reads the same as its own points.
  if (
    !part.usual &&
    observed.unit === "score" &&
    observed.value === part.value
  ) {
    return null;
  }
  const reading = observedText(metric, part, observed, t, fmt);
  if (!part.usual) return reading;
  const usual =
    observed.unit === "breaths/min"
      ? fmt.number(part.usual.value, 1)
      : observed.unit === "bpm" ||
          observed.unit === "ms" ||
          observed.unit === "TRIMP"
        ? fmt.number(part.usual.value)
        : formatValue(part.usual.value, observed.unit, t, fmt);
  return t("insights.scorePage.againstUsual", { reading, usual });
}
