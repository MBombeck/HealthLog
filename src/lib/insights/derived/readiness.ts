/**
 * v1.10.0 — Wellness / readiness index (catalogue metric #7, COMPOSITE).
 *
 * A daily wellness proxy with every component shown, a weighted blend
 * with null-redistribution of deviation-from-baseline components:
 *
 *   - **RHR deviation**:    resting HR below/at baseline scores high;
 *                           an elevation suppresses the score. Read from
 *                           the night (`readiness-night.ts`) when the
 *                           device has a baseline of nights, else the day.
 *   - **HRV deviation**:    HRV at/above baseline scores high; a drop
 *                           suppresses it. The account's one HRV measure
 *                           (`hrv-measure.ts`: RMSSD whenever it has any,
 *                           SDNN only without), from the night when it
 *                           can, against that measure's own baseline,
 *                           never the two mixed.
 *   - **Sleep adequacy**:   the Sleep Score (#6) folded in as a 0..100
 *                           component (stubbed behind coverage so this
 *                           builds independently and lights up when sleep
 *                           data exists).
 *   - **Respiratory-rate stability**: closeness to the personal baseline.
 *   - **Mood stability**:   the existing mood-aggregate stability score.
 *   - **Load** and **sleep debt**: the last days' training load against
 *                           the longer load, and the five-night sleep debt
 *                           (`readiness-factors.ts`).
 *
 * Two dampers sit outside the weights: wrist temperature and blood oxygen
 * take up to ten points each off the blend when they fall outside the
 * person's band, and never add any.
 *
 * Each component is 0..100; weights renormalise over the PRESENT components
 * (exactly as the health score redistributes a null pillar). Below the
 * minimum-inputs floor (`minInputs = 2`) it returns `insufficient` — never
 * a headline from 1-of-N. The overnight-HR-return contributor is dropped
 * (needs intra-night HR — absent from the schema).
 *
 * Standard: RHR elevation + HRV suppression as recovery/strain markers —
 * Plews et al. 2013, Sports Medicine 43(9):773–781; Buchheit 2014,
 * Frontiers in Physiology 5:73. Framing: our own heuristic — a daily
 * wellness proxy, NOT a training-recovery score, NOT clinical.
 *
 * Server-only — reads the rollup tier (via the baseline engine) + the
 * sleep score + mood aggregates. The pure blend is exported for tests.
 */
import type { ModuleKey } from "@/lib/modules/registry";
import { resolveModuleMap } from "@/lib/modules/gate";
import type { MeasurementType } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  probeRollupCoverage,
  type RollupCoverageMap,
} from "@/lib/rollups/measurement-coverage";
import { computeMoodStability } from "@/lib/insights/mood-aggregates";
import { MS_PER_DAY } from "@/lib/time-constants";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { memoizePerRequest } from "@/lib/request-cache";
import {
  daysBetweenDateKeys,
  hourInTz,
  shiftDateKey,
  userDayKey,
} from "@/lib/tz/format";
import { annotate } from "@/lib/logging/context";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { bandForScoreKind } from "@/lib/analytics/score/shared";
import {
  buildInsufficient,
  buildOk,
  deriveCoverage,
  nowProvenanceTimestamp,
} from "./coverage";
import { HRV_MEASURES } from "@/lib/measurements/hrv-measure";
import { readPrimaryHrvMeasure } from "@/lib/measurements/hrv-measure-read";
import type { BaselineProfile } from "./baseline";
import {
  damperDeduction,
  loadFactorOf,
  isCurrentNight,
  readDampers,
  readinessInputAge,
  TEMPERATURE_DAMPER_LADDER,
  scoreDeviation,
  scoreVitalAgainstBaseline,
  sleepDebtFactor,
  type FactorRead,
} from "./readiness-factors";
import {
  READINESS_NIGHT_READ_MS,
  readinessNights,
  readNightVitals,
  type NightVital,
} from "./readiness-night";
import { wakeDayKeyOf } from "./recovery-resolve";
import { computeSleepScore } from "./sleep-score";
import { readSleepRowsFor } from "./sleep-rows";
import { withReadings } from "./readiness-readings";
import {
  SPARKLINE_MAX_POINTS,
  type Derived,
  type DerivedProvenanceSource,
  type ScorePartReading,
} from "./types";

