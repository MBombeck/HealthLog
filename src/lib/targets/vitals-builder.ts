import { adultReferencesApply } from "@/lib/analytics/classifications";
import { isWindowSufficient } from "@/lib/analytics/window-confidence";
import {
  classifyBMI,
  classifyBodyFat,
  classifyBP,
  classifySteps,
  bmiOf,
  getStepsRange,
  getWeightRange,
  heightSquaredM2,
} from "@/lib/analytics/classifications";
import { resolveThresholdOverride } from "@/lib/analytics/effective-range";
import { isBpReadingInTarget } from "@/lib/analytics/bp-in-target";
import {
  BP_SCHEME,
  bpTargetsForAge,
  bpUnremarkable,
} from "@/lib/analytics/bp-targets";
import { pairByTimestamp } from "@/lib/analytics/correlations";
import {
  classifyPulseByTarget,
  defaultRestingPulseTarget,
  type RestingPulseTarget,
} from "@/lib/analytics/pulse-targets";
import {
  mergeRestingWithProxy,
  type PulseSample,
} from "@/lib/analytics/resting-pulse";
import {
  getBodyFatTargetRange,
  type TrafficRange,
} from "@/lib/analytics/value-bands";
import { binaryReferenceSex, type ProfileSex } from "@/lib/profile/sex";
import type { CumulativeDayTotal } from "@/lib/measurements/cumulative-day-totals";
import { userDayKey } from "@/lib/tz/resolver";
import {
  makeRangeClassifier,
  rollupConsistency,
  rollupConsistencyFromDays,
  rollupFromDayMap,
} from "./consistency";
import type {
  DayBand,
  TargetItem,
  TargetMeasurement,
  TargetTrend,
  TargetValueByType,
} from "./types";

export interface BloodPressureTargetRange {
  sysLow: number;
  sysHigh: number;
  diaLow: number;
  diaHigh: number;
}

interface VitalTargetsInput {
  /** The last thirty days of every vital type except `PULSE` and steps. */
  recentMeasurements: TargetMeasurement[];
  /**
   * The step totals of the last thirty local days, oldest first
   * (`readCanonicalCumulativeDayTotals`): a step reading is a part of a day,
   * so the strip and the trend are read from days, as the headline is.
   */
  stepDays: ReadonlyArray<
    Pick<CumulativeDayTotal, "dateKey" | "total" | "running">
  >;
  /**
   * The resting-pulse proxy over the same thirty days, one point per local
   * day, folded from raw `PULSE` in Postgres (`readRestingPulseProxy`). Raw
   * heart rate is never read here: a watch that records it once a minute puts
   * 43 000 readings in thirty days, and the card needs one figure per day.
   */
  restingPulseProxy: PulseSample[];
  latestByType: TargetValueByType;
  average30ByType: TargetValueByType;
  heightCm: number | null;
  age: number | null;
  /** Sex as stored, `OTHER` included; narrowed per formula below. */
  gender: ProfileSex;
  timezone: string;
  now: Date;
  /**
   * v1.34 — the user's own weight band from `User.thresholdsJson`, in kg.
   * When present it replaces the WHO BMI band on the weight card and the
   * card's source reads "Custom", matching how the glucose builder has
   * always treated a user override. `null` keeps the height-derived band.
   */
  weightTargetOverride: { min: number; max: number } | null;
  /**
   * The user's own blood-pressure band from `User.thresholdsJson`
   * (`resolveBpTargetOverride`). When present it replaces the age-based ESH
   * band on the card, its in-target share and its seven-day strip, and the
   * source reads "Custom" — the same rule as the weight override above. The
   * ESH classification of the latest reading stays guideline-derived: it
   * names a category, not a goal. Absent or `null` keeps the age band.
   */
  bpTargetOverride?: BloodPressureTargetRange | null;
  /**
   * The record's own goals from `User.thresholdsJson`, read where no adult
   * default applies: the body-fat and step cards under 18, and a
   * blood-pressure side without a pair (an own systolic goal where no default
   * fills in the diastolic one).
   */
  thresholdsJson?: unknown;
  /** `takesBpMedication`; absent where the caller does not know. */
  takesBpMedication?: boolean;
  /**
   * The user's own resting-pulse band from `User.thresholdsJson`, resolved
   * through `getEffectiveRange` (wings included). When present it replaces the
   * normal range for the age on the card, its classification and its seven-day
   * strip, and the source reads "Custom". Absent or `null` keeps the default.
   */
  pulseTargetOverride?: TrafficRange | null;
  /**
   * Whether the adult WHO weight and BMI cut-offs grade this record
   * (`whoWeightBandsApply`, through `weightTargetFor`): not for a child's
   * record, nor in a pregnancy. Without them the weight card keeps only the
   * record's own target, the BMI card names no band, and neither names a
   * category. Absent means they do.
   */
  whoWeightBands?: boolean;
}

