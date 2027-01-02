/**
 * Health metric classifications: WHO BMI categories, ESC/ESH BP
 * classification and the other bands. The rule alerts built on them live in
 * `health-alerts.ts` (server only, worded through the message catalog).
 */

// ── Who the adult references describe ───────────────────

/**
 * Whether the adult reference values grade a record: the one rule.
 *
 * The ESH blood-pressure bands and categories, the WHO weight and BMI
 * cut-offs, the ACE body-fat table, the AASM sleep span, the step target and
 * the body-composition spans are published for adults. Below 18 none of them
 * names a band, a category, a colour or a prefilled goal: the reading stands
 * alone unless the person or their guardian set an own target. HealthLog
 * carries no paediatric band in their place (the resting pulse is the
 * exception: its age table knows children, `resting-pulse-range.ts`).
 *
 * An unknown age keeps the adult values, as it always has; weight and BMI are
 * stricter for a managed record and in a pregnancy (`whoWeightBandsApply`).
 */
const ADULT_FROM_AGE = 18;

export function adultReferencesApply(ageYears: number | null): boolean {
  return ageYears === null || ageYears >= ADULT_FROM_AGE;
}

/**
 * Published ranges that hold for a child as for an adult, by measurement type
 * or reference metric. Every other fixed range is an adult one.
 */
const HOLDS_FOR_CHILDREN: ReadonlySet<string> = new Set([
  "OXYGEN_SATURATION",
  "BODY_TEMPERATURE",
  "BLOOD_GLUCOSE",
  "HBA1C",
  "AUDIO_EXPOSURE_ENV",
  "AUDIO_EXPOSURE_HEADPHONE",
  "PAIN_NRS",
]);

/** Whether the fixed published range of one metric describes this age. */
export function publishedRangeApplies(
  metric: string,
  ageYears: number | null,
): boolean {
  return adultReferencesApply(ageYears) || HOLDS_FOR_CHILDREN.has(metric);
}

// ── BMI (WHO) ───────────────────────────────────────────

/** Height in metres, squared: the BMI divisor. */
export function heightSquaredM2(heightCm: number): number {
  const heightM = heightCm / 100;
  return heightM * heightM;
}

/** Body-mass index in kg/m², unrounded. The one copy of the formula. */
export function bmiOf(weightKg: number, heightCm: number): number {
  return weightKg / heightSquaredM2(heightCm);
}

export interface BmiClassification {
  category: string;
  color: string;
  severity: "normal" | "warning" | "danger";
}

/** The WHO BMI ladder, the one place its cut points live. */
export type BmiCategory =
  "underweight" | "normal" | "overweight" | "obese1" | "obese2" | "obese3";

export function bmiCategory(bmi: number): BmiCategory {
  if (bmi < 18.5) return "underweight";
  if (bmi < 25) return "normal";
  if (bmi < 30) return "overweight";
  if (bmi < 35) return "obese1";
  if (bmi < 40) return "obese2";
  return "obese3";
}

const BMI_CLASSIFICATIONS: Record<BmiCategory, BmiClassification> = {
  underweight: {
    category: "Underweight",
    color: "var(--dracula-yellow)",
    severity: "warning",
  },
  normal: { category: "Normal", color: "var(--success)", severity: "normal" },
  overweight: {
    category: "Overweight",
    color: "var(--warning)",
    severity: "warning",
  },
  obese1: {
    category: "Obesity Grade I",
    color: "var(--chart-3)",
    severity: "danger",
  },
  obese2: {
    category: "Obesity Grade II",
    color: "var(--destructive)",
    severity: "danger",
  },
  obese3: {
    category: "Obesity Grade III",
    color: "var(--destructive)",
    severity: "danger",
  },
};

export function classifyBMI(bmi: number): BmiClassification {
  return BMI_CLASSIFICATIONS[bmiCategory(bmi)];
}

/** The record facts that decide whether the adult WHO ladder describes it. */
export interface WeightFraming {
  /** Whole years on the record's own calendar; null without a date of birth. */
  ageYears: number | null;
  /** A managed record, which without a date of birth may be a child's. */
  managedProfile: boolean;
  /** In a pregnancy or its postpartum weeks. */
  pregnancy: boolean;
}

/**
 * Whether the adult WHO weight and BMI cut-offs may grade a record: the one
 * rule every band, category, alert and reference range of weight and BMI
 * asks before it names one. Not for a record under 18, nor for a managed one
 * with no date of birth (no band here knows a child's age), nor in a
 * pregnancy or its postpartum weeks, when the body is supposed to change.
 * The BMI value itself stays; only its grading goes.
 */
export function whoWeightBandsApply(framing: WeightFraming): boolean {
  if (framing.pregnancy) return false;
  return framing.ageYears != null
    ? adultReferencesApply(framing.ageYears)
    : !framing.managedProfile;
}

