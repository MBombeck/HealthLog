/**
 * v1.10.0 — passthrough read of the persisted nightly wellness scores
 * (`RECOVERY_SCORE` / `STRESS_SCORE` / `STRAIN_SCORE`).
 *
 * These three 0–100 composites are NOT recomputed here. A nightly job
 * (`src/lib/jobs/{recovery,stress,strain}-score.ts`) writes them as
 * `COMPUTED`-source Measurement rows; this engine simply reads the most
 * recent persisted value plus a short trend so the SAME `Derived<T>`
 * contract every other derived metric speaks also carries the scores. No
 * surface ever recomputes — the dashboard, Coach, and doctor report all
 * pattern-match the `Derived<WellnessScoreValue>` this returns.
 *
 * Server-only — reads `@/lib/db`.
 */
import { prisma } from "@/lib/db";
import type {
  MeasurementSource,
  MeasurementType,
} from "@/generated/prisma/client";
import { buildInsufficient, buildOk, nowProvenanceTimestamp } from "./coverage";
import type { BaselineProfile } from "./baseline";
import { lastFinishedDay } from "@/lib/insights/score-row";
import type { StrainAnchor } from "@/lib/insights/strain-score";
import { computeReadiness, type ReadinessComponent } from "./readiness";
import { readinessInputAge } from "./readiness-factors";
import {
  deviceDayKeyOf,
  recoveryLadder,
  resolveCanonicalRecovery,
  wakeDayKeyOf,
} from "./recovery-resolve";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { SPARKLINE_MAX_POINTS, type Derived } from "./types";
import { dateOnlyKey } from "@/lib/tz/date-only";
import { resolveUserTimezone } from "@/lib/measurements/consolidation-base";
import {
  DEFAULT_TIMEZONE,
  hourInTz,
  shiftDateKey,
  userDayKey,
} from "@/lib/tz/format";
import { getUserTodayBounds, startOfLocalDayKey } from "@/lib/tz/local-day";
import {
  bandForScoreKind,
  deviceRecoveryBand,
  legacyVendorWireBand,
  type HealthLogScoreKind,
} from "@/lib/analytics/score/shared";

/** A 0–100 wellness score band. Higher is better for recovery; for stress and
 *  strain a higher score is heavier, so the band direction flips (see
 *  `bandWellnessScore`). */
export type WellnessScoreBand = "green" | "yellow" | "red";

/**
 * Whether a score of `day` still stands for now. A recovery describes the
 * morning it was woken up on, so only today's does. A stress or strain
 * describes a whole day, so yesterday's is the newest there can be; until noon
 * the day before still stands, while the phone has not synced yet. East of
 * Europe the nightly run comes in the afternoon, so until then the last day it
 * scored (`newestScoredDay`) stands too. Pure.
 */
export function wellnessFresh(
  type: WellnessScoreType,
  day: string,
  todayKey: string,
  localHour: number,
  newestScoredDay: string,
): boolean {
  if (type === "RECOVERY_SCORE") return day >= todayKey;
  const next = shiftDateKey(day, 1);
  return (
    next >= todayKey ||
    day >= newestScoredDay ||
    readinessInputAge(next, todayKey, localHour) !== "quiet"
  );
}

/** The nightly run starts at 04:45 by the worker's clock. */
const NIGHTLY_RUN_MS = (4 * 60 + 45) * 60 * 1000;
/** Over by then, for everyone's newest day. */
const NIGHTLY_RUN_DONE_MS = NIGHTLY_RUN_MS + 75 * 60 * 1000;

/**
 * The day the last finished nightly run scored: the newest day of the person's
 * own zone that had ended when the run started. In Auckland that is the day
 * before, in New York the day before that, because the run comes there late in
 * the evening. A sync may score a day sooner; this is the day that stands
 * without one.
 */
export function newestScoredDay(now: Date, tz: string): string {
  const ranOn = userDayKey(
    new Date(now.getTime() - NIGHTLY_RUN_DONE_MS),
    DEFAULT_TIMEZONE,
  );
  const midnight = startOfLocalDayKey(ranOn, DEFAULT_TIMEZONE).getTime();
  return lastFinishedDay(new Date(midnight + NIGHTLY_RUN_MS), tz);
}

