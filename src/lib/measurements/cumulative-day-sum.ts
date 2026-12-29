/**
 * v1.4.36 — Pure day-bucket sum picker for cumulative metrics.
 *
 * SLEEP_DURATION already runs this shape inline in
 * `src/app/api/analytics/route.ts` lines 198-225: pick a single
 * source per day (source-priority + device-type) then sum the
 * day's slices into one datapoint per day. The dashboard tile
 * surfaces the resulting `latest` as "X minutes asleep".
 *
 * Steps / active energy / walking distance / flights climbed /
 * time-in-daylight share the same physical shape — every iOS
 * HealthKit ingest writes minute-level slices that the dashboard
 * tile was rendering as the *latest slice* instead of the *day's
 * total*. The maintainer reported "Steps tile shows last-measurement-not-day-sum".
 *
 * This helper extracts the per-day-sum reduction so the route can
 * call it for every cumulative metric without copy-pasting the
 * SLEEP_DURATION branch. The source-priority pick stays in the
 * caller (it already imports `pickCanonicalSourceRows`); this
 * helper only handles the bucket-and-sum once that picker has
 * narrowed each day to its canonical source.
 */

export interface CumulativeRow {
  measuredAt: Date;
  value: number;
}

export interface DaySumPoint {
  day: string;
  date: Date;
  value: number;
}

/**
 * Bucket `rows` by `dayKey(measuredAt, row)` and sum each bucket's `value`.
 * The returned points are sorted ascending by date, with each
 * bucket's `date` set to the latest `measuredAt` seen in that
 * bucket (matches the SLEEP_DURATION branch's contract).
 *
 * Empty input returns an empty array.
 */
export function pickCumulativeDaySum<T extends CumulativeRow>(
  rows: readonly T[],
  dayKey: (d: Date, row: T) => string,
): DaySumPoint[] {
  if (rows.length === 0) return [];

  const byDay = new Map<string, { total: number; date: Date }>();
  for (const row of rows) {
    const key = dayKey(row.measuredAt, row);
    const slot = byDay.get(key) ?? { total: 0, date: row.measuredAt };
    slot.total += row.value;
    if (row.measuredAt > slot.date) slot.date = row.measuredAt;
    byDay.set(key, slot);
  }

  const out: DaySumPoint[] = Array.from(byDay, ([day, s]) => ({
    day,
    date: s.date,
    value: s.total,
  }));
  out.sort((a, b) => a.date.getTime() - b.date.getTime());
  return out;
}

import type {
  MeasurementSource,
  MeasurementType,
} from "@/generated/prisma/client";
import type { SourcePriorityMetricKey } from "@/lib/validations/source-priority";
import { CUMULATIVE_HK_TYPES } from "./apple-health-mapping";
import { userDayKey } from "@/lib/tz/format";

/**
 * v1.4.36 v1.4.37 — Canonical list of cumulative metric
 * types whose dashboard tile should read the *day's sum* and not the
 * latest slice.
 *
 * The set lives in `apple-health-mapping.ts` as `CUMULATIVE_HK_TYPES`
 * (used by the measurements route + nightly drain + chart). This
 * array is the same membership in stable alphabetical order so
 * downstream consumers (analytics route, exports) can iterate
 * deterministically. The reconcile pass collapses the previously
 * duplicated literal to a single derivation so adding a sixth type
 * in `apple-health-mapping.ts` automatically flows through every
 * cumulative-day-sum consumer.
 *
 * Note: SLEEP_DURATION is also cumulative but the route handles
 * it inline because the picker is the canonical sleep source ladder
 * ("sleep" metricKey vs "default"). Once Apple-Health passthrough
 * lands and the sleep ladder needs the same shared treatment it can
 * fold into `CUMULATIVE_HK_TYPES`.
 */
export const CUMULATIVE_DAY_SUM_TYPES = Array.from(
  CUMULATIVE_HK_TYPES,
).sort() as readonly MeasurementType[];

export type CumulativeDaySumType = (typeof CUMULATIVE_DAY_SUM_TYPES)[number];

export function isCumulativeDaySumType(
  type: string,
): type is CumulativeDaySumType {
  return (CUMULATIVE_DAY_SUM_TYPES as readonly string[]).includes(type);
}

/**
 * v1.4.36 v1.4.37 — cumulative MeasurementType →
 * SourcePriorityMetricKey lookup for `pickCanonicalSourceRows`.
 *
 * Returns `null` for types without a dedicated priority ladder
 * (e.g. TIME_IN_DAYLIGHT, which lacks a clinical-grade competitor
 * to Apple Health for daylight minutes today). The picker treats a
 * `null` ladder as the "no priority — pass through every row"
 * branch, so the bucket-and-sum runs over every source.
 *
 * Hoisted out of `src/app/api/analytics/route.ts` so adding a new
 * cumulative metric is a single-line edit here rather than a
 * route-level switch that drifts from the `SourcePriorityMetricKey`
 * enum + `CUMULATIVE_HK_TYPES` set. A parity test pins the contract:
 * every member of `CUMULATIVE_HK_TYPES` either resolves to a real
 * `SourcePriorityMetricKey` or is explicitly mapped to `null`.
 */
