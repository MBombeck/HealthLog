import { MEASUREMENT_SOURCE_LIST_LABEL_KEYS } from "@/lib/i18n/source-labels";
import type { useTranslations } from "@/lib/i18n/context";
import { CUMULATIVE_DAY_SUM_TYPES } from "@/lib/measurements/cumulative-day-sum";
import { MEASUREMENT_NOTES_MAX_LENGTH } from "@/lib/measurements/notes-limit";
import { formatReadingOrigin } from "@/lib/measurements/reading-origin";
import { MEASUREMENT_SOURCES } from "@/lib/measurements/sources";

type Translate = ReturnType<typeof useTranslations>["t"];

/**
 * Cumulative types whose list view collapses to one row per profile-zone day
 * with a chevron into the per-sample chunks. Mirrors the server's
 * `CUMULATIVE_DAY_SUM_TYPES`, so the route's `groupBy=day` branch and the
 * client's filter detection agree.
 */
export const CUMULATIVE_TYPES = new Set<string>(CUMULATIVE_DAY_SUM_TYPES);

// Columns that open descending when first selected. The date column reads
// newest-first by default; every other column opens ascending.
export const MEASUREMENT_DESC_COLUMNS: ReadonlySet<string> = new Set([
  "measuredAt",
]);

export interface Measurement {
  id: string;
  type: string;
  value: number;
  unit: string;
  source: string;
  /**
   * The app and device behind a relayed reading, as the relay named it
   * (`@/lib/measurements/reading-origin`). Absent on grouped rows, except a
   * sleep night: after the writer collapse a night is one writer's, so it
   * carries that writer's origin, as do its stage rows.
   */
  externalSourceVersion?: string | null;
  /**
   * How the reading came about, as its writer said (`ACTIVE`, `AUTOMATIC`,
   * `MANUAL`); absent or null when it did not say.
   */
  recordingMethod?: string | null;
  measuredAt: string;
  notes: string | null;
  /** The meal context of a blood glucose reading; null when none was given. */
  glucoseContext?: string | null;
  /**
   * Present only on collapsed daily rows (`?type=…&groupBy=day`): drives the
   * expand chevron and the drill-down read keyed by the calendar day.
   */
  dayKey?: string;
  sampleCount?: number;
  /**
   * Present only on per-night SLEEP_DURATION rows. `value` is the night's
   * time asleep in minutes; these carry the night's context so the row
   * reads as one night, not many stage values.
   */
  sleepStage?: string | null;
  napCount?: number;
  napAsleepMinutes?: number;
  awakenings?: number;
}

/** A synthetic day or night row: many raw rows behind one `dayKey`. */
export function isGroupedRow(m: Measurement): boolean {
  return m.dayKey !== undefined && m.sampleCount !== undefined;
}

/** The labels for the sleep stages shown in the drill-down. */
export function sleepStageLabel(
  stage: string | null | undefined,
  t: Translate,
): string {
  switch (stage) {
    case "DEEP":
      return t("insights.sleep.stages.deep");
    case "REM":
      return t("insights.sleep.stages.rem");
    case "CORE":
      return t("insights.sleep.stages.core");
    case "ASLEEP":
      return t("insights.sleep.stages.asleep");
    case "AWAKE":
      return t("insights.sleep.stages.awake");
    case "IN_BED":
      return t("insights.sleep.stages.inBed");
    default:
      return stage ?? "";
  }
}

export const PAGE_SIZE = 25;
// Input cap mirrors the server Zod bound. The list preview truncates at a
// shorter width so a long note does not stretch a list row.
export const MAX_COMMENT_LENGTH = MEASUREMENT_NOTES_MAX_LENGTH;
const COMMENT_PREVIEW_LENGTH = 40;

export function truncateComment(comment: string): string {
  if (comment.length <= COMMENT_PREVIEW_LENGTH) return comment;
  return `${comment.slice(0, COMMENT_PREVIEW_LENGTH - 1)}…`;
}

export function toDateTimeLocalValue(isoString: string): string {
  const date = new Date(isoString);
  const offset = date.getTimezoneOffset();
  const local = new Date(date.getTime() - offset * 60 * 1000);
  return local.toISOString().slice(0, 16);
}

/**
 * The `MeasurementSource` enum through the `measurements.source*` keys, so
 * the SCREAMING_SNAKE enum never reaches a cell or the filter. The catalogue
 * is keyed by the enum, so a provider added without its label is a type
 * error rather than a row that reads `GOOGLE_HEALTH`.
 */
export function formatMeasurementSource(source: string, t: Translate) {
  const key = MEASUREMENT_SOURCE_LIST_LABEL_KEYS[
    source as keyof typeof MEASUREMENT_SOURCE_LIST_LABEL_KEYS
  ] as string | undefined;
  // A row written by a server the client does not know yet still renders as
  // its own value rather than as a missing translation key.
  return key ? t(key) : source;
}

/**
 * The app and device behind a relayed reading ("Samsung Health · Galaxy
 * Watch6"), or null when the row names none. One reading of the column for
 * the table and the card list.
 */
export function measurementOrigin(m: Measurement): string | null {
  return formatReadingOrigin(m.source, m.externalSourceVersion);
}

/**
 * The source with the origin behind it ("Apple Health, iPhone"), or null
 * when the row names no origin. The table puts it in the source chip's
 * tooltip and the edit sheet shows it as a meta line, so a row stays one
 * line high whether or not it carries an origin.
 */
export function measurementSourceWithOrigin(
  m: Measurement,
  t: Translate,
): string | null {
  const detail = measurementOriginDetail(m, t);
  return detail ? `${formatMeasurementSource(m.source, t)}, ${detail}` : null;
}

/** The recording methods a row may name, each with its phrase. */
const RECORDING_METHOD_LABEL_KEYS: Readonly<Record<string, string>> = {
  ACTIVE: "measurements.recordingMethodActive",
  AUTOMATIC: "measurements.recordingMethodAutomatic",
  MANUAL: "measurements.recordingMethodManual",
};

/**
 * What a row says about where it came from beyond its source: the app and
 * device, and how the reading came about ("typed in by hand"). Null when it
 * says neither.
 */
export function measurementOriginDetail(
  m: Measurement,
  t: Translate,
): string | null {
  const key = m.recordingMethod
    ? RECORDING_METHOD_LABEL_KEYS[m.recordingMethod]
    : undefined;
  const parts = [measurementOrigin(m), key ? t(key) : null].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : null;
}

/** The sources the filter offers, from the shared Zod enum. */
export const MEASUREMENT_SOURCE_OPTIONS = MEASUREMENT_SOURCES;

/**
 * A date input's `YYYY-MM-DD` as the offset-bearing ISO datetime the list's
 * `from` / `to` params need: `from` at the local start of the day, `to` at
 * its local end, so a single-day range returns the whole day.
 */
export function dayBoundaryIso(
  day: string,
  boundary: "start" | "end",
): string | undefined {
  if (!day) return undefined;
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return undefined;
  const date =
    boundary === "start"
      ? new Date(y, m - 1, d, 0, 0, 0, 0)
      : new Date(y, m - 1, d, 23, 59, 59, 999);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

/**
 * Per-source badge colour: Apple Health in the pink of the iOS app's accent,
 * everything else the outline default.
 */
export function sourceBadgeClass(source: string): string {
  if (source === "APPLE_HEALTH") {
    return "border-brand-pink/50 bg-brand-pink/15 text-brand-pink";
  }
  return "";
}