// ── BP Classification (ESH 2023) ────────────────────────

export interface BpClassification {
  category: string;
  color: string;
  severity: "normal" | "elevated" | "warning" | "danger";
}

export type BpCategory =
  "optimal" | "normal" | "highNormal" | "grade1" | "grade2" | "grade3";

/**
 * The ESH 2023 office-BP ladder, the one place its cut points live: a mean
 * belongs to the first rung both components sit below, grade 3 above them
 * all. Grade it on the mean of a series, never on one reading.
 */
export const BP_LADDER: readonly {
  category: Exclude<BpCategory, "grade3">;
  sysBelow: number;
  diaBelow: number;
}[] = [
  { category: "optimal", sysBelow: 120, diaBelow: 80 },
  { category: "normal", sysBelow: 130, diaBelow: 85 },
  { category: "highNormal", sysBelow: 140, diaBelow: 90 },
  { category: "grade1", sysBelow: 160, diaBelow: 100 },
  { category: "grade2", sysBelow: 180, diaBelow: 110 },
];

/** Where hypertension starts on that ladder: grade 1's lower edge. */
export const BP_HYPERTENSION_FROM = (() => {
  const highNormal = BP_LADDER.find((rung) => rung.category === "highNormal")!;
  return { sys: highNormal.sysBelow, dia: highNormal.diaBelow };
})();

export function bpCategory(sys: number, dia: number): BpCategory {
  return (
    BP_LADDER.find((rung) => sys < rung.sysBelow && dia < rung.diaBelow)
      ?.category ?? "grade3"
  );
}

const BP_CLASSIFICATIONS: Record<BpCategory, BpClassification> = {
  optimal: { category: "Optimal", color: "var(--success)", severity: "normal" },
  normal: { category: "Normal", color: "var(--info)", severity: "normal" },
  highNormal: {
    category: "High-normal",
    color: "var(--dracula-yellow)",
    severity: "elevated",
  },
  grade1: {
    category: "Hypertension Grade 1",
    color: "var(--warning)",
    severity: "warning",
  },
  grade2: {
    category: "Hypertension Grade 2",
    color: "var(--chart-3)",
    severity: "danger",
  },
  grade3: {
    category: "Hypertension Grade 3",
    color: "var(--destructive)",
    severity: "danger",
  },
};

export function classifyBP(sys: number, dia: number): BpClassification {
  return BP_CLASSIFICATIONS[bpCategory(sys, dia)];
}

// ── Sleep Duration Classification (AASM/SRS) ───────────

export interface SleepDurationClassification {
  category: string;
  color: string;
  severity: "normal" | "info" | "warning";
}

export function classifySleepDuration(
  hours: number,
): SleepDurationClassification {
  if (hours < 6) {
    return {
      category: "Far too short",
      color: "var(--destructive)",
      severity: "warning",
    };
  }
  if (hours < 7) {
    return {
      category: "Too short",
      color: "var(--warning)",
      severity: "warning",
    };
  }
  if (hours <= 9) {
    return {
      category: "On target",
      color: "var(--success)",
      severity: "normal",
    };
  }
  if (hours <= 10) {
    return {
      category: "Slightly long",
      color: "var(--info)",
      severity: "info",
    };
  }
  return {
    category: "Far too long",
    color: "var(--chart-3)",
    severity: "warning",
  };
}

// ── Body Fat Classification (ACE) ───────────────────────

export interface BodyFatClassification {
  category: string;
  color: string;
  severity: "normal" | "warning" | "danger";
}

/**
 * Classify a body-fat percentage according to the ACE (American Council
 * on Exercise) standard table. Source:
 *   https://www.acefitness.org/resources/everyone/blog/112/what-are-the-guidelines-for-percentage-of-body-fat-loss/
 *
 * v1.3.3 used `essential = 6 (M)` / `14 (F)` for the lower boundary,
 * which actually matches ACE's *Athletes* lower bound — readings below
 * that bound were mislabelled "Essential" instead of either "Below
 * essential" (a danger floor) or "Essential" proper (the 2-5 / 10-13
 * band, which is athletic-extreme but not pathological). v1.4 splits
 * that range into a danger band below the ACE essential floor and the
 * actual essential band as a warning.
 *
 * Cross-checked against:
 *   - Heyward V & Wagner D, "Applied Body Composition Assessment" 2nd
 *     ed (ACE's underlying source).
 *   - Gallagher D et al., "Healthy percentage body fat ranges: an
 *     approach for developing guidelines based on body mass index."
 *     Am J Clin Nutr. 2000.
 *     https://academic.oup.com/ajcn/article/72/3/694/4729363
 *   - NIH NHLBI Practical Guide on the Identification, Evaluation, and
 *     Treatment of Overweight and Obesity in Adults (2000) — does NOT
 *     publish percent-fat bands; flagged here as a hallucination
 *     avoidance reminder.
 */
