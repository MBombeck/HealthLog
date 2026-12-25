import type { AchievementMetricKey } from "@/lib/gamification/achievements";
import type { ModuleKey } from "@/lib/modules/registry";

/**
 * The module whose switch governs the badges of a metric, or `null` for one
 * that belongs to no module (vitals, security, the hidden ones). A badge of a
 * switched-off module is neither shown nor unlocked. The record is complete,
 * so a new metric does not compile without an answer.
 */
const METRIC_MODULE: Record<AchievementMetricKey, ModuleKey | null> = {
  totalTakenIntakes: "medications",
  bmiGreenStreak: null,
  bpGreenStreak: null,
  pulseGreenStreak: null,
  onTimePerfectDayStreak: "medications",
  compliance80DayStreak: "medications",
  passkeyCreatedCount: null,
  passkeyLoginCount: null,
  passwordLoginCount: null,
  loginDayStreak: null,
  moodEntryCount: "mood",
  moodDayStreak: "mood",
  moodImprovementHit: "mood",
  weightMeasurementCount: null,
  bpMeasurementCount: null,
  pulseMeasurementCount: null,
  consistentMonthCount: null,
  entryDayStreak: null,
  weekendStreakCount: null,
  nightOwlCount: null,
  earlyBirdCount: null,
  leapDayCount: null,
  doctorPdfCount: "doctorReport",
  localeFlipCount: null,
  missFreeDayStreak: "medications",
  measurementConsistencyWeeks: null,
  selfContextCompleteCount: null,
  sleepLogDayStreak: "sleep",
};

export function moduleForMetric(
  metric: AchievementMetricKey,
): ModuleKey | null {
  return METRIC_MODULE[metric];
}