export interface WellnessScoreValue {
  /** The latest persisted 0–100 score. */
  score: number;
  band: WellnessScoreBand;
  /** Score minus the trailing-window mean (excluding today), or null. */
  trendDelta: number | null;
  /** Distinct days with a score in the window — drives the trend confidence. */
  daysInWindow: number;
  /** ISO timestamp of the latest score's `measuredAt`, never ahead of now. */
  asOf: string;
  /**
   * 1.51 — whether `score` still stands for now ({@link wellnessFresh}).
   * A surface shows a score that is not fresh as READINESS is shown: no
   * ring, no band and no sentence, only "last {score} on {asOfDay}".
   */
  fresh: boolean;
  /** 1.51 — the local day (`YYYY-MM-DD`) the latest score describes. */
  asOfDay: string;
  /**
   * Trailing score series (oldest → newest), capped to the last
   * `SPARKLINE_MAX_POINTS`. Reuses the window rows already read — no extra
   * query.
   */
  series: number[];
  /**
   * STRAIN only — which anchor produced THIS score: `personal` once the user
   * has enough training history to be judged against their own typical effort,
   * `population` during cold start. Read from the latest `strain_trimp_cache`
   * row for the scored day so the UI can show the framing line that actually
   * applies, not a generic both-regimes blurb. `null` for RECOVERY / STRESS
   * (no anchor concept) or when no cache row exists yet (additive — iOS
   * non-breaking).
   */
  anchor?: StrainAnchor | null;
  /**
   * v1.27.5 — RECOVERY only: the factor decomposition behind the score, so
   * the detail page renders the same ranked contributor bars the READINESS /
   * SLEEP_SCORE composites carry. The persisted row stores only the number;
   * the components come from a server-side run of the SAME readiness blend
   * that mints the nightly score (`computeRecoveryScore` delegates to
   * `computeReadiness` verbatim), so weights and per-factor values can never
   * drift from the engine. Only attached when the canonical latest row is
   * the COMPUTED proxy — a WHOOP-native percentage is not our blend, so it
   * carries no decomposition. `null` / absent otherwise (additive — iOS
   * non-breaking).
   */
  components?: ReadinessComponent[] | null;
  /**
   * STRAIN only — set when the score is the device's own day strain rather
   * than the server's computed proxy: no proxy row exists in the window, but
   * the band delivered `DAY_STRAIN` (WHOOP's 0–21 scale). `value` is the
   * device's latest reading on its own scale; `score` is that reading as a
   * share of `scaleMax`, so the ring and the band keep their 0–100 contract.
   * Absent whenever the computed proxy is the source.
   */
  device?: { value: number; scaleMax: number } | null;
  /**
   * 1.50 — whose number this is, resolved here and nowhere else
   * (`wellnessScoreOrigin`): `estimate` for a value HealthLog works out from
   * heart data alone (stress, the computed strain), `computed` for a score
   * HealthLog blends from several inputs (the recovery proxy), `device` for a
   * vendor's own number (a WHOOP, Oura or Polar recovery, a device's day
   * strain). Clients label the tile from it and never infer it from
   * `components`, `device` or the provenance.
   */
  origin: WellnessScoreOrigin;
  /**
   * The source of a `device` value (`WHOOP`, `OURA`, `POLAR`, `GARMIN`, …,
   * the measurement source spelling); null for `estimate` and `computed`.
   */
  deviceSource: string | null;
}

/** Whose number a wellness score is; see `WellnessScoreValue.origin`. */
export type WellnessScoreOrigin = "estimate" | "device" | "computed";

/**
 * The one decision behind `origin` and `deviceSource`. A row the nightly job
 * wrote (`COMPUTED`) is HealthLog's: the recovery proxy blends five inputs,
 * stress and strain are worked out from heart data alone. Any other source
 * is the device that reported the number.
 */
export function wellnessScoreOrigin(
  type: WellnessScoreType | "DAY_STRAIN",
  source: string | null | undefined,
): { origin: WellnessScoreOrigin; deviceSource: string | null } {
  if (source !== "COMPUTED") {
    return { origin: "device", deviceSource: source ?? null };
  }
  return {
    origin: type === "RECOVERY_SCORE" ? "computed" : "estimate",
    deviceSource: null,
  };
}