export interface VitalTargetsResult {
  targets: TargetItem[];
  /** The band both sides are judged by; null while one of them has none. */
  bpRange: BloodPressureTargetRange | null;
  /** The diastolic band beside the blood-pressure card's systolic one. */
  bpDiastolicRange: { min: number; max: number } | null;
}

function computeTrend(
  recentMeasurements: TargetMeasurement[],
  type: TargetMeasurement["type"],
): TargetTrend {
  return trendOf(
    recentMeasurements
      .filter((measurement) => measurement.type === type)
      .sort((a, b) => a.measuredAt.getTime() - b.measuredAt.getTime())
      .map((measurement) => measurement.value),
  );
}

/** The later half of `data` (oldest first) against the earlier one. */
function trendOf(data: readonly number[]): TargetTrend {
  if (data.length < 4) return null;

  const mid = Math.floor(data.length / 2);
  const firstHalf = data.slice(0, mid);
  const secondHalf = data.slice(mid);
  const averageFirst =
    firstHalf.reduce((sum, value) => sum + value, 0) / firstHalf.length;
  const averageSecond =
    secondHalf.reduce((sum, value) => sum + value, 0) / secondHalf.length;
  const difference = averageSecond - averageFirst;
  const threshold = averageFirst * 0.02;
  if (difference > threshold) return "up";
  if (difference < -threshold) return "down";
  return "stable";
}

function buildBpPairsByDay(
  recentMeasurements: TargetMeasurement[],
  bpRange: BloodPressureTargetRange | null,
  timezone: string,
): Map<string, DayBand | null> {
  if (!bpRange) return new Map();
  const systolicByDay = new Map<string, Array<{ date: Date; value: number }>>();
  const diastolicByDay = new Map<
    string,
    Array<{ date: Date; value: number }>
  >();
  for (const measurement of recentMeasurements) {
    if (measurement.type === "BLOOD_PRESSURE_SYS") {
      const key = userDayKey(measurement.measuredAt, timezone);
      const points = systolicByDay.get(key) ?? [];
      points.push({ date: measurement.measuredAt, value: measurement.value });
      systolicByDay.set(key, points);
    } else if (measurement.type === "BLOOD_PRESSURE_DIA") {
      const key = userDayKey(measurement.measuredAt, timezone);
      const points = diastolicByDay.get(key) ?? [];
      points.push({ date: measurement.measuredAt, value: measurement.value });
      diastolicByDay.set(key, points);
    }
  }

  const bands = new Map<string, DayBand | null>();
  const dayKeys = new Set([...systolicByDay.keys(), ...diastolicByDay.keys()]);
  for (const key of dayKeys) {
    const pairs = pairByTimestamp(
      systolicByDay.get(key) ?? [],
      diastolicByDay.get(key) ?? [],
      5 * 60 * 1000,
    );
    if (pairs.length === 0) {
      bands.set(key, null);
      continue;
    }
    const inTargetCount = pairs.filter((pair) =>
      isBpReadingInTarget(pair.a, pair.b, bpRange),
    ).length;
    bands.set(
      key,
      inTargetCount === pairs.length
        ? "in"
        : inTargetCount > 0
          ? "near"
          : "out",
    );
  }
  return bands;
}

/** The category and colour a card shows, without the severity. */
function categoryOf({ category, color }: { category: string; color: string }) {
  return { category, color };
}

/** The user's own resting-pulse band, labelled Custom, else the default. */
function pulseTargetFor(
  override: TrafficRange | null,
  age: number | null,
): RestingPulseTarget {
  return override
    ? { ...override, source: "Custom" }
    : defaultRestingPulseTarget(age);
}

/** The trend and the week strip of the step card, from its days' totals. */
function judgeStepDays(
  days: VitalTargetsInput["stepDays"],
  range: { min: number; max: number } | null,
  clock: { timezone: string; now: Date },
) {
  return {
    // A day still running is part of a total and would read as a fall.
    trend: trendOf(days.filter((day) => !day.running).map((day) => day.total)),
    consistency: rollupConsistencyFromDays({
      byDay: new Map(
        days.map((day) => [day.dateKey, { sum: day.total, count: 1 }]),
      ),
      readingCount: days.length,
      classify: makeRangeClassifier(range),
      ...clock,
    }),
  };
}

