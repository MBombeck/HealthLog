/**
 * Export utilities — CSV, JSON, and ZIP generation.
 *
 * v1.4.25 — per-user timezone. Timestamps were emitted with
 * `.toISOString()` (UTC `Z` suffix), which Excel / LibreOffice
 * silently render in the viewer's local zone — issue #167. The
 * helpers now accept a `userTz` argument and write
 * `2026-05-11T11:05:00+02:00` instead, so the offset survives the
 * round-trip and the on-screen value is unambiguous regardless of
 * the spreadsheet's locale defaults.
 *
 * Backward compatibility: `userTz` is optional; when omitted the
 * helpers fall back to `.toISOString()` so callers that don't yet
 * thread a user context (admin tools, the backup-on-disk shape) keep
 * the old contract. Production routes always pass `userTz`.
 */
import { formatInUserTz } from "./tz/format";
import {
  reconstructSleepSessions,
  nightSleepMinutes,
  pickMainNightAndNaps,
  type SleepStageRow,
} from "./analytics/sleep-night";
import { glucoseForFile, type GlucoseUnit } from "./glucose";
import { formatReadingOrigin } from "./measurements/reading-origin";
import type { SleepStage } from "@/generated/prisma/client";
import type { ExportableRecord } from "./csv";

export { toCSV, type ExportableRecord } from "./csv";

function formatTimestamp(date: Date, userTz?: string): string {
  if (userTz) return formatInUserTz(date, userTz, "iso-with-offset");
  return date.toISOString();
}

/**
 * A reading's instant, with its milliseconds where it has any: two readings
 * of one second stay two, and a file read back finds the one it came from.
 */
function formatReadingInstant(date: Date, userTz?: string): string {
  const text = formatTimestamp(date, userTz);
  const ms = date.getUTCMilliseconds();
  if (!userTz || ms === 0) return text;
  return text.replace(
    /(?=[+-]\d{2}:\d{2}$)/,
    `.${String(ms).padStart(3, "0")}`,
  );
}

export interface ExportMeasurement {
  type: string;
  value: number;
  unit: string;
  measuredAt: Date;
  source: string;
  notes: string | null;
  glucoseContext?: string | null;
  sleepStage?: SleepStage | null;
  /** Writer tag for the per-night sleep collapse (watch vs phone). */
  deviceType?: string | null;
  /** Read only to cut sleep sessions (`sleep/session-mark.ts`); never exported. */
  externalId?: string | null;
  /** Read only for the sleep writer (two bridges); never exported. */
  ingestTokenId: string | null;
  /** A relayed reading's origin (`reading-origin.ts`), the `sourceDetail` column. */
  externalSourceVersion?: string | null;
}

/**
 * Format measurements for export.
 *
 * `userTz` (optional) — when provided, `measuredAt` is emitted as
 * ISO-8601 with the user's UTC offset (e.g. `+02:00` in Berlin in
 * May) instead of the bare `Z` suffix. See module-level docstring
 * for the rationale (issue #167).
 *
 * v1.11.5 — SLEEP_DURATION is stored one row per STAGE per night. A flat
 * export emitted a wall of per-stage minutes with no night attribution.
 * By default sleep rows are now COLLAPSED to one record per wake day (the
 * night's TIME ASLEEP, the main night alone, `nightSleepMinutes`) carrying the
 * main night's stage breakdown and the naps in `notes` so the single uniform CSV reads as one night, not
 * many stages. Pass `granularity: "raw"` to keep the per-stage rows for
 * power users. Storage is untouched either way.
 */