export function cumulativeMetricKey(
  type: MeasurementType,
): SourcePriorityMetricKey | null {
  switch (type) {
    case "ACTIVITY_STEPS":
      return "steps";
    case "ACTIVE_ENERGY_BURNED":
    // Resting energy rides the active-energy ladder: Garmin and Apple Health
    // both write a day total for it, and Garmin Connect copies its own into
    // Apple Health, so without a ladder a day read added the two. One ladder
    // also keeps a day's resting and active energy from the same source.
    case "BASAL_ENERGY_BURNED":
      return "activeEnergy";
    case "WALKING_RUNNING_DISTANCE":
      return "walkingRunningDistance";
    case "FLIGHTS_CLIMBED":
      return "flightsClimbed";
    default:
      return null;
  }
}

/**
 * v1.11.1 — full MeasurementType → SourcePriorityMetricKey map for the
 * source-aware rollup collapse. A superset of `cumulativeMetricKey`: it adds
 * the overlapping NON-cumulative vitals (spot / daily readings that two or
 * more sources realistically report for the same day) so the rollup read path
 * can resolve the canonical source through the same ladder the raw-row picker
 * uses. Cumulative types fall through to `cumulativeMetricKey`. Returns null
 * for single-source types (no competing source today → source-blind grouping
 * is already correct) and for types without a ladder — the collapse treats a
 * null key as "no priority, keep one row deterministically".
 */
export function metricKeyForType(
  type: MeasurementType,
): SourcePriorityMetricKey | null {
  switch (type) {
    case "RESTING_HEART_RATE":
      return "restingHeartRate";
    case "HEART_RATE_VARIABILITY":
      return "hrv";
    // v1.42 (#1110) — RMSSD has its own ladder: WHOOP, Oura, Polar and,
    // since iOS 27, Apple Health all write it, so one day can hold it from
    // two sources.
    case "HRV_RMSSD":
      return "hrvRmssd";
    case "RESPIRATORY_RATE":
      return "respiratoryRate";
    case "OXYGEN_SATURATION":
      return "spo2";
    case "BODY_TEMPERATURE":
      return "bodyTemperature";
    case "SKIN_TEMPERATURE":
      return "skinTemperature";
    case "WEIGHT":
      return "weight";
    case "BODY_FAT":
      return "bodyFat";
    case "BLOOD_PRESSURE_SYS":
    case "BLOOD_PRESSURE_DIA":
      return "bloodPressure";
    case "PULSE":
      return "pulse";
    case "VO2_MAX":
      return "vo2Max";
    case "RECOVERY_SCORE":
      return "recovery";
    case "STRESS_SCORE":
      // v1.18.10 — ladder the COMPUTED-vs-device stress producer so the
      // rollup source collapse is deterministic the instant a second producer
      // (Oura `daily_stress`) is enabled, rather than falling to the
      // alphabetical rank-90 tiebreak in `collapseRollupRowsBySource`.
      return "stress";
    case "SLEEP_DURATION":
      return "sleep";
    case "BODY_BATTERY":
      return "bodyBattery";
    case "STRESS_LEVEL":
      return "stressLevel";
    case "TRAINING_READINESS":
      return "trainingReadiness";
    case "ACUTE_TRAINING_LOAD":
      return "acuteTrainingLoad";
    case "PAP_USAGE":
    case "PAP_AHI":
    case "PAP_LEAK":
    case "PAP_PRESSURE":
      return "sleepApnea";
    default:
      return cumulativeMetricKey(type);
  }
}

// ─── one EXTERNAL writer per hour ────────────────────────────

const HOUR_MS = 3_600_000;

/** The fields the in-memory pick reads. */
/**
 * A whole-day total's external id, `stats:<type>:<YYYY-MM-DD>`; an hourly
 * aggregate (`...:<YYYY-MM-DD>T<HH>`) does not match. The SQL twin is in
 * `oneExternalWriterPerHourSql`.
 */
export const DAY_TOTAL_ID_RE = /^stats:.+:(\d{4}-\d{2}-\d{2})$/;

/** The fields the in-memory pick reads. */
export interface ExternalWriterRow {
  /** Absent on rows of a one-type read; `untypedIsSummed` decides then. */
  type?: MeasurementType | null;
  source: MeasurementSource;
  /** Required, so a reader cannot forget to select it. */
  ingestTokenId: string | null;
  /** Required too: a whole-day total competes per day, not per hour. */
  externalId: string | null;
  /** The reading's own zone, when it carries one; the local day follows it. */
  timeZone?: string | null;
  measuredAt: Date;
  /** A row without a value adds nothing to its token's total. */
  value?: number | null;
}