export { scoreDeviation };

const DEFAULT_WINDOW_DAYS = 30;
/** Minimum present components before a headline is produced (no 1-of-N). */
export const READINESS_MIN_COMPONENTS = 2;

/**
 * Transparent component weights (renormalised over present components).
 * HRV leads, as in every published recovery method (WHOOP, Athlytic weigh
 * it above resting pulse); load and sleep debt are small additions.
 */
export const READINESS_WEIGHTS = {
  rhr: 0.2,
  hrv: 0.25,
  sleep: 0.2,
  respiratory: 0.1,
  mood: 0.1,
  load: 0.08,
  sleepDebt: 0.07,
} as const;

export type ReadinessBlendKey = keyof typeof READINESS_WEIGHTS;

/**
 * The module whose data a part is. A part of a switched-off module is not in
 * the blend at all: it is neither scored nor listed as missing, and the
 * weights of the others spread over it as for an input the account has never
 * had. The sleep rows still say when the night was, for the pulse and HRV
 * read in it.
 */
const READINESS_PART_MODULE: Record<ReadinessBlendKey, ModuleKey | null> = {
  rhr: null,
  hrv: null,
  sleep: "sleep",
  respiratory: null,
  mood: "mood",
  load: "workouts",
  sleepDebt: "sleep",
};

/** The parts the account's modules leave in the blend. */
export function readinessPartsFor(
  modules: Partial<Record<ModuleKey, boolean>>,
): ReadinessBlendKey[] {
  return (Object.keys(READINESS_WEIGHTS) as ReadinessBlendKey[]).filter(
    (key) => {
      const owner = READINESS_PART_MODULE[key];
      return owner === null || modules[owner] !== false;
    },
  );
}

/** The parts that only ever take points off, outside the weights. */
export const READINESS_DAMPER_KEYS = ["temperature", "spo2"] as const;
export type ReadinessDamperKey = (typeof READINESS_DAMPER_KEYS)[number];

export type ReadinessComponentKey = ReadinessBlendKey | ReadinessDamperKey;

/** One readiness contributor the anatomy view ranks by impact. */
export interface ReadinessComponent extends ScorePartReading {
  key: ReadinessComponentKey;
  /** 0..100, or null when the input is missing (drops from the blend). */
  value: number | null;
  /** Effective weight after null-redistribution, 0..1; 0 for a damper. */
  weight: number;
  /** The measurement the part read, when it is one (its value list). */
  measure?: MeasurementType;
}

export interface ReadinessValue {
  score: number;
  band: "green" | "yellow" | "red";
  components: ReadinessComponent[];
  /**
   * v1.42 — the blend's own course over the window (oldest → newest, capped
   * to `SPARKLINE_MAX_POINTS`), read from what the nightly job persisted; see
   * `readReadinessHistory`. Attached by the derived dispatch for the surfaces
   * that show it, absent on the job's own compute. Additive.
   */
  series?: number[];
  /**
   * 1.50 — the local calendar day (`YYYY-MM-DD`, in the account's zone)
   * `score` belongs to. On a fresh blend it is today. Otherwise it is the
   * wake day of the last readiness the nightly job stored, and `score` is
   * that stored value, never a live blend of inputs from different days.
   * Additive.
   */
  asOfDay: string;
  /**
   * 1.50 — true when every input the account still delivers is from the
   * reader's own today: each vital (resting pulse, HRV, respiratory rate)
   * and the night the sleep score describes. An input last seen before
   * yesterday, or yesterday once the local morning is over, has gone quiet
   * and is left out of the blend rather than holding it stale; mood carries
   * no day and never counts. A blend that is not fresh is not a statement
   * about today: a surface shows no number, no band and no sentence for it,
   * only "last <score> on <asOfDay>", and no component carries a value.
   * Additive.
   */
  fresh: boolean;
}

/**
 * The readiness blend's history, without recomputing a single day.
 *
 * The nightly recovery job persists exactly this blend — `computeRecoveryScore`
 * delegates to `computeReadiness` verbatim — as the `COMPUTED`-source
 * `RECOVERY_SCORE` row. Those rows ARE the readiness score of each past night.
 * A device-native recovery row (WHOOP, Oura, Polar) shares the type but is the
 * vendor's number, not this blend, so the read is held to `COMPUTED`.
 */
