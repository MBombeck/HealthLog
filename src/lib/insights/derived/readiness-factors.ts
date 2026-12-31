/**
 * The readiness parts beyond the morning vitals: the load of the last days,
 * the sleep debt, and the two vitals that only ever pull the score down
 * (wrist temperature and blood oxygen). Each is scored 0 to 100 like every
 * other part; the pure scorers are exported for tests.
 *
 *   - Load: the 7-day training load against the 42-day load (`readTrainingLoad`,
 *     the acute:chronic ratio). At or below 1 the part is 100; a ratio of 1.5,
 *     the edge Gabbett 2016 names for a sharp rise in injury risk, scores 50;
 *     2 or more scores 0.
 *   - Sleep debt: the running balance of the last five nights against the
 *     age-based need (`computeSleepDebt`, the WHOOP-style balance). No debt
 *     scores 100, two hours 50, four hours or more 0 (Van Dongen et al. 2003:
 *     the cost of restricted sleep accumulates night over night).
 *   - Dampers: the newest wrist (or skin) temperature and blood oxygen against
 *     the person's own band. Inside the band the damper is 100 and takes
 *     nothing; past it, it falls to 0 at twice the band's half-width, and the
 *     blend loses up to {@link READINESS_DAMPER_MAX_POINTS} points for it. A
 *     normal value never lifts the score: Apple's Vitals flags outliers the
 *     same way.
 *
 * Server-only (the reads); the scorers are pure.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import type { RollupCoverageMap } from "@/lib/rollups/measurement-coverage";
import type { TrainingLoad } from "@/lib/insights/training-load";
import { annotate } from "@/lib/logging/context";
import { minimumBandHalfWidth } from "@/lib/measurements/value-domain";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";

import { computeVitalsBaseline, type BaselineProfile } from "./baseline";
import { readLatestDayMean } from "./coincident-deviation";
import { loadNativeSleepDebt, type NativeSleepDebt } from "./native-sleep-debt";
import type { NightVital } from "./readiness-night";
import { computeSleepDebt } from "./sleep-debt";
import { sleepNeedMinutes } from "./sleep-score";
import type { DerivedProvenanceSource } from "./types";

/** Points one damper can take off the blend at most. */
export const READINESS_DAMPER_MAX_POINTS = 10;

/** Temperature first from the wrist, then the skin, then a device's deviation. */
export const TEMPERATURE_DAMPER_LADDER: readonly MeasurementType[] = [
  "WRIST_TEMPERATURE",
  "SKIN_TEMPERATURE",
  "BODY_TEMPERATURE_DEVIATION",
];

/** How long a training load stays today's input: its day or the day before. */
const LOAD_MAX_AGE_DAYS = 2;

function clamp100(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, Math.round(v)));
}

type Direction = "lower-better" | "higher-better";

/**
 * Map a today-vs-baseline deviation to a 0..100 score: one `spread` in the
 * "bad" direction lands near 50, two spreads near 0. On-baseline or in the
 * good direction scores 100. Readiness calls it through `scoreVital`; the
 * stress estimate passes its own band.
 */
export function scoreDeviation(
  today: number,
  center: number,
  spread: number,
  direction: "lower-better" | "higher-better",
): number {
  if (!Number.isFinite(spread) || spread <= 0) {
    // No usable spread: degrade to a coarse same/above/below.
    if (today === center) return 100;
    const worse =
      direction === "lower-better" ? today > center : today < center;
    return worse ? 50 : 100;
  }
  const worseDelta =
    direction === "lower-better" ? today - center : center - today;
  if (worseDelta <= 0) return 100;
  return clamp100(100 - (worseDelta / spread) * 50);
}

/**
 * How far from the usual value to the edge of the usual range a vital has
 * moved when half its points are gone. The range is about three standard
 * deviations wide each way, so 0.5 is one and a half of them, and the edge
 * itself scores 0. At 1, a pulse or HRV at the very edge of the person's
 * range still kept half its points, and readiness hardly ever moved.
 */