export function formatMeasurementsForExport(
  measurements: ExportMeasurement[],
  userTz?: string,
  opts: {
    granularity?: "night" | "raw";
    sleepTz?: string;
    /**
     * The user's persisted `sourcePriorityJson` (or null for the defaults).
     * Threaded into `reconstructSleepSessions` so the CSV's per-night sleep
     * dedup picks the SAME canonical source the UI shows on a multi-source
     * night — without it the export silently fell back to the default ladder.
     */
    sourcePriorityJson?: unknown;
    /**
     * v1.16.16 — the user's resolved glucose display unit. BLOOD_GLUCOSE is
     * stored canonical mg/dL; when this is `"mmol/L"` the export converts the
     * value (1 decimal) and emits `mmol/L` in the `unit` column, matching the
     * FHIR export (`src/lib/fhir/resources.ts`) so the CSV reads in ONE unit.
     * Defaults to `"mg/dL"` (the canonical-stored unit) → byte-identical for
     * mg/dL-preference users.
     */
    glucoseUnit?: GlucoseUnit;
  } = {},
): ExportableRecord[] {
  const granularity = opts.granularity ?? "night";
  const glucoseUnit: GlucoseUnit = opts.glucoseUnit ?? "mg/dL";
  const toRecord = (m: ExportMeasurement): ExportableRecord => {
    // BLOOD_GLUCOSE is stored mg/dL; convert to the user's display unit at
    // serialization so the value + unit column agree and match FHIR.
    const isGlucose = m.type === "BLOOD_GLUCOSE";
    return {
      type: m.type,
      value: isGlucose ? glucoseForFile(m.value, glucoseUnit) : m.value,
      unit: isGlucose ? glucoseUnit : m.unit,
      measuredAt: formatReadingInstant(m.measuredAt, userTz),
      source: m.source,
      notes: m.notes ?? "",
      glucoseContext: m.glucoseContext ?? "",
      // Last, so a parser that reads the columns by position keeps working.
      sourceDetail:
        formatReadingOrigin(m.source, m.externalSourceVersion) ?? "",
    };
  };

  if (granularity === "raw") {
    return measurements.map(toRecord);
  }

  // Split sleep stage rows out, collapse them per night, and merge back
  // in chronological order with the non-sleep rows.
  const sleepRows = measurements.filter((m) => m.type === "SLEEP_DURATION");
  if (sleepRows.length === 0) {
    return measurements.map(toRecord);
  }
  const other = measurements.filter((m) => m.type !== "SLEEP_DURATION");
  // `reconstructSleepSessions` clusters by wake-day using the user's tz;
  // fall back to UTC when no tz is threaded (admin / on-disk shape).
  const tz = opts.sleepTz ?? userTz ?? "UTC";
  const stageRows: SleepStageRow[] = sleepRows.map((m) => ({
    value: m.value,
    measuredAt: m.measuredAt,
    sleepStage: m.sleepStage ?? null,
    source: m.source as SleepStageRow["source"],
    deviceType: m.deviceType ?? null,
    externalId: m.externalId ?? null,
    ingestTokenId: m.ingestTokenId,
  }));
  const sessions = reconstructSleepSessions(
    stageRows,
    tz,
    opts.sourcePriorityJson ?? null,
  );
  const byDay = new Map<string, typeof sessions>();
  for (const s of sessions) {
    const list = byDay.get(s.night) ?? [];
    list.push(s);
    byDay.set(s.night, list);
  }
  const nightRecords: Array<{ at: Date; rec: ExportableRecord }> = [];
  for (const daySessions of byDay.values()) {
    const { main, naps } = pickMainNightAndNaps(daySessions);
    const lead = main ?? naps.at(-1);
    if (!lead) continue;
    const stageParts = main
      ? (Object.entries(main.stages) as Array<[string, number]>)
          .filter(([, mins]) => mins > 0)
          .map(([stage, mins]) => `${stage}=${Math.round(mins)}m`)
          .join(" ")
      : "";
    const napNote =
      naps.length > 0
        ? ` naps=${naps.length}(${Math.round(
            naps.reduce((sum, n) => sum + n.asleepMinutes, 0),
          )}m)`
        : "";
    const awakeningNote =
      main && main.awakenings > 0 ? ` awakenings=${main.awakenings}` : "";
    nightRecords.push({
      at: lead.end,
      rec: {
        type: "SLEEP_DURATION",
        // Headline value = the night's TIME ASLEEP in minutes, the main night
        // alone (`nightSleepMinutes`), as the list and the series read; the
        // naps are named in the note beside it.
        value: Math.round(nightSleepMinutes({ main, naps })),
        unit: "minutes",
        measuredAt: formatTimestamp(lead.end, userTz),
        source: lead.source ?? "",
        notes: `${stageParts}${napNote}${awakeningNote}`.trim(),
        glucoseContext: "",
        // A night is assembled from many rows; no single origin speaks for it.
        sourceDetail: "",
      },
    });
  }

  // Merge: keep the same descending-by-time order the route reads in.
  const merged: Array<{ at: Date; rec: ExportableRecord }> = [
    ...other.map((m) => ({ at: m.measuredAt, rec: toRecord(m) })),
    ...nightRecords,
  ];
  merged.sort((a, b) => b.at.getTime() - a.at.getTime());
  return merged.map((x) => x.rec);
}