export async function readReadinessHistory(
  userId: string,
  now: Date,
  windowDays: number,
): Promise<number[]> {
  const rows = await prisma.measurement.findMany({
    where: {
      userId,
      type: "RECOVERY_SCORE" satisfies MeasurementType,
      source: "COMPUTED",
      deletedAt: null,
      measuredAt: {
        gte: new Date(now.getTime() - windowDays * MS_PER_DAY),
        lte: now,
      },
    },
    select: { value: true },
    orderBy: { measuredAt: "desc" },
    take: SPARKLINE_MAX_POINTS,
  });
  return rows.map((row) => Math.round(row.value)).reverse();
}

function clamp100(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, Math.round(v)));
}

/**
 * Blend the present components with null-redistribution (the
 * `health-score.ts` pattern). Returns the composite + per-component
 * effective weights for the anatomy view. Pure.
 */
export function blendReadinessComponents(
  raw: Partial<Record<ReadinessBlendKey, number | null>>,
): { score: number; components: ReadinessComponent[] } {
  const keys = (Object.keys(READINESS_WEIGHTS) as ReadinessBlendKey[]).filter(
    (k) => raw[k] !== undefined,
  );
  const present = keys.filter((k) => raw[k] !== null);
  const totalBaseWeight = present.reduce((s, k) => s + READINESS_WEIGHTS[k], 0);
  const components: ReadinessComponent[] = keys.map((k) => ({
    key: k,
    value: raw[k] ?? null,
    weight:
      raw[k] === null || totalBaseWeight === 0
        ? 0
        : READINESS_WEIGHTS[k] / totalBaseWeight,
  }));
  let composite = 0;
  for (const c of components) {
    if (c.value !== null) composite += c.value * c.weight;
  }
  return { score: clamp100(composite), components };
}

// ── helpers ─────────────────────────────────────────────────────────────

/** A night vital as a scored part. */
function nightPart(
  v: NightVital,
  direction: "lower-better" | "higher-better",
): FactorRead {
  return {
    value: scoreDeviation(v.today, v.center, v.spread, direction),
    day: v.day,
    reading: { today: v.today, lastAt: v.lastAt, center: v.center },
    type: v.measure,
    source: "live",
    historyDays: v.historyNights,
  };
}

// ── compute ─────────────────────────────────────────────────────────────

export interface ReadinessOpts {
  windowDays?: number;
  now?: Date;
  /** Pre-probed coverage (shared across metrics in one request). */
  coverage?: RollupCoverageMap;
  /**
   * IANA timezone the "same day" grouping is keyed in, so a 23:30-local
   * reading lands on the correct readiness day, and the reader's "today"
   * that `fresh` is measured against. Omitted, the account's stored zone is
   * resolved (the production path); the sleep score reads the same zone.
   */
  tz?: string;
  /**
   * The nightly job's own compute: answer the live blend even when it is not
   * fresh, because that blend is what the job stores for the day. Every
   * display path leaves this off and gets the stored value of the named day
   * instead (`fresh`, `asOfDay`).
   */
  blendOnly?: boolean;
  /** 1.50 — a past day's parts: nothing read after `now`; implies `blendOnly`. */
  untilNow?: boolean;
}

/**
 * Compute the wellness/readiness index. Below `READINESS_MIN_COMPONENTS`
 * present components it returns `insufficient` (no 1-of-N headline).
 */