/**
 * The device-native day-strain scale. WHOOP reports cycle strain on 0–21;
 * the ingest validation (`DAY_STRAIN: { min: 0, max: 21 }`) pins the same
 * bound, so a stored reading can never exceed it.
 */
export const DEVICE_STRAIN_SCALE_MAX = 21;

/** The three persisted score types this engine serves. */
export const WELLNESS_SCORE_TYPES = {
  RECOVERY_SCORE: "RECOVERY_SCORE",
  STRESS_SCORE: "STRESS_SCORE",
  STRAIN_SCORE: "STRAIN_SCORE",
} as const;

export type WellnessScoreType = keyof typeof WELLNESS_SCORE_TYPES;

/** Which HealthLog score each persisted type is, for the one band rule. */
const SCORE_KIND: Record<WellnessScoreType, HealthLogScoreKind> = {
  RECOVERY_SCORE: "recovery",
  STRESS_SCORE: "stress",
  STRAIN_SCORE: "strain",
};

/**
 * Band a 0–100 score honouring the metric's direction: the shared rule
 * (`bandForScoreKind`), so recovery bands like readiness and a stress or
 * strain of 80 is red, never green.
 */
export function bandWellnessScore(
  type: WellnessScoreType,
  score: number,
): WellnessScoreBand {
  return bandForScoreKind(SCORE_KIND[type], score);
}

export interface WellnessScoreOpts {
  /** Trailing window for the trend mean (days). Defaults to 14. */
  windowDays?: number;
  now?: Date;
  /**
   * The user's IANA timezone, used only by the RECOVERY canonical-night
   * resolver to bucket WHOOP + COMPUTED rows by the local wake-day. When
   * omitted, the reader loads it from the user row (falling back to
   * `Europe/Berlin`). STRESS / STRAIN ignore it.
   */
  timezone?: string | null;
}

/**
 * Read the latest persisted wellness score + a trailing trend. Returns
 * `insufficient` with `reason: "no_score_in_window"` when the nightly job
 * has not yet written one (e.g. a brand-new account, or no underlying
 * signals) — never a fabricated value.
 */
