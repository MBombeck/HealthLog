/**
 * v1.10.0 — catalogue metric #9: BMI from weight + height.
 *
 * `computeBmi(userId, profile, opts)` derives body-mass index from the
 * latest `WEIGHT` reading and the profile `heightCm`, as the fallback for
 * users whose device never sent a `BODY_MASS_INDEX` row. When a device BMI
 * exists it is preferred upstream via the source ladder; this metric fills
 * the gap for manual / scale-only data.
 *
 *   - **bmi** = kg ÷ m² (exact).
 *   - **band** — WHO classification placed on the green/yellow/red
 *     vocabulary: 18.5–24.9 normal (green); 25–29.9 overweight OR < 18.5
 *     underweight (yellow); ≥ 30 obese (red).
 *   - **category** — the WHO label (underweight / normal / overweight /
 *     obese) for the framing line.
 *
 * Standard: WHO BMI classification (WHO Technical Report Series 894, 2000,
 * "Obesity: preventing and managing the global epidemic"). BMI is a
 * population screen, not a body-composition measure — `BODY_FAT` /
 * `MUSCLE_MASS` are richer where available.
 *
 * Server-only — reads the weight card's headline and daily means; height
 * comes from the caller's profile. The classification helper is exported pure for the
 * unit tests.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { pregnancyContextActive } from "@/lib/cycle/pregnancy-context";
import { DEFAULT_TIMEZONE } from "@/lib/tz/resolver";
import {
  bmiOf,
  classifyBMI,
  whoWeightBandsApply,
  type BmiClassification,
} from "@/lib/analytics/classifications";
import { readLatestCanonical } from "@/lib/measurements/latest-canonical";
import { probeRollupCoverage } from "@/lib/rollups/measurement-coverage";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import {
  buildInsufficient,
  buildOk,
  deriveCoverage,
  nowProvenanceTimestamp,
} from "./coverage";
import { readDayMeanSeries, type BaselineProfile } from "./baseline";
import { SPARKLINE_MAX_POINTS, type Derived } from "./types";
import { roundTo } from "@/lib/stats/central";

const WEIGHT_TYPE: MeasurementType = "WEIGHT";
/** A weight reading older than this no longer reflects current BMI. */
const DEFAULT_WINDOW_DAYS = 90;

/** Green/yellow/red placement, same vocabulary as the design-system tokens. */
export type BmiBand = "green" | "yellow" | "red";
/** WHO weight-status category. */
export type BmiCategory = "underweight" | "normal" | "overweight" | "obese";

/** The successful `value` payload for the BMI metric. */
export interface BmiValue {
  /** Body-mass index (kg/m²). */
  bmi: number;
  /**
   * WHO weight-status category; null where the adult cut-offs do not
   * describe the record (`whoWeightBandsApply`: a child's record).
   */
  category: BmiCategory | null;
  /** Band placement for the colour grammar; null with the category. */
  band: BmiBand | null;
  /** The weight that backed the value (kg). */
  weightKg: number;
  /** The height used (cm). */
  heightCm: number;
  /**
   * Trailing BMI series (oldest → newest), capped to the last
   * `SPARKLINE_MAX_POINTS`: the weight card's daily means at the fixed
   * profile height.
   */
  series: number[];
}

const CATEGORY_OF: Readonly<Record<string, BmiCategory>> = {
  Underweight: "underweight",
  Normal: "normal",
  Overweight: "overweight",
};

const BAND_OF: Readonly<Record<BmiClassification["severity"], BmiBand>> = {
  normal: "green",
  warning: "yellow",
  danger: "red",
};

/**
 * WHO category + band for a BMI value, in this payload's vocabulary. The
 * cut-offs are `classifyBMI`'s, so the derived card and the targets panel
 * cannot disagree about where a reading falls. Pure.
 */
export function classifyBmi(bmi: number): {
  category: BmiCategory;
  band: BmiBand;
} {
  const { category, severity } = classifyBMI(bmi);
  return {
    category: CATEGORY_OF[category] ?? "obese",
    band: BAND_OF[severity],
  };
}

/**
 * BMI from weight + height. Returns `insufficient` when the profile has no
 * usable height or no recent weight reading; otherwise an exact `ok` value.
 */