/**
 * Format medications for export.
 */
export function formatMedicationsForExport(
  medications: Array<{
    name: string;
    dose: string;
    active: boolean;
    /** v1.39.1 (#1033) — false: kept as a record, intake not tracked. */
    trackIntake: boolean;
    /** #1371 — the person's own note, decrypted; NULL when there is none. */
    note: string | null;
    /** #1430 — the leaflet link the person saved; NULL when there is none. */
    leafletUrl: string | null;
    /** #2248: the minimum stock to keep, in doses; NULL when none is set. */
    minimumStockDoses: number | null;
    schedules: Array<{
      windowStart: string;
      windowEnd: string;
      timesOfDay: string[];
      label: string | null;
      dose: string | null;
    }>;
  }>,
): ExportableRecord[] {
  return medications.map((m) => ({
    name: m.name,
    dose: m.dose,
    active: m.active,
    trackIntake: m.trackIntake,
    schedules: m.schedules
      .map(
        (s) =>
          // Several times are named one by one: the window of such a row only
          // runs from the first to the last, and reads as one long intake.
          `${s.label ? s.label + ": " : ""}${s.timesOfDay.length > 1 ? s.timesOfDay.join(", ") : `${s.windowStart}-${s.windowEnd}`}${s.dose ? " (" + s.dose + ")" : ""}`,
      )
      .join("; "),
    note: m.note ?? "",
    leafletUrl: m.leafletUrl ?? "",
    minimumStockDoses: m.minimumStockDoses ?? "",
  }));
}

/**
 * Format intake events for export.
 *
 * `userTz` (optional) — see `formatMeasurementsForExport`.
 */
export function formatIntakeEventsForExport(
  events: Array<{
    medication: { name: string };
    scheduledFor: Date;
    takenAt: Date | null;
    skipped: boolean;
    source: string;
  }>,
  userTz?: string,
): ExportableRecord[] {
  return events.map((e) => ({
    medication: e.medication.name,
    scheduledFor: formatTimestamp(e.scheduledFor, userTz),
    takenAt: e.takenAt ? formatTimestamp(e.takenAt, userTz) : "",
    skipped: e.skipped,
    source: e.source,
  }));
}

/**
 * Format mood entries for export.
 *
 * `userTz` (optional) — see `formatMeasurementsForExport`. The
 * `date` column is a Berlin-anchored `YYYY-MM-DD` string in the
 * stored data (`MoodEntry.date`); the migration risk discussed in
 * §6.3 of the timezone proposal applies to that column specifically.
 * We do NOT rewrite the `date` column here — the read-side
 * interpretation lives where the field is consumed, not in the
 * export. Only `loggedAt` (the timestamptz) carries the user-tz
 * offset.
 */
export function formatMoodEntriesForExport(
  entries: Array<{
    date: string;
    mood: string;
    score: number;
    tags: string | null;
    /** Free-text note — exported in full so the texts are readable offline. */
    note?: string | null;
    source: string;
    moodLoggedAt: Date;
    /** The five level-A values, absent on entries written before they existed. */
    moodA1?: number | null;
    stressA2?: number | null;
    energyA3?: number | null;
    connectionA4?: number | null;
    stabilityA5?: number | null;
  }>,
  userTz?: string,
): ExportableRecord[] {
  return entries.map((e) => ({
    date: e.date,
    mood: e.mood,
    score: e.score,
    tags: e.tags ?? "",
    note: e.note ?? "",
    source: e.source,
    loggedAt: formatTimestamp(e.moodLoggedAt, userTz),
    // Appended after the existing columns rather than slotted in beside
    // `score`, because this file lands in somebody's spreadsheet and a column
    // that moves breaks every formula pointed at it. An unanswered value is an
    // empty cell, not a zero: zero is a real answer on this scale.
    a1: e.moodA1 ?? "",
    a2: e.stressA2 ?? "",
    a3: e.energyA3 ?? "",
    a4: e.connectionA4 ?? "",
    a5: e.stabilityA5 ?? "",
  }));
}