export const READINESS_HALF_SCORE_AT = 0.5;

/**
 * Resting pulse, HRV and respiratory rate as readiness parts: 100 at the
 * usual value or on the good side of it, 50 half way to the edge of the usual
 * range, 0 at the edge. The step that costs half the points is never
 * smaller than the measurement's own wobble (`minimumBandHalfWidth`), so
 * after a run of identical nights the smallest change never costs them all;
 * the part then reaches 0 at twice that wobble.
 */
export function scoreVital(
  today: number,
  center: number,
  spread: number,
  direction: Direction,
  type: MeasurementType,
): number {
  const halfStep = Math.max(
    spread * READINESS_HALF_SCORE_AT,
    minimumBandHalfWidth(type),
  );
  return scoreDeviation(today, center, halfStep, direction);
}

/**
 * Whether a value lies within the usual range the pages draw for it, or on
 * the good side of that range.
 */
function withinUsualRange(
  today: number,
  center: number,
  spread: number,
  direction: Direction,
  type: MeasurementType,
): boolean {
  const worseDelta =
    direction === "lower-better" ? today - center : center - today;
  return worseDelta <= Math.max(spread, minimumBandHalfWidth(type));
}

/** A night vital as a scored part. */
export function nightPart(
  v: NightVital,
  direction: Direction,
  score: typeof scoreVital = scoreVital,
): FactorRead {
  const args = [v.today, v.center, v.spread, direction, v.measure] as const;
  return {
    value: score(...args),
    withinUsual: withinUsualRange(...args),
    day: v.day,
    reading: { today: v.today, lastAt: v.lastAt, center: v.center },
    type: v.measure,
    source: "live",
    historyDays: v.historyNights,
  };
}

/** The 7:42-day load ratio as a part: 100 up to 1, 50 at 1.5, 0 from 2. */
export function scoreLoadRatio(atl: number, ctl: number): number | null {
  if (!(ctl > 0) || !Number.isFinite(atl)) return null;
  const ratio = atl / ctl;
  return clamp100(100 - Math.max(0, ratio - 1) * 100);
}

/** Sleep debt in minutes as a part: 100 at none, 50 at two hours, 0 at four. */
export function scoreSleepDebt(debtMinutes: number): number {
  return clamp100(100 - (Math.max(0, debtMinutes) / 240) * 100);
}

/**
 * A damper: 100 inside the usual range, 0 at twice its half-width outside.
 * The range is never narrower than the measurement's own wobble.
 */
export function scoreDamper(
  today: number,
  center: number,
  spread: number,
  direction: Direction,
  type: MeasurementType,
): number {
  const halfWidth = Math.max(spread, minimumBandHalfWidth(type));
  const worseDelta =
    direction === "lower-better" ? today - center : center - today;
  if (worseDelta <= halfWidth) return 100;
  return clamp100(100 - ((worseDelta - halfWidth) / halfWidth) * 100);
}

/** Points the dampers take off a blend. */
export function damperDeduction(values: readonly (number | null)[]): number {
  let points = 0;
  for (const v of values) {
    if (v !== null) points += ((100 - v) / 100) * READINESS_DAMPER_MAX_POINTS;
  }
  return points;
}

/** A scored part with the reading behind it. */
export interface FactorRead {
  value: number | null;
  day: string | null;
  reading: { today: number; lastAt: Date; center: number | null } | null;
  /** The measurement type read, when the part is one measurement. */
  type?: MeasurementType;
  source?: DerivedProvenanceSource;
  historyDays?: number;
  /** The value lies within the person's usual range, or better than it. */
  withinUsual?: boolean;
}

const NONE: FactorRead = { value: null, day: null, reading: null };

/**
 * The load part, from the training load as of the day before `now` (the
 * strain run's day), read with the night measures. Null without an
 * established load, or when its last rated day is older than two days. Pure.
 */