/**
 * The in-memory twin of `oneExternalWriterPerHourSql`
 * (`src/lib/analytics/source-rank-sql.ts`, which holds the rule, #1940): per
 * UTC hour of a summed type, drops the readings of every `EXTERNAL` token but
 * the one with the larger total in that hour (then the smaller token id), so
 * a bridge that double-reports is dropped while a handover day keeps both
 * halves. On a local day where a token sends a whole-day total (the day its
 * external id names), the day is decided at day level instead: each day-total token against the hourly
 * tokens together (their hour winners summed), the larger wins, a tie goes
 * to the day total. Order of the kept rows is preserved.
 * `pickCanonicalSourceRows` runs this first, so every reader that picks a
 * source per day gets it.
 */
export function keepOneExternalWriterPerHour<T extends ExternalWriterRow>(
  rows: readonly T[],
  /** The reader's local day of a reading without its own zone. */
  dayKey: (d: Date, row: T) => string,
  untypedIsSummed = false,
): T[] {
  const inPlay = (r: T): boolean =>
    r.source === "EXTERNAL" &&
    r.ingestTokenId != null &&
    (r.type ? CUMULATIVE_HK_TYPES.has(r.type) : untypedIsSummed);
  // The local day: a day total's named date, else the reading's own zone,
  // else the account's (the SQL twin's rule).
  const dayOf = (r: T) => {
    const named = r.externalId?.match(DAY_TOTAL_ID_RE)?.[1];
    // The reading's own zone (`readingDayKey`'s rule, without its module, to
    // keep the worker registry's graph inside its budget).
    const at = r.measuredAt;
    const day =
      named ?? (r.timeZone ? userDayKey(at, r.timeZone) : dayKey(at, r));
    return `${r.type ?? ""}|${day}`;
  };
  const hourOf = (r: T) => Math.floor(r.measuredAt.getTime() / HOUR_MS);

  // Per type and local day: each token's hours, day total, and day-row flag.
  interface TokenDay {
    hours: Map<number, number>;
    total: number;
    dayRow: boolean;
  }
  const days = new Map<string, Map<string, TokenDay>>();
  for (const r of rows) {
    if (!inPlay(r)) continue;
    const day = days.get(dayOf(r)) ?? new Map<string, TokenDay>();
    days.set(dayOf(r), day);
    const tok = day.get(r.ingestTokenId!) ?? {
      hours: new Map<number, number>(),
      total: 0,
      dayRow: false,
    };
    day.set(r.ingestTokenId!, tok);
    const v = Number(r.value ?? 0);
    tok.total += v;
    tok.hours.set(hourOf(r), (tok.hours.get(hourOf(r)) ?? 0) + v);
    if (r.externalId != null && DAY_TOTAL_ID_RE.test(r.externalId)) {
      tok.dayRow = true;
    }
  }

  const better = (a: [string, number], b: [string, number] | null) =>
    b === null || a[1] > b[1] || (a[1] === b[1] && a[0] < b[0]);
  // Kept token per (day, hour) for the hourly writers, and the day's whole
  // writer when a day total wins; dropped day-total tokens when it loses.
  const hourWinner = new Map<string, string>();
  const dayWinner = new Map<string, string>();
  const dropped = new Set<string>();
  for (const [dayKey, tokens] of days) {
    const hourly = new Map<number, [string, number]>();
    let bestDay: [string, number] | null = null;
    for (const [token, td] of tokens) {
      if (td.dayRow) {
        if (better([token, td.total], bestDay)) bestDay = [token, td.total];
        continue;
      }
      for (const [hour, total] of td.hours) {
        const cur = hourly.get(hour) ?? null;
        if (better([token, total], cur)) hourly.set(hour, [token, total]);
      }
    }
    for (const [hour, [token]] of hourly) {
      hourWinner.set(`${dayKey}|${hour}`, token);
    }
    if (bestDay === null) continue;
    let hourlySum = 0;
    for (const [, [, total]] of hourly) hourlySum += total;
    if (hourlySum > bestDay[1]) {
      for (const [token, td] of tokens) {
        if (td.dayRow) dropped.add(`${dayKey}|${token}`);
      }
    } else {
      dayWinner.set(dayKey, bestDay[0]);
    }
  }
  if (days.size === 0) return [...rows];
  return rows.filter((r) => {
    if (!inPlay(r)) return true;
    const dayKey = dayOf(r);
    const winner = dayWinner.get(dayKey);
    if (winner !== undefined) return r.ingestTokenId === winner;
    if (dropped.has(`${dayKey}|${r.ingestTokenId}`)) return false;
    const hourKept = hourWinner.get(`${dayKey}|${hourOf(r)}`);
    return hourKept === undefined || hourKept === r.ingestTokenId;
  });
}