export async function computeReadiness(
  userId: string,
  profile: BaselineProfile,
  opts: ReadinessOpts = {},
): Promise<Derived<ReadinessValue>> {
  const windowDays = opts.windowDays ?? DEFAULT_WINDOW_DAYS;
  const now = opts.now ?? new Date();
  const tz = opts.tz ?? (await resolveUserTimezone(userId));
  const computedAt = nowProvenanceTimestamp(now);
  const coverage = opts.coverage ?? (await probeRollupCoverage(userId));
  const untilNow = opts.untilNow === true;
  const blendOnly = opts.blendOnly === true || untilNow;

  // One parts read per request: hot routes ask for readiness more than once.
  const parts = await memoizePerRequest(
    `readiness-parts:${userId}:${now.getTime()}:${windowDays}:${untilNow}:${tz}`,
    () =>
      readReadinessParts(userId, profile, {
        windowDays,
        now,
        coverage,
        tz,
        untilNow,
      }),
    { readsOnly: true },
  );
  const { rhr, hrv, resp, sleep, sleepNight, todayKey } = parts;
  const inputNames = parts.inputs.map((p) => p.input);
  const past = () => storedReadiness(userId, now, windowDays, tz, components);

  const raw = parts.raw;
  const { score: blended, components: blendParts } =
    blendReadinessComponents(raw);
  const dampers: ReadinessComponent[] = READINESS_DAMPER_KEYS.map((key) => ({
    key,
    value: parts[key].value,
    weight: 0,
  }));
  // A damper takes points off a blend and never adds any.
  const score = clamp100(
    blended - damperDeduction(dampers.map((d) => d.value)),
  );
  const components: ReadinessComponent[] = withReadings(
    [...blendParts, ...dampers],
    {
      reads: {
        rhr,
        hrv,
        respiratory: resp,
        load: parts.load,
        sleepDebt: parts.sleepDebt,
        temperature: parts.temperature,
        spo2: parts.spo2,
      },
      sleep: sleep.status === "ok" ? sleep.value : null,
      sleepNight,
      mood: raw.mood ?? null,
      today: todayKey,
    },
  ).map((c) => {
    const type = parts.measureOf[c.key];
    return type ? { ...c, measure: type } : c;
  });
  const blendCount = blendParts.length;
  const present = parts.inputs.filter((p) => p.value !== null);
  const presentCount = present.length;
  const missing = blendParts.filter((c) => c.value === null).map((c) => c.key);
  // The history depth of the deepest PRESENT part: the blend is at least as
  // well-backed as its best-supported contributor.
  const compositeHistoryDays = Math.max(0, ...present.map((p) => p.history));
  // DAY when any present input read the rollup tier, else live.
  const source: DerivedProvenanceSource =
    presentCount === 0
      ? "none"
      : present.some((p) => p.source === "DAY")
        ? "DAY"
        : "live";

  if (presentCount < READINESS_MIN_COMPONENTS) {
    return tooFewInputs(
      blendOnly ? null : await past(),
      deriveCoverage({
        requiredInputs: blendCount,
        presentInputs: presentCount,
        historyDays: 0,
        missing,
        fullHistoryDays: windowDays,
      }),
      { inputs: inputNames, source, windowDays, computedAt },
    );
  }

  const { coverage: cov, confidence } = deriveCoverage({
    requiredInputs: blendCount,
    presentInputs: presentCount,
    historyDays: compositeHistoryDays,
    missing,
    fullHistoryDays: windowDays,
  });
  const presentInputNames = present.map((p) => p.input);

  const blendDay = readinessFreshness({
    vitalDays: [rhr, hrv, resp]
      .filter((v) => v.value !== null)
      .map((v) => v.day),
    sleepNight,
    todayKey,
  });
  const fresh = blendDay.fresh;

  // Not fresh: the live blend mixes days, so no surface may print it. The
  // value that was computed for a day is the row the nightly job stored for
  // it; name that one, or nothing.
  const shown =
    fresh || blendOnly
      ? { score, asOfDay: blendDay.asOfDay, components }
      : await past();
  if (shown === null) {
    return buildInsufficient<ReadinessValue>({
      coverage: cov,
      provenance: { inputs: inputNames, source, windowDays, computedAt },
      reason: "not_fresh",
    });
  }

  return buildOk<ReadinessValue>({
    value: {
      score: shown.score,
      band: bandForScoreKind("readiness", shown.score),
      components: shown.components,
      asOfDay: shown.asOfDay,
      fresh,
    },
    coverage: cov,
    confidence,
    provenance: {
      inputs: presentInputNames.length > 0 ? presentInputNames : inputNames,
      source,
      windowDays,
      computedAt,
    },
  });
}

interface PartsContext {
  windowDays: number;
  now: Date;
  coverage: RollupCoverageMap;
  tz: string;
  untilNow: boolean;
}

/** One blended part's provenance: what it read and how deep its history is. */
interface PartInput {
  key: ReadinessBlendKey;
  input: string;
  value: number | null;
  history: number;
  source: DerivedProvenanceSource;
}

