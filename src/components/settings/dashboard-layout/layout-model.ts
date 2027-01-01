import type {
  DashboardLayout,
  DashboardWidgetId,
  HeroRingId,
} from "@/lib/dashboard-layout";
import { HERO_ITEM_KINDS, type HeroItemKind } from "@/lib/daily/priority-item";

export function setHeroItemKindEnabled(
  enabledKinds: readonly HeroItemKind[] | undefined,
  kind: HeroItemKind,
  enabled: boolean,
): HeroItemKind[] {
  const next = new Set(enabledKinds ?? HERO_ITEM_KINDS);
  if (enabled) next.add(kind);
  else next.delete(kind);
  return HERO_ITEM_KINDS.filter((itemKind) => next.has(itemKind));
}

/**
 * Merge the `{ id, order }` shape returned by
 * `reorderById()` back into the full `DashboardWidgetConfig[]` so
 * the section's draft state keeps every per-row flag (`visible`,
 * `tileVisible`) while the order is rewritten. The arrow buttons and
 * the @dnd-kit drag-end handler both flow through this helper so
 * neither surface can silently drop a flag.
 */
export function mergeReorderIntoLayout(
  widgets: DashboardLayout["widgets"],
  reordered: readonly { id: string; order: number }[],
): DashboardLayout["widgets"] {
  const byId = new Map(widgets.map((w) => [w.id, w]));
  return reordered.map((r, i) => {
    const original = byId.get(r.id as DashboardWidgetId);
    if (!original) {
      // Defence-in-depth dev warning for the orphan branch.
      // Today this branch is statically unreachable: every id in
      // `reordered` is sourced from `layout.widgets`, so `byId.get`
      // always hits. The upcoming per-tile Suspense refactor will
      // introduce dynamic widgets where this invariant could break;
      // the warning fires in dev only so a regression surfaces in the
      // console instead of silently dropping the row via the cast.
      if (
        typeof window !== "undefined" &&
        process.env.NODE_ENV === "development"
      ) {
        console.warn(
          `mergeReorderIntoLayout: orphan widget id "${r.id}" dropped`,
        );
      }
      return { ...r, order: i } as never;
    }
    return { ...original, order: i };
  });
}

/** Serialise layout saves and resets against the same endpoint. */
export const DASHBOARD_WIDGETS_MUTATION_SCOPE = "dashboard-widgets" as const;

/**
 * The name of every widget that has one name. Pulse and HRV show one of two
 * measures, so theirs comes from `measureTileName`, as the tile's does.
 */
export const WIDGET_LABEL_KEYS: Record<
  Exclude<DashboardWidgetId, "pulse" | "hrv">,
  string
> = {
  weight: "dashboard.weight",
  bp: "dashboard.bloodPressure",
  bodyFat: "dashboard.bodyFat",
  mood: "dashboard.mood",
  medications: "dashboard.medications",
  sleep: "measurements.typeSleep",
  steps: "measurements.typeSteps",
  glucose: "measurements.typeBloodGlucose",
  totalBodyWater: "measurements.typeTotalBodyWater",
  boneMass: "measurements.typeBoneMass",
  // Muscle mass joins the body-composition strip tiles.
  muscleMass: "measurements.typeMuscleMass",
  bpInTarget: "dashboard.bpInTarget",
  oxygenSaturation: "measurements.typeOxygenSaturation",
  // Respiratory rate graduates to a web-writable widget.
  respiratoryRate: "measurements.typeRespiratoryRate",
  achievements: "achievements.title",
  // VO2 max secondary-metric tile (opt-in).
  vo2Max: "dashboard.vo2Max",
  // Recent workouts tile (default-on).
  recentWorkouts: "dashboard.recentWorkouts.title",
  // V1.10 additive HealthKit signals, now pinnable. Each
  // reuses the existing measurement-type label key.
  cardioRecovery: "measurements.typeCardioRecovery",
  sixMinuteWalk: "measurements.typeSixMinuteWalkDistance",
  stairAscentSpeed: "measurements.typeStairAscentSpeed",
  stairDescentSpeed: "measurements.typeStairDescentSpeed",
  breathingDisturbances: "measurements.typeBreathingDisturbances",
  wristTemperature: "measurements.typeWristTemperature",
  falls: "measurements.typeFallCount",
  walkingSteadiness: "measurements.typeWalkingSteadiness",
  // Vorsorge preventive-care summary card.
  vorsorge: "measurementReminders.sectionTitle",
  // Fluid intake strip tile (nutrients-store-backed).
  waterIntake: "nutrients.names.water",
  // Energy intake strip tile (nutrients-store-backed, opt-in).
  energyIntake: "nutrients.names.energy",
};

/** Each ring's name in the ring picker: the name its page carries. */
export const HERO_RING_LABEL_KEYS: Record<HeroRingId, string> = {
  HEALTH_SCORE: "insights.healthScore.label",
  SLEEP_SCORE: "insights.derived.composite.SLEEP_SCORE.title",
  READINESS: "insights.derived.composite.READINESS.title",
  RECOVERY_SCORE: "insights.derived.scores.recovery",
  MED_COMPLIANCE: "dashboard.medications",
  CYCLE: "nav.cycle",
};

export const HERO_ITEM_LABEL_KEYS: Record<HeroItemKind, string> = {
  coach_checkin: "dashboard.heroItems.coach_checkin",
  dose_window: "dashboard.heroItems.dose_window",
  preventive_care: "dashboard.heroItems.preventive_care",
  sync_issue: "dashboard.heroItems.sync_issue",
  milestone: "dashboard.heroItems.milestone",
  ecg_new_recording: "dashboard.heroItems.ecg_new_recording",
  tension_window: "dashboard.heroItems.tension_window",
  same_time_baseline: "dashboard.heroItems.same_time_baseline",
  upcoming_visit: "dashboard.heroItems.upcoming_visit",
  feature_offer: "dashboard.heroItems.feature_offer",
  sleep_rating: "dashboard.heroItems.sleep_rating",
};
