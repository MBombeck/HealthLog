/**
 * The provenance topics a Coach turn can name. Its own module because the
 * list grows with every metric the snapshot learns to read, while
 * `types.ts` holds the wire contracts around it.
 */

/**
 * Stable provenance metric keys — the source-chip + evidence row read
 * these and translate them client-side. `general` is the empty-snapshot
 * sentinel; everything else is a real metric topic.
 *
 * Extended to mirror the clustered source taxonomy so the
 * chips + counts reflect every block the snapshot can now emit. Each
 * `CoachScopeSource` that produces a snapshot block has a matching key
 * here; `workouts` doubles as both a scope source and a provenance
 * metric (it reads the `Workout` model rather than `Measurement`).
 */
export type CoachProvenanceMetric =
  | "bp"
  | "weight"
  | "pulse"
  | "mood"
  | "compliance"
  | "general"
  // ── v1.4.23 Apple Health additive ──
  | "hrv"
  | "sleep"
  | "resting_hr"
  | "steps"
  | "active_energy"
  | "flights"
  | "distance"
  | "vo2_max"
  | "body_temp"
  // ── v1.7.0 clustered additions ──
  | "walking_hr"
  | "respiratory_rate"
  | "spo2"
  | "pulse_wave_velocity"
  | "vascular_age"
  | "body_fat"
  | "fat_mass"
  | "fat_free_mass"
  | "muscle_mass"
  | "lean_body_mass"
  | "bone_mass"
  | "total_body_water"
  | "extracellular_water"
  | "intracellular_water"
  | "nerve_response_score"
  | "bmi"
  | "visceral_fat"
  | "glucose"
  | "walking_steadiness"
  | "walking_asymmetry"
  | "walking_double_support"
  | "walking_step_length"
  | "walking_speed"
  | "audio_env"
  | "audio_headphone"
  | "audio_event"
  | "daylight"
  | "skin_temp"
  | "screen_time"
  | "screen_time_evening"
  | "workouts";

/** `provenance` without the topics in `held`, in `metrics` and in `counts`. */
export function withoutHeldMetrics<
  T extends {
    metrics: ReadonlyArray<CoachProvenanceMetric>;
    counts?: Partial<Record<CoachProvenanceMetric, number>>;
  },
>(provenance: T, held: readonly CoachProvenanceMetric[]): T {
  if (held.length === 0) return provenance;
  const counts = provenance.counts && { ...provenance.counts };
  for (const metric of held) delete counts?.[metric];
  return {
    ...provenance,
    metrics: provenance.metrics.filter((m) => !held.includes(m)),
    ...(counts ? { counts } : {}),
  };
}