/**
 * The blood-pressure card, and the share of pairs inside the band beside it
 * where both sides have one.
 */
function buildBloodPressureCards({
  recentMeasurements,
  latestByType,
  average30ByType,
  age,
  timezone,
  now,
  bpTargetOverride,
  thresholdsJson,
  takesBpMedication,
}: Pick<
  VitalTargetsInput,
  | "recentMeasurements"
  | "latestByType"
  | "average30ByType"
  | "age"
  | "timezone"
  | "now"
  | "bpTargetOverride"
  | "thresholdsJson"
  | "takesBpMedication"
>): VitalTargetsResult {
  const targets: TargetItem[] = [];
  const consistencyClock = { timezone, now };
  const bpRange =
    bpTargetOverride ?? (age != null ? bpTargetsForAge(age) : null);
  const ownSys = resolveThresholdOverride(thresholdsJson, "BLOOD_PRESSURE_SYS");
  const ownDia = resolveThresholdOverride(thresholdsJson, "BLOOD_PRESSURE_DIA");
  const bpPairsByDay = buildBpPairsByDay(recentMeasurements, bpRange, timezone);
  const ownBp = bpTargetOverride ?? ownSys ?? ownDia;
  let bpClassification: TargetItem["classification"] = null;
  if (
    adultReferencesApply(age) &&
    average30ByType.BLOOD_PRESSURE_SYS != null &&
    average30ByType.BLOOD_PRESSURE_DIA != null
  ) {
    const classification = classifyBP(
      average30ByType.BLOOD_PRESSURE_SYS,
      average30ByType.BLOOD_PRESSURE_DIA,
    );
    bpClassification = {
      category: classification.category,
      color: classification.color,
    };
  }
  targets.push({
    type: "BLOOD_PRESSURE",
    label: "serverText.targetLabels.bloodPressure",
    current: latestByType.BLOOD_PRESSURE_SYS ?? null,
    average30: average30ByType.BLOOD_PRESSURE_SYS ?? null,
    trend: computeTrend(recentMeasurements, "BLOOD_PRESSURE_SYS"),
    unit: "mmHg",
    range: bpRange ? { min: bpRange.sysLow, max: bpRange.sysHigh } : ownSys,
    unremarkableMin:
      bpRange && !ownBp
        ? bpUnremarkable("sys", takesBpMedication).unremarkableMin
        : undefined,
    classification: bpClassification,
    source: ownBp ? "Custom" : BP_SCHEME,
    ...rollupFromDayMap({
      dayBandByKey: bpPairsByDay,
      ...consistencyClock,
    }),
  });

  if (bpRange) {
    const systolicPoints = recentMeasurements
      .filter((measurement) => measurement.type === "BLOOD_PRESSURE_SYS")
      .map((measurement) => ({
        date: measurement.measuredAt,
        value: measurement.value,
      }));
    const diastolicPoints = recentMeasurements
      .filter((measurement) => measurement.type === "BLOOD_PRESSURE_DIA")
      .map((measurement) => ({
        date: measurement.measuredAt,
        value: measurement.value,
      }));
    const pairs = pairByTimestamp(
      systolicPoints,
      diastolicPoints,
      5 * 60 * 1000,
    );
    const inTargetCount = pairs.filter((pair) =>
      isBpReadingInTarget(pair.a, pair.b, bpRange),
    ).length;
    const rate = isWindowSufficient(pairs.length)
      ? Math.round((inTargetCount / pairs.length) * 100 * 10) / 10
      : null;
    targets.push({
      type: "BLOOD_PRESSURE_IN_TARGET",
      label: "serverText.targetLabels.bloodPressureOnTarget",
      current: rate,
      average30: rate,
      trend: null,
      unit: "%",
      range: { min: 70, max: 100 },
      classification:
        rate != null
          ? rate >= 70
            ? { category: "Good", color: "var(--success)" }
            : rate >= 40
              ? { category: "Moderate", color: "var(--dracula-yellow)" }
              : { category: "Low", color: "var(--destructive)" }
          : null,
      source: BP_SCHEME,
      ...rollupFromDayMap({
        dayBandByKey: bpPairsByDay,
        ...consistencyClock,
      }),
    });
  }

  return {
    targets,
    bpRange,
    bpDiastolicRange: bpRange
      ? { min: bpRange.diaLow, max: bpRange.diaHigh }
      : ownDia,
  };
}