export async function computeWellnessScore(
  type: WellnessScoreType,
  userId: string,
  profile: BaselineProfile,
  opts: WellnessScoreOpts = {},
): Promise<Derived<WellnessScoreValue>> {
  const now = opts.now ?? new Date();
  const windowDays = opts.windowDays ?? 14;
  const cutoff = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);
  const computedAt = nowProvenanceTimestamp(now);
  const measurementType = WELLNESS_SCORE_TYPES[type] as MeasurementType;

  // The zone says which local day the latest score belongs to, and which
  // day is today.
  let timezone = opts.timezone ?? null;
  if (timezone === null) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { timezone: true },
    });
    timezone = user?.timezone ?? null;
  }
  const tz = resolveUserTimezone(timezone);
  const todayKey = userDayKey(now, tz);
  // To the end of today: a device that dates by calendar day stamps noon.
  const until = getUserTodayBounds(now, tz).end;

  // RECOVERY_SCORE is written by TWO sources for the same day — the WHOOP
  // native percentage and the COMPUTED proxy. The native row is canonical when
  // present, so the read must NOT hard-filter to COMPUTED (that silently drops
  // every ingested native row); read both sources and resolve per day below.
  // STRESS / STRAIN are COMPUTED-only, so they keep the source filter.
  const isRecovery = type === "RECOVERY_SCORE";
  const rawRows = await prisma.measurement.findMany({
    where: {
      userId,
      type: measurementType,
      ...(isRecovery ? {} : { source: "COMPUTED" as MeasurementSource }),
      deletedAt: null,
      measuredAt: { gte: cutoff, lte: until },
    },
    select: { value: true, measuredAt: true, source: true },
    orderBy: { measuredAt: "desc" },
  });

  // Collapse a mixed-source recovery set to ONE canonical row per day (WHOOP
  // wins over COMPUTED). Non-recovery sets are already single-source, so the
  // resolver is recovery-only — the tile, doctor PDF, and iOS feed all read the
  // SAME canonical value.
  const dayOf = (at: Date, source: MeasurementSource) => {
    const day = isRecovery
      ? wakeDayKeyOf(at, source, tz)
      : source === "COMPUTED"
        ? dateOnlyKey(at)
        : deviceDayKeyOf(at, source, tz);
    return {
      asOf: (at > now ? now : at).toISOString(),
      // West of Europe the nightly run is already in tomorrow.
      asOfDay: day > todayKey ? todayKey : day,
      fresh: wellnessFresh(
        type,
        day,
        todayKey,
        hourInTz(now, tz),
        newestScoredDay(now, tz),
      ),
    };
  };
  const rows = isRecovery
    ? resolveCanonicalRecovery(
        rawRows.map((r) => ({
          value: r.value,
          measuredAt: r.measuredAt,
          source: r.source,
        })),
        timezone,
        recoveryLadder(await loadUserSourcePriority(userId)),
      )
    : rawRows;

  // STRAIN has a second, device-native source: the band's own DAY_STRAIN,
  // which `/insights/recovery` charts. Without a computed proxy in the window
  // the strain page reads that same series instead of reporting "not enough
  // data" for an account the recovery page shows weeks of strain for.
  if (rows.length === 0 && type === "STRAIN_SCORE") {
    const deviceRows = await prisma.measurement.findMany({
      where: {
        userId,
        type: "DAY_STRAIN",
        deletedAt: null,
        measuredAt: { gte: cutoff, lte: until },
      },
      select: { value: true, measuredAt: true, source: true },
      orderBy: { measuredAt: "desc" },
    });
    if (deviceRows.length > 0) {
      return buildDeviceStrain(
        deviceStrainDays(deviceRows, timezone),
        // Rows are newest-first: the source of the latest reading.
        deviceRows[0].source,
        windowDays,
        computedAt,
        (at) => dayOf(at, deviceRows[0].source),
      );
    }
  }

  if (rows.length === 0) {
    return buildInsufficient<WellnessScoreValue>({
      coverage: {
        requiredInputs: 1,
        presentInputs: 0,
        historyDays: 0,
        missing: [type],
      },
      provenance: { inputs: [type], source: "none", windowDays, computedAt },
      reason: "no_score_in_window",
    });
  }

  const latest = rows[0];
  const score = Math.round(latest.value);
  // Trend = latest vs the mean of the prior rows in the window.
  const prior = rows.slice(1);
  const trendDelta =
    prior.length > 0
      ? Math.round(
          score - prior.reduce((s, r) => s + r.value, 0) / prior.length,
        )
      : null;

  const anchor =
    type === "STRAIN_SCORE"
      ? await strainAnchorOf(userId, dateOnlyKey(latest.measuredAt))
      : null;

  // v1.27.5 — RECOVERY factor decomposition. The persisted row stores only
  // the number, but the COMPUTED proxy IS the readiness blend
  // (`computeRecoveryScore` delegates to `computeReadiness` verbatim), so the
  // blend's per-factor sub-scores are the honest breakdown to show under the
  // ring — same engine, same weights, resolved server-side on the same read.
  // A WHOOP-native canonical row is not our blend and carries none. Never
  // fails the read: a gated blend (below the min-component floor) simply
  // leaves the breakdown off.
  let components: ReadinessComponent[] | null = null;
  if (isRecovery && latest.source === "COMPUTED") {
    const readiness = await computeReadiness(userId, profile, {
      now,
      tz: timezone ?? undefined,
    });
    if (readiness.status === "ok" && readiness.value) {
      components = readiness.value.components;
    }
  }

  return buildOk<WellnessScoreValue>({
    value: {
      score,
      // A vendor's recovery takes the vendor's own zones where it publishes
      // them (`deviceRecoveryBand`); another device keeps the ring colour
      // shipped apps have always drawn, since they skip a ring without one.
      band:
        latest.source === "COMPUTED"
          ? bandWellnessScore(type, score)
          : (deviceRecoveryBand(latest.source, score) ??
            legacyVendorWireBand(score, "higher-better")),
      trendDelta,
      daysInWindow: rows.length,
      ...dayOf(latest.measuredAt, latest.source),
      // rows are newest-first; the sparkline wants oldest → newest, capped.
      series: rows
        .slice(0, SPARKLINE_MAX_POINTS)
        .map((r) => r.value)
        .reverse(),
      anchor,
      components,
      device: null,
      ...wellnessScoreOrigin(type, latest.source),
    },
    coverage: {
      requiredInputs: 1,
      presentInputs: 1,
      historyDays: rows.length,
      missing: [],
    },
    // The score is a persisted, already-computed composite — high
    // confidence by construction; the trailing-day count carries the
    // trend's strength via the coverage meter rather than the band.
    confidence: { score: 90, band: "high" },
    provenance: {
      inputs: [type],
      source: "DAY",
      windowDays,
      computedAt,
    },
  });
}