export async function computeBmi(
  userId: string,
  profile: BaselineProfile,
  opts?: { windowDays?: number; now?: Date },
): Promise<Derived<BmiValue>> {
  const now = opts?.now ?? new Date();
  const windowDays = opts?.windowDays ?? DEFAULT_WINDOW_DAYS;
  const computedAt = nowProvenanceTimestamp(now);
  const heightCm = profile.heightCm ?? null;

  // No usable height → cannot derive BMI; name height as the missing input.
  if (heightCm == null || !Number.isFinite(heightCm) || heightCm <= 0) {
    const { coverage } = deriveCoverage({
      requiredInputs: 2,
      presentInputs: 0,
      historyDays: 0,
      missing: [WEIGHT_TYPE, "HEIGHT"],
      fullHistoryDays: 1,
    });
    return buildInsufficient<BmiValue>({
      coverage,
      provenance: {
        inputs: [WEIGHT_TYPE, "HEIGHT"],
        source: "none",
        windowDays,
        computedAt,
      },
      reason: "no_height_on_profile",
    });
  }

  // During a pregnancy or its postpartum weeks a BMI category frames a body
  // that is supposed to change, so there is no BMI to show.
  if (
    await pregnancyContextActive(
      prisma,
      userId,
      profile.timezone ?? DEFAULT_TIMEZONE,
      now,
    )
  ) {
    const { coverage } = deriveCoverage({
      requiredInputs: 2,
      presentInputs: 1,
      historyDays: 0,
      missing: [],
      fullHistoryDays: 1,
    });
    return buildInsufficient<BmiValue>({
      coverage,
      provenance: {
        inputs: ["HEIGHT"],
        source: "none",
        windowDays,
        computedAt,
      },
      reason: "pregnancy",
    });
  }

  const since = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);
  // The weight card's own reads: its headline (the latest day, then the
  // source ladder) and its daily means. A read of single rows of its own
  // put a different BMI beside the weight card whenever two sources wrote
  // the same day, and a sparkline of single readings beside daily means.
  const [canonical, days] = await Promise.all([
    loadUserSourcePriority(userId).then((priority) =>
      readLatestCanonical(userId, priority, since, [WEIGHT_TYPE]),
    ),
    probeRollupCoverage(userId).then((coverage) =>
      readDayMeanSeries(userId, WEIGHT_TYPE, windowDays, now, coverage),
    ),
  ]);
  const latest = canonical[0] ?? null;

  if (!latest) {
    // Height present but no recent weight → missing the weight input only.
    const { coverage } = deriveCoverage({
      requiredInputs: 2,
      presentInputs: 1,
      historyDays: 0,
      missing: [WEIGHT_TYPE],
      fullHistoryDays: 1,
    });
    return buildInsufficient<BmiValue>({
      coverage,
      provenance: {
        inputs: ["HEIGHT"],
        source: "none",
        windowDays,
        computedAt,
      },
      reason: "no_weight_in_window",
    });
  }

  const weightKg = latest.value;
  const bmi = bmiOf(weightKg, heightCm);
  // The value stays on a child's record; only the adult grading goes (a
  // pregnancy has no BMI at all, above).
  const graded = whoWeightBandsApply({
    ageYears: profile.ageYears,
    managedProfile: profile.managedProfile ?? false,
    pregnancy: false,
  })
    ? classifyBmi(bmi)
    : { category: null, band: null };

  // BMI series from the daily means at the fixed height, oldest → newest.
  const series = days.points
    .slice(-SPARKLINE_MAX_POINTS)
    .map((day) => roundTo(bmiOf(day.mean, heightCm), 1));

  const { coverage, confidence } = deriveCoverage({
    requiredInputs: 2,
    presentInputs: 2,
    historyDays: 1,
    missing: [],
    fullHistoryDays: 1,
  });

  return buildOk<BmiValue>({
    value: {
      bmi: Math.round(bmi * 10) / 10,
      ...graded,
      weightKg,
      heightCm,
      series,
    },
    coverage,
    confidence,
    provenance: {
      inputs: [WEIGHT_TYPE, "HEIGHT"],
      source: "live",
      windowDays,
      computedAt,
    },
  });
}