export function classifyBodyFat(
  pct: number,
  gender: "MALE" | "FEMALE" | null,
  age?: number,
): BodyFatClassification {
  void age;

  // ACE bands per gender. Order: dangerFloor, essentialMax, athleteMax,
  // fitnessMax, acceptableMax. Above acceptableMax = obese.
  let dangerFloor: number;
  let essentialMax: number;
  let athleteMax: number;
  let fitnessMax: number;
  let acceptableMax: number;

  if (gender === "MALE") {
    // ACE: essential 2-5, athletes 6-13, fitness 14-17, acceptable 18-24.
    dangerFloor = 2;
    essentialMax = 5;
    athleteMax = 13;
    fitnessMax = 17;
    acceptableMax = 24;
  } else if (gender === "FEMALE") {
    // ACE: essential 10-13, athletes 14-20, fitness 21-24, acceptable 25-31.
    dangerFloor = 10;
    essentialMax = 13;
    athleteMax = 20;
    fitnessMax = 24;
    acceptableMax = 31;
  } else {
    // Gender-neutral fallback: midpoint of M/F bands.
    dangerFloor = 6;
    essentialMax = 9;
    athleteMax = 16.5;
    fitnessMax = 20.5;
    acceptableMax = 27.5;
  }

  if (pct < dangerFloor) {
    // Below ACE essential floor — clinically concerning (immune /
    // hormonal / cardiac risk in chronic depletion).
    return {
      category: "Below essential",
      color: "var(--destructive)",
      severity: "danger",
    };
  }
  if (pct <= essentialMax) {
    return {
      category: "Essential",
      color: "var(--dracula-yellow)",
      severity: "warning",
    };
  }
  if (pct <= athleteMax) {
    return {
      category: "Athletic",
      color: "var(--success)",
      severity: "normal",
    };
  }
  if (pct <= fitnessMax) {
    return { category: "Fitness", color: "var(--success)", severity: "normal" };
  }
  if (pct <= acceptableMax) {
    return {
      category: "Acceptable",
      color: "var(--warning)",
      severity: "warning",
    };
  }
  return { category: "Obese", color: "var(--destructive)", severity: "danger" };
}

// ── Activity Steps Classification ───────────────────────
//
// Cohort source: Saint-Maurice PF, et al. "Association of daily step
// count and step intensity with mortality among US adults." JAMA. 2020.
// https://jamanetwork.com/journals/jama/fullarticle/2763292
// Mortality benefit accumulates strongly through ~12 000 steps/day
// (HR 0.49 at 8k vs 4k, HR 0.35 at 12k — continued dose-response,
// not a plateau). WHO publishes physical-activity TIME (150–300
// min/wk moderate) — NOT a step quota; do not cite "WHO ≥ 8 000 steps".

export interface StepsClassification {
  category: string;
  color: string;
  severity: "normal" | "info" | "warning";
}

export function classifySteps(steps: number): StepsClassification {
  if (steps < 3000) {
    return {
      category: "Very low",
      color: "var(--destructive)",
      severity: "warning",
    };
  }
  if (steps < 5000) {
    return {
      category: "Low active",
      color: "var(--warning)",
      severity: "warning",
    };
  }
  if (steps < 7500) {
    return {
      category: "Moderately active",
      color: "var(--dracula-yellow)",
      severity: "info",
    };
  }
  if (steps < 10000) {
    return { category: "Active", color: "var(--success)", severity: "normal" };
  }
  return {
    category: "Very active",
    color: "var(--success)",
    severity: "normal",
  };
}

/**
 * Activity-steps target range. Single source of truth: aligned with
 * `effective-range.ts` (Saint-Maurice JAMA 2020 — continued mortality
 * dose-response through ~12 000 steps/day). The v1.3.3 audit flagged a drift where this helper
 * returned {7 000, 10 000} while `effective-range.ts` returned
 * {8 000, 15 000}; both surfaces showed different "green" bands to the
 * same user. They now agree.
 */
export function getStepsRange(): { min: number; max: number } {
  return { min: 8000, max: 15000 };
}

// ── Target Range Helpers ────────────────────────────────

/**
 * Healthy weight range based on BMI 18.5–24.9 (WHO).
 */
export function getWeightRange(heightCm: number): { min: number; max: number } {
  const heightSq = heightSquaredM2(heightCm);
  return {
    min: Math.round(18.5 * heightSq * 10) / 10,
    max: Math.round(24.9 * heightSq * 10) / 10,
  };
}

/**
 * Recommended nightly sleep duration for adults (AASM/SRS).
 */
export function getSleepDurationRange(): { min: number; max: number } {
  return { min: 7, max: 9 };
}