/**
 * The anchor that produced a day's strain, so the surface shows the framing
 * line of this very score (the person's own history or the cold-start
 * population reference). Read from the cache row the strain run wrote under
 * the same day key, not worked out again.
 */
async function strainAnchorOf(
  userId: string,
  day: string,
): Promise<StrainAnchor | null> {
  const cache = await prisma.strainTrimpCache.findUnique({
    where: { userId_day: { userId, day } },
    select: { anchor: true },
  });
  return cache?.anchor === "personal" || cache?.anchor === "population"
    ? cache.anchor
    : null;
}

/** A device day-strain reading as a 0–100 share of the device scale. */
export function deviceStrainShare(value: number): number {
  const clamped = Math.min(Math.max(value, 0), DEVICE_STRAIN_SCALE_MAX);
  return Math.round((clamped / DEVICE_STRAIN_SCALE_MAX) * 100);
}

/**
 * One row per local calendar day from the band's DAY_STRAIN rows. The band
 * writes one row per physiological cycle, on the day the cycle covers, but two
 * short cycles, or a change of zone, can still put two rows on one local day.
 * Counted as rows, such a day would count twice and the sparkline would carry
 * an extra point the recovery page's daily chart does not have. The day's
 * value is the mean of its rows, which is the chart's own daily value; the
 * day stands at its latest row. Newest day first.
 */
export function deviceStrainDays(
  rows: readonly { value: number; measuredAt: Date }[],
  timezone: string | null,
): { value: number; measuredAt: Date }[] {
  const tz = resolveUserTimezone(timezone);
  const byDay = new Map<
    string,
    { sum: number; count: number; measuredAt: Date }
  >();
  for (const row of rows) {
    const key = userDayKey(row.measuredAt, tz);
    const day = byDay.get(key);
    if (!day) {
      byDay.set(key, { sum: row.value, count: 1, measuredAt: row.measuredAt });
      continue;
    }
    day.sum += row.value;
    day.count += 1;
    if (row.measuredAt.getTime() > day.measuredAt.getTime()) {
      day.measuredAt = row.measuredAt;
    }
  }
  return [...byDay.values()]
    .map((day) => ({ value: day.sum / day.count, measuredAt: day.measuredAt }))
    .sort((a, b) => b.measuredAt.getTime() - a.measuredAt.getTime());
}

function buildDeviceStrain(
  rows: { value: number; measuredAt: Date }[],
  source: string,
  windowDays: number,
  computedAt: string,
  dayOf: (at: Date) => Pick<WellnessScoreValue, "asOf" | "asOfDay" | "fresh">,
): Derived<WellnessScoreValue> {
  const latest = rows[0];
  const score = deviceStrainShare(latest.value);
  const prior = rows.slice(1).map((r) => deviceStrainShare(r.value));
  const trendDelta =
    prior.length > 0
      ? Math.round(score - prior.reduce((s, v) => s + v, 0) / prior.length)
      : null;
  return buildOk<WellnessScoreValue>({
    value: {
      score,
      band: legacyVendorWireBand(score, "lower-better"),
      trendDelta,
      daysInWindow: rows.length,
      ...dayOf(latest.measuredAt),
      series: rows
        .slice(0, SPARKLINE_MAX_POINTS)
        .map((r) => deviceStrainShare(r.value))
        .reverse(),
      anchor: null,
      components: null,
      device: {
        value: Math.round(latest.value * 10) / 10,
        scaleMax: DEVICE_STRAIN_SCALE_MAX,
      },
      ...wellnessScoreOrigin("DAY_STRAIN", source),
    },
    coverage: {
      requiredInputs: 1,
      presentInputs: 1,
      historyDays: rows.length,
      missing: [],
    },
    confidence: { score: 90, band: "high" },
    provenance: {
      inputs: ["DAY_STRAIN"],
      source: "DAY",
      windowDays,
      computedAt,
    },
  });
}
