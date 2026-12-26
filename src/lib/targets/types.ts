import type {
  GlucoseContext,
  MeasurementType,
} from "@/generated/prisma/client";
import type { SleepStageRow } from "@/lib/analytics/sleep-night";
import type {
  ComplianceSchedule,
  IntakeEvent,
  MedicationPauseEraLike,
} from "@/lib/analytics/compliance";
import type { ScheduleRevisionLike } from "@/lib/medications/scheduling/schedule-eras";
import type { ThresholdOverridesJson } from "@/lib/analytics/effective-range";
import type { TrendSentiment, TrendVerdict } from "./trend-verdict";

export type TargetTrend = "up" | "down" | "stable" | null;
export type DayBand = "in" | "near" | "out";

export interface TargetConsistency {
  daysInRange7d: number;
  daysLogged7d: number;
  daysInRange30d: number;
  daysLogged30d: number;
  lastMetGoalAt: string | null;
  streakDays: number;
  insufficientData: boolean;
  consistency7d: ReadonlyArray<DayBand | null>;
}

export interface TargetItem extends TargetConsistency {
  type: string;
  /**
   * The builders write the catalog key; `/api/insights/targets` words it in
   * the reader's language on the way out (`localiseTargetLabels`), so the
   * cached body holds no language.
   */
  label: string;
  current: number | null;
  average30: number | null;
  trend: TargetTrend;
  unit: string;
  range: { min: number; max: number } | null;
  classification: { category: string; color: string } | null;
  source: string;
  /**
   * v1.43 (ios #116 item 3) — which way a change of this target counts for
   * the person (`src/lib/targets/trend-verdict.ts`), and that verdict
   * applied to `trend`. Set on every item by `buildTargetsResponse`.
   */
  direction?: TrendVerdict | null;
  trendSentiment?: TrendSentiment | null;
  details?: {
    medications?: Array<{
      name: string;
      /** Null while no dose was due in the window. */
      compliance7: number | null;
      compliance30: number | null;
    }>;
  };
}

export interface TargetPageSummary {
  targetsMetThisWeek: number;
  totalTargets: number;
  streakHighlight: { metric: string; days: number } | null;
}

export interface TargetMeasurement {
  type: MeasurementType;
  value: number;
  measuredAt: Date;
}

export type TargetValueByType = Partial<Record<MeasurementType, number | null>>;

export interface TargetMedication {
  id: string;
  name: string;
  createdAt: Date;
  startsOn: Date | null;
  endsOn: Date | null;
  /** #1280 — the instant "End course" ended the latest course. */
  endedAt: Date | null;
  oneShot: boolean;
  schedules: ComplianceSchedule[];
  scheduleRevisions?: ScheduleRevisionLike[];
  pauseEras?: MedicationPauseEraLike[];
  /** v1.40 (#1024) — the courses, so a gap between two expects nothing. */
  courses?: { startsOn: Date; endsOn: Date | null; endedAt: Date | null }[];
}

export interface TargetIntakeEvent extends IntakeEvent {
  medicationId: string;
}

export interface TargetMoodRollup {
  bucketStart: Date;
  count: number;
  mean: number;
}

export interface TargetMoodEntry {
  score: number;
  moodLoggedAt: Date;
}

export interface TargetGlucoseRow {
  value: number;
  measuredAt: Date;
  glucoseContext: GlucoseContext | null;
}

export interface TargetProfile {
  heightCm: number | null;
  dateOfBirth: Date | null;
  gender: string | null;
  glucoseUnit: string | null;
  hasDiabetes: boolean;
  thresholdsJson: ThresholdOverridesJson | null;
}

export type TargetSleepStageRow = SleepStageRow;