export function loadFactorOf(load: TrainingLoad, todayKey: string): FactorRead {
  if (load.status !== "ok") return NONE;
  if (load.asOf < shiftDateKey(todayKey, -LOAD_MAX_AGE_DAYS)) return NONE;
  const value = scoreLoadRatio(load.atl, load.ctl);
  if (value === null) return NONE;
  return {
    value,
    day: load.asOf,
    reading: {
      today: load.atl,
      lastAt: new Date(`${load.asOf}T12:00:00.000Z`),
      center: load.ctl,
    },
  };
}

/**
 * The device's debt for the sleep debt part, read only for an account with a
 * `SLEEP_DEBT` reading, so an account without a band sends no statement for
 * it. A failed read leaves the computed balance in place, never the score,
 * unless the score is stored (`toStore`): then it throws.
 */
export function readNativeSleepDebt(
  userId: string,
  coverage: RollupCoverageMap,
  priorityJson: unknown,
  now: Date,
  toStore = false,
): Promise<NativeSleepDebt | null> {
  if (!coverage.has("SLEEP_DEBT")) return Promise.resolve(null);
  return loadNativeSleepDebt(userId, priorityJson, now).catch((err) => {
    if (toStore) throw err;
    annotate({ meta: { readinessNativeSleepDebtReadFailed: true } });
    return null;
  });
}

/**
 * The sleep debt part: the debt the sleep page shows. The device's debt when
 * the `sleepDebt` ladder selects it (`loadNativeSleepDebt`, which holds it
 * for its own freshness window), else the balance over the nights already
 * read for the night vitals.
 */
export function sleepDebtFactor(
  nights: readonly {
    night: string;
    asleepMinutes: number;
    dayAsleepMinutes?: number;
  }[],
  ageYears: number | null,
  todayKey: string,
  native: NativeSleepDebt | null,
): FactorRead {
  if (native) {
    return {
      value: scoreSleepDebt(native.debtMinutes),
      day: todayKey,
      reading: {
        today: native.debtMinutes,
        lastAt: new Date(`${todayKey}T12:00:00.000Z`),
        center: null,
      },
    };
  }
  const debtNights = nights
    .map((n) => ({
      night: n.night,
      asleepMinutes: n.dayAsleepMinutes ?? n.asleepMinutes,
    }))
    .filter((n) => n.asleepMinutes > 0);
  const newest = debtNights.at(-1)?.night ?? null;
  // The debt says what is owed tonight, so it needs last night in.
  if (newest !== todayKey) return NONE;
  const debt = computeSleepDebt(debtNights, sleepNeedMinutes(ageYears));
  if (debt.state !== "ready") return NONE;
  return {
    value: scoreSleepDebt(debt.debtMinutes),
    day: newest,
    reading: {
      today: debt.debtMinutes,
      lastAt: new Date(`${newest}T12:00:00.000Z`),
      center: null,
    },
  };
}

/**
 * Score one vital against its baseline. A part is null only when there is
 * no usable signal: no established baseline, no recent reading, or
 * non-finite inputs. A finite number, a genuine 0 included, means the
 * baseline is established and the reading deviates that far.
 */
export async function scoreVitalAgainstBaseline(
  userId: string,
  profile: BaselineProfile,
  type: MeasurementType,
  opts: {
    windowDays: number;
    now: Date;
    coverage: RollupCoverageMap;
    tz: string;
    untilNow: boolean;
    direction: Direction;
    score: typeof scoreVital;
  },
): Promise<
  FactorRead & { source: DerivedProvenanceSource; historyDays: number }