export function buildVitalTargets({
  recentMeasurements,
  stepDays,
  restingPulseProxy,
  latestByType,
  average30ByType,
  heightCm,
  age,
  gender,
  timezone,
  now,
  weightTargetOverride,
  bpTargetOverride = null,
  thresholdsJson = null,
  takesBpMedication,
  pulseTargetOverride = null,
  whoWeightBands = true,
}: VitalTargetsInput): VitalTargetsResult {
  const targets: TargetItem[] = [];
  const consistencyClock = { timezone, now };
  // The BP / pulse / body-fat tables are published for two groups and have
  // no third row. Narrow once, here, where that is true — each helper
  // answers a null with a neutral value, never with one of the two sides.
  const referenceSex = binaryReferenceSex(gender);
  // Without the adult references a card shows its reading and, where the
  // person set one, their own goal.
  const adult = adultReferencesApply(age);

  // A user-set target outranks the WHO BMI band; the BMI category stays
  // WHO-derived (a reference fact, not a goal). None in a pregnancy.
  const whoHeightCm = whoWeightBands ? heightCm : null;
  const weightRange =
    weightTargetOverride ?? (whoHeightCm ? getWeightRange(whoHeightCm) : null);
  let weightClassification: TargetItem["classification"] = null;
  if (latestByType.WEIGHT != null && whoHeightCm) {
    const classification = classifyBMI(bmiOf(latestByType.WEIGHT, whoHeightCm));
    weightClassification = {
      category: classification.category,
      color: classification.color,
    };
  }
  targets.push({
    type: "WEIGHT",
    label: "serverText.targetLabels.weight",
    current: latestByType.WEIGHT ?? null,
    average30: average30ByType.WEIGHT ?? null,
    trend: computeTrend(recentMeasurements, "WEIGHT"),
    unit: "kg",
    range: weightRange,
    classification: weightClassification,
    source: weightTargetOverride ? "Custom" : "WHO BMI",
    ...rollupConsistency({
      events: recentMeasurements.filter(
        (measurement) => measurement.type === "WEIGHT",
      ),
      classify: makeRangeClassifier(weightRange),
      ...consistencyClock,
    }),
  });

  const bloodPressure = buildBloodPressureCards({
    recentMeasurements,
    latestByType,
    average30ByType,
    age,
    timezone,
    now,
    bpTargetOverride,
    thresholdsJson,
    takesBpMedication,
  });
  targets.push(...bloodPressure.targets);

  const pulseTarget = pulseTargetFor(pulseTargetOverride, age);
  const restingResolved = mergeRestingWithProxy({
    restingSamples: recentMeasurements
      .filter((measurement) => measurement.type === "RESTING_HEART_RATE")
      .map((measurement) => ({
        measuredAt: measurement.measuredAt,
        value: measurement.value,
      })),
    proxySamples: restingPulseProxy,
    dayKeyOf: (date) => userDayKey(date, timezone),
  });
  const restingEvents = restingResolved.series;
  const restingCurrent =
    restingEvents.length > 0
      ? restingEvents[restingEvents.length - 1].value
      : null;
  const restingAverage =
    restingEvents.length > 0
      ? Math.round(
          (restingEvents.reduce((sum, event) => sum + event.value, 0) /
            restingEvents.length) *
            10,
        ) / 10
      : null;
  const pulseClassification: TargetItem["classification"] =
    restingCurrent != null
      ? categoryOf(classifyPulseByTarget(restingCurrent, pulseTarget))
      : null;
  const pulseRange = { min: pulseTarget.greenMin, max: pulseTarget.greenMax };
  let restingTrend: TargetTrend = null;
  if (restingEvents.length >= 4) {
    const sorted = [...restingEvents].sort(
      (a, b) => a.measuredAt.getTime() - b.measuredAt.getTime(),
    );
    const mid = Math.floor(sorted.length / 2);
    const averageFirst =
      sorted.slice(0, mid).reduce((sum, event) => sum + event.value, 0) / mid;
    const averageSecond =
      sorted.slice(mid).reduce((sum, event) => sum + event.value, 0) /
      (sorted.length - mid);
    const difference = averageSecond - averageFirst;
    const threshold = averageFirst * 0.02;
    restingTrend =
      difference > threshold
        ? "up"
        : difference < -threshold
          ? "down"
          : "stable";
  }
  targets.push({
    type: "PULSE",
    label: "serverText.targetLabels.restingPulse",
    current: restingCurrent,
    average30: restingAverage,
    trend: restingTrend,
    unit: "bpm",
    range: pulseRange,
    unremarkableMin: pulseTarget.unremarkableMin,
    classification: pulseClassification,
    source:
      restingResolved.which === "proxy"
        ? `${pulseTarget.source} (estimated from heart rate)`
        : pulseTarget.source,
    ...rollupConsistency({
      events: restingEvents,
      classify: makeRangeClassifier(pulseRange, {
        orangeMin: pulseTarget.orangeMin,
        orangeMax: pulseTarget.orangeMax,
        unremarkableMin: pulseTarget.unremarkableMin,
      }),
      ...consistencyClock,
    }),
  });

  if (heightCm) {
    const heightSquared = heightSquaredM2(heightCm);
    const latestWeight = latestByType.WEIGHT ?? null;
    const currentBmi =
      latestWeight != null
        ? Math.round((latestWeight / heightSquared) * 10) / 10
        : null;
    const averageWeight = average30ByType.WEIGHT ?? null;
    const averageBmi =
      averageWeight != null
        ? Math.round((averageWeight / heightSquared) * 10) / 10
        : null;
    let bmiClassification: TargetItem["classification"] = null;
    if (currentBmi != null && whoHeightCm) {
      const classification = classifyBMI(currentBmi);
      bmiClassification = {
        category: classification.category,
        color: classification.color,
      };
    }
    const bmiRange = whoHeightCm ? { min: 18.5, max: 24.9 } : null;
    targets.push({
      type: "BMI",
      label: "serverText.targetLabels.bmi",
      current: currentBmi,
      average30: averageBmi,
      trend: computeTrend(recentMeasurements, "WEIGHT"),
      unit: "kg/m²",
      range: bmiRange,
      classification: bmiClassification,
      source: "WHO",
      ...rollupConsistency({
        events: recentMeasurements
          .filter((measurement) => measurement.type === "WEIGHT")
          .map((measurement) => ({
            measuredAt: measurement.measuredAt,
            value: measurement.value / heightSquared,
          })),
        classify: makeRangeClassifier(bmiRange),
        ...consistencyClock,
      }),
    });
  }

  let bodyFatClassification: TargetItem["classification"] = null;
  if (latestByType.BODY_FAT != null && age != null && adult) {
    const classification = classifyBodyFat(
      latestByType.BODY_FAT,
      referenceSex,
      age,
    );
    bodyFatClassification = {
      category: classification.category,
      color: classification.color,
    };
  }
  const bodyFatRange = !adult
    ? resolveThresholdOverride(thresholdsJson, "BODY_FAT")
    : age != null
      ? getBodyFatTargetRange(referenceSex)
      : null;
  targets.push({
    type: "BODY_FAT",
    label: "serverText.targetLabels.bodyFat",
    current: latestByType.BODY_FAT ?? null,
    average30: average30ByType.BODY_FAT ?? null,
    trend: computeTrend(recentMeasurements, "BODY_FAT"),
    unit: "%",
    range: bodyFatRange,
    classification: bodyFatClassification,
    source: adult ? "ACE" : "Custom",
    ...rollupConsistency({
      events: recentMeasurements.filter(
        (measurement) => measurement.type === "BODY_FAT",
      ),
      classify: makeRangeClassifier(bodyFatRange),
      ...consistencyClock,
    }),
  });

  const stepsRange = adult
    ? getStepsRange()
    : resolveThresholdOverride(thresholdsJson, "ACTIVITY_STEPS");
  let stepsClassification: TargetItem["classification"] = null;
  if (adult && average30ByType.ACTIVITY_STEPS != null) {
    const classification = classifySteps(average30ByType.ACTIVITY_STEPS);
    stepsClassification = {
      category: classification.category,
      color: classification.color,
    };
  }
  const stepVerdict = judgeStepDays(stepDays, stepsRange, consistencyClock);
  targets.push({
    type: "ACTIVITY_STEPS",
    label: "serverText.targetLabels.stepsPerDay",
    current: latestByType.ACTIVITY_STEPS ?? null,
    average30: average30ByType.ACTIVITY_STEPS ?? null,
    trend: stepVerdict.trend,
    unit: "steps",
    range: stepsRange,
    classification: stepsClassification,
    source: adult ? "Saint-Maurice JAMA 2020" : "Custom",
    ...stepVerdict.consistency,
  });

  return {
    targets,
    bpRange: bloodPressure.bpRange,
    bpDiastolicRange: bloodPressure.bpDiastolicRange,
  };
}