/**
 * Read every readiness part for one day. Resting pulse and HRV come from the
 * night when the device has a baseline of nights and the night is current,
 * else from the day (HRV: RMSSD, then SDNN). A part that has gone quiet is
 * left out like a missing one.
 */
async function readReadinessParts(
  userId: string,
  profile: BaselineProfile,
  ctx: PartsContext,
) {
  const { windowDays, now, coverage, tz, untilNow } = ctx;
  const asked = new Set(readinessPartsFor(await resolveModuleMap(userId)));
  const todayKey = userDayKey(now, tz);
  const hour = hourInTz(now, tz);
  const day =
    (type: MeasurementType, direction: "lower-better" | "higher-better") =>
    () =>
      scoreVitalAgainstBaseline(userId, profile, type, {
        windowDays,
        now,
        coverage,
        tz,
        untilNow,
        score: (t, c, s) => scoreDeviation(t, c, s, direction),
      });
  // The account's one HRV measure (`hrv-measure.ts`): the night and the day
  // read only that one, so an account with RMSSD never scores SDNN.
  const [hrvMeasure, priorityJson] = await Promise.all([
    readPrimaryHrvMeasure(userId, coverage),
    loadUserSourcePriority(userId),
  ]);
  // One read of the sleep rows serves the sleep score and the nights the
  // night measures are read in; one statement then reads every night
  // measure (HRV, pulse, the dampers'). A type without a live reading is
  // not asked for.
  const sleepRows = await readSleepRowsFor(
    userId,
    now,
    Math.max(READINESS_NIGHT_READ_MS / MS_PER_DAY, windowDays),
    untilNow ? now : undefined,
  );
  const nights = readinessNights(sleepRows, tz, priorityJson);
  const nightMeasures = [
    hrvMeasure,
    "PULSE",
    ...TEMPERATURE_DAMPER_LADDER,
    "OXYGEN_SATURATION",
  ].filter((t): t is MeasurementType => t !== null && coverage.has(t));
  // The night and load reads are additions to the blend: a failed read
  // leaves their parts out (the day values stand in), never the score. They
  // are one statement, so a failed night read drops the load part as well.
  const [nightRead, resp, sleep, mood] = await Promise.all([
    readNightVitals(userId, nights, nightMeasures, now).catch(() => {
      annotate({ meta: { readinessNightReadFailed: true } });
      return null;
    }),
    day("RESPIRATORY_RATE", "lower-better")(),
    computeSleepScore(userId, profile, {
      windowDays,
      now,
      tz,
      priorityJson,
      rows: sleepRows,
      ...(untilNow ? { until: now } : {}),
    }),
    asked.has("mood")
      ? readMoodStability(userId, windowDays, now, tz, untilNow)
      : { value: null, historyDays: 0 },
  ]);
  const night = nightRead?.vitals ?? new Map<MeasurementType, NightVital>();
  const load: FactorRead = nightRead
    ? loadFactorOf(nightRead.load, todayKey)
    : { value: null, day: null, reading: null };
  const dampers = await readDampers(userId, profile, ctx, night, {
    todayKey,
    hour,
    latest: nightRead?.latest ?? new Map(),
  });
  const current = (v: NightVital | undefined): v is NightVital =>
    isCurrentNight(v, todayKey, hour);
  const nightRhr = night.get("PULSE");
  const nightHrv = hrvMeasure ? night.get(hrvMeasure) : undefined;
  const rhr = current(nightRhr)
    ? nightPart(nightRhr, "lower-better")
    : await day("RESTING_HEART_RATE", "lower-better")();
  const hrv = current(nightHrv)
    ? nightPart(nightHrv, "higher-better")
    : await day(hrvMeasure ?? HRV_MEASURES[0], "higher-better")();
  const sleepNight = dropQuietInputs(
    [rhr, hrv, resp, dampers.temperature, dampers.spo2],
    asked.has("sleep") && sleep.status === "ok" ? sleep.value.night : null,
    todayKey,
    hour,
  );
  const sleepDebt = sleepDebtFactor(nights, profile.ageYears, todayKey);
  const sleepValue =
    sleep.status === "ok" && sleepNight !== null ? sleep.value.score : null;
  const vital = (key: ReadinessBlendKey, read: FactorRead, input: string) => ({
    key,
    input: read.type ?? input,
    value: read.value,
    history: read.historyDays ?? 0,
    source: read.source ?? "live",
  });
  const blend: PartInput[] = [
    vital("rhr", rhr, "RESTING_HEART_RATE"),
    vital("hrv", hrv, hrvMeasure ?? HRV_MEASURES[0]),
    {
      key: "sleep",
      input: "SLEEP_DURATION",
      value: sleepValue,
      history: sleep.status === "ok" ? sleep.coverage.historyDays : 0,
      source: sleep.provenance.source,
    },
    vital("respiratory", resp, "RESPIRATORY_RATE"),
    {
      key: "mood",
      input: "MOOD",
      value: mood.value,
      history: mood.historyDays,
      source: "live",
    },
    vital("load", load, "TRAINING_LOAD"),
    vital("sleepDebt", sleepDebt, "SLEEP_DEBT"),
  ];
  const inputs = blend.filter((p) => asked.has(p.key));
  const raw: Partial<Record<ReadinessBlendKey, number | null>> =
    Object.fromEntries(inputs.map((p) => [p.key, p.value]));
  const measureOf: Partial<Record<ReadinessComponentKey, MeasurementType>> = {
    rhr: rhr.type,
    hrv: hrv.type,
    temperature: dampers.temperature.type,
  };
  return {
    todayKey,
    rhr,
    hrv,
    resp,
    sleep,
    sleepNight,
    load,
    sleepDebt,
    temperature: dampers.temperature,
    spo2: dampers.spo2,
    raw,
    inputs,
    measureOf,
  };
}