> {
  // A type without a live reading (the request's coverage map) has nothing
  // to score: no read.
  if (!opts.coverage.has(type)) {
    return { ...NONE, type, source: "none", historyDays: 0 };
  }
  const baseline = await computeVitalsBaseline(userId, profile, {
    type,
    windowDays: opts.windowDays,
    now: opts.now,
    coverage: opts.coverage,
    untilNow: opts.untilNow,
  });
  const gated = {
    ...NONE,
    type,
    source: baseline.provenance.source,
    historyDays: baseline.coverage.historyDays,
  };
  if (baseline.status !== "ok") return gated;
  const latest = await readLatestDayMean(
    userId,
    type,
    opts.windowDays,
    opts.now,
    opts.tz,
    { untilNow: opts.untilNow },
  );
  if (
    latest == null ||
    !Number.isFinite(latest.value) ||
    !Number.isFinite(baseline.value.center)
  ) {
    return gated;
  }
  const args = [
    latest.value,
    baseline.value.center,
    baseline.value.spread,
    opts.direction,
    type,
  ] as const;
  return {
    ...gated,
    value: opts.score(...args),
    withinUsual: withinUsualRange(...args),
    day: latest.day,
    reading: {
      today: latest.value,
      lastAt: latest.lastAt,
      center: baseline.value.center,
    },
  };
}

/**
 * How old one dated input is for the blend of `todayKey`: from today;
 * "pending" when it is from yesterday and the local morning (before noon) is
 * not over, so the night or the morning's readings may still sync; "quiet"
 * otherwise, and a quiet input is left out of the blend. Pure.
 */
export const READINESS_PENDING_UNTIL_HOUR = 12;

export function readinessInputAge(
  day: string | null,
  todayKey: string,
  localHour: number,
): "today" | "pending" | "quiet" {
  if (day === todayKey) return "today";
  if (
    day === shiftDateKey(todayKey, -1) &&
    localHour < READINESS_PENDING_UNTIL_HOUR
  ) {
    return "pending";
  }
  return "quiet";
}

/**
 * Whether a night measure still counts for the blend of `todayKey`: the
 * newest night with a reading can lie days back, and a quiet one gives way
 * to the day's value. One rule for resting pulse, HRV and the dampers.
 */
export function isCurrentNight(
  v: NightVital | undefined,
  todayKey: string,
  localHour: number,
): v is NightVital {
  return (
    v !== undefined && readinessInputAge(v.day, todayKey, localHour) !== "quiet"
  );
}

/**
 * The two dampers, each from the night first (the measure's night mean
 * against the same writer's earlier nights, read with the other night
 * measures in `night`) while that night is current (`isCurrentNight`), else
 * the day against its baseline. A type without a
 * live reading (the request's coverage map) is not read.
 */
export async function readDampers(
  userId: string,
  profile: BaselineProfile,
  opts: {
    windowDays: number;
    now: Date;
    coverage: RollupCoverageMap;
    tz: string;
    untilNow: boolean;
  },
  night: ReadonlyMap<MeasurementType, NightVital>,
  today: {
    todayKey: string;
    hour: number;
    /** Each type's newest reading (`readNightVitals`); a type absent is unknown. */
    latest: ReadonlyMap<MeasurementType, Date>;
  },
): Promise<{ temperature: FactorRead; spo2: FactorRead }> {
  const read = async (
    type: MeasurementType,
    direction: "lower-better" | "higher-better",
  ): Promise<FactorRead> => {
    const v = night.get(type);
    if (isCurrentNight(v, today.todayKey, today.hour)) {
      return nightPart(v, direction, scoreDamper);
    }
    // A type whose newest reading is as quiet as its night has no day value
    // the blend would keep, so it is not read.
    const newest = today.latest.get(type);
    if (
      newest &&
      readinessInputAge(
        userDayKey(newest, opts.tz),
        today.todayKey,
        today.hour,
      ) === "quiet"
    ) {
      return { ...NONE, type };
    }
    return scoreVitalAgainstBaseline(userId, profile, type, {
      ...opts,
      direction,
      score: scoreDamper,
    });
  };
  let temperature: FactorRead = NONE;
  for (const type of TEMPERATURE_DAMPER_LADDER) {
    temperature = await read(type, "lower-better");
    if (temperature.value !== null) break;
  }
  return {
    temperature,
    spo2: await read("OXYGEN_SATURATION", "higher-better"),
  };
}