/**
 * Too few inputs left to blend once the quiet ones dropped out (after local
 * noon yesterday's readings all have). A surface keeps "last N on D" from
 * the stored row all day rather than losing the tile; without a stored day,
 * or for the nightly job's own blend, there is nothing to show.
 */
function tooFewInputs(
  last: {
    score: number;
    asOfDay: string;
    components: ReadinessComponent[];
  } | null,
  { coverage, confidence }: ReturnType<typeof deriveCoverage>,
  provenance: Parameters<typeof buildOk>[0]["provenance"],
): Derived<ReadinessValue> {
  if (last === null) {
    return buildInsufficient<ReadinessValue>({
      coverage,
      provenance,
      reason: "insufficient_components",
    });
  }
  return buildOk<ReadinessValue>({
    value: {
      score: last.score,
      band: bandForScoreKind("readiness", last.score),
      components: last.components,
      asOfDay: last.asOfDay,
      fresh: false,
    },
    coverage,
    confidence,
    provenance,
  });
}

/**
 * Leave an input that has gone quiet out of the blend like a missing one, so
 * a sensor the account stopped wearing lowers the coverage instead of
 * holding readiness stale for the rest of the window. Clears each quiet
 * vital in place and answers the sleep night that still counts, or null.
 */
function dropQuietInputs(
  vitals: { value: number | null; day: string | null }[],
  night: string | null,
  todayKey: string,
  localHour: number,
): string | null {
  const quiet = (day: string | null) =>
    readinessInputAge(day, todayKey, localHour) === "quiet";
  for (const vital of vitals) {
    if (vital.value !== null && quiet(vital.day)) {
      vital.value = null;
      vital.day = null;
    }
  }
  return night !== null && !quiet(night) ? night : null;
}

/**
 * A stale readiness as surfaces show it: the score stored for its day, that
 * day, and every component listed without a value (the stored row keeps no
 * breakdown, and today's contributors are not that day's). Null when no
 * stored day before today exists to name.
 */
async function storedReadiness(
  userId: string,
  now: Date,
  windowDays: number,
  tz: string,
  components: ReadinessComponent[],
): Promise<{
  score: number;
  asOfDay: string;
  components: ReadinessComponent[];
} | null> {
  const last = await readLastStoredReadiness(
    userId,
    now,
    windowDays,
    tz,
    userDayKey(now, tz),
  );
  if (last === null) return null;
  return {
    score: last.score,
    asOfDay: last.day,
    components: components.map((c) => ({ key: c.key, value: null, weight: 0 })),
  };
}

/**
 * The last readiness the nightly job stored for a day before today, with
 * the local wake day it belongs to (the day the day view shows it on). Null
 * when none is in the window.
 *
 * Never today's row (the nightly job files yesterday's blend under today's
 * wake day). A row's wake day is its stamp plus one day (`wakeDayKeyOf`),
 * so a wake day before today is a stamp before the start of today minus a
 * day. Read once per request (the hot routes compute readiness twice).
 */
async function readLastStoredReadiness(
  userId: string,
  now: Date,
  windowDays: number,
  tz: string,
  todayKey: string,
): Promise<{ score: number; day: string } | null> {
  const read = () =>
    prisma.measurement.findFirst({
      where: {
        userId,
        type: "RECOVERY_SCORE" satisfies MeasurementType,
        source: "COMPUTED",
        deletedAt: null,
        measuredAt: {
          gte: new Date(now.getTime() - windowDays * MS_PER_DAY),
          lt: startOfLocalDayKey(shiftDateKey(todayKey, -1), tz),
        },
      },
      select: { value: true, measuredAt: true, source: true },
      orderBy: { measuredAt: "desc" },
    });
  const key = `readiness-stored:${userId}:${now.getTime()}:${windowDays}:${tz}`;
  const row = await memoizePerRequest(key, read, { readsOnly: true });
  if (!row || !Number.isFinite(row.value)) return null;
  return {
    score: clamp100(row.value),
    day: wakeDayKeyOf(row.measuredAt, row.source, tz),
  };
}

/**
 * Which day a blend rests on, and whether that day is today. Every counted
 * vital's scored day and the sleep score's night (its wake day) are dated;
 * `asOfDay` is the oldest of them, so a blend is fresh exactly when that
 * oldest day is the reader's today. A counted vital without a day cannot
 * vouch for today and makes the blend stale. Pure; exported for tests.
 */
export function readinessFreshness(args: {
  vitalDays: readonly (string | null)[];
  sleepNight: string | null;
  todayKey: string;
}): { asOfDay: string; fresh: boolean } {
  const days = [...args.vitalDays];
  if (args.sleepNight !== null) days.push(args.sleepNight);
  const dated = days.filter((d): d is string => d !== null);
  if (dated.length === 0) return { asOfDay: args.todayKey, fresh: false };
  const asOfDay = dated.reduce((a, b) => (b < a ? b : a));
  return {
    asOfDay,
    fresh: dated.length === days.length && asOfDay === args.todayKey,
  };
}

/**
 * Mood stability over the window — reads daily-mean mood and feeds the
 * shipped `computeMoodStability` (0..100, higher = steadier). Null below
 * the stability floor.
 */
async function readMoodStability(
  userId: string,
  windowDays: number,
  now: Date,
  tz: string,
  untilNow = false,
): Promise<{ value: number | null; historyDays: number }> {
  const since = new Date(now.getTime() - windowDays * MS_PER_DAY);
  const logged = untilNow ? { gte: since, lte: now } : { gte: since };
  // Newest first, so the cap drops the oldest entries, never today's.
  const rows = await prisma.moodEntry.findMany({
    where: { userId, deletedAt: null, moodLoggedAt: logged },
    orderBy: { moodLoggedAt: "desc" },
    take: 2000,
    select: { score: true, moodLoggedAt: true },
  });
  if (rows.length === 0) return { value: null, historyDays: 0 };
  // Collapse to daily means keyed by dayOffset (newest = 0), matching the
  // mood-aggregate DailyPoint shape. A day is the reader's local day, not a
  // rolling 24 hours back from now.
  const todayKey = userDayKey(now, tz);
  const byDay = new Map<number, { sum: number; count: number }>();
  for (const r of rows) {
    const offset = daysBetweenDateKeys(
      userDayKey(r.moodLoggedAt, tz),
      todayKey,
    );
    const acc = byDay.get(offset) ?? { sum: 0, count: 0 };
    acc.sum += r.score;
    acc.count += 1;
    byDay.set(offset, acc);
  }
  const daily = [...byDay.entries()].map(([dayOffset, acc]) => ({
    dayOffset,
    value: acc.sum / acc.count,
  }));
  const stability = computeMoodStability(daily);
  return {
    value: stability ? stability.score : null,
    historyDays: daily.length,
  };
}
