/**
 * The doctor-report leaf catalogue: every piece of the record a user can
 * release or withhold, and the group it is presented under.
 *
 * A LEAF is the smallest releasable unit. There are exactly two kinds: every
 * `MeasurementType` enum member, and the structured sections of the report
 * payload that are not measurement series (identity, insurance, the glucose
 * panel, labs, the medication blocks, GLP-1, the medication effect, workouts,
 * allergies, illness episodes, family history, mood, cycle).
 *
 * One catalogue drives the selection panel, the aggregator, the PDF, the
 * clinician share view and the guard tests, so a control can never again exist
 * without a gating path behind it, and a gate can never exist without a
 * control.
 *
 * Two of the three new-metric locks live here:
 *
 *   - `MEASUREMENT_LEAF_GROUP` is a `Record<MeasurementType, ReportGroupId>`.
 *     Adding an enum member without deciding its group fails `pnpm typecheck`,
 *     which runs in the pre-commit hook and in CI. The decision has to be made
 *     in the same commit as the enum member, and it has no effect on anyone's
 *     saved selection.
 *   - `STRUCTURED_LEAF_GROUP` does the same over the closed structured union.
 *
 * The third lock is set membership: a stored selection is a list of what was
 * chosen, so a leaf that did not exist when it was saved is not in it. See
 * `./selection.ts`.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import type { ModuleKey } from "@/lib/modules/registry";
import { MEASUREMENT_TYPE_LABEL_KEYS } from "@/lib/measurements/type-label-keys";

/**
 * The structured (non-measurement) leaves. A closed union, so
 * `STRUCTURED_LEAF_GROUP` below is exhaustive by the compiler rather than by
 * review.
 */
export type StructuredLeafId =
  | "PATIENT_IDENTITY"
  | "EMERGENCY"
  | "INSURANCE"
  | "GLUCOSE_PANEL"
  | "LAB_RESULTS"
  | "MEDICATION_LIST"
  | "MEDICATION_ADMINISTRATIONS"
  | "MEDICATION_COMPLIANCE"
  | "MEDICATION_EFFECT"
  | "MEDICATION_SIDE_EFFECTS"
  | "GLP1_THERAPY"
  | "WORKOUTS"
  | "ALLERGIES"
  | "ILLNESS_EPISODES"
  | "SYMPTOMS"
  | "SEIZURES"
  | "VISITS"
  | "VISIT_QUESTIONS"
  | "SURGICAL_HISTORY"
  | "IMMUNIZATIONS"
  | "IMAGING_EXAMS"
  | "ECG_RECORDINGS"
  | "CUSTOM_METRICS"
  | "FAMILY_HISTORY"
  | "MOOD"
  | "CYCLE"
  | "ANAMNESIS";

/** Every leaf id: the measurement types plus closed structured sections. */
export type ReportLeafId = MeasurementType | StructuredLeafId;

/** The presentation groups, in the order the panel and the PDF render them. */
export const REPORT_GROUP_ORDER = [
  "identity",
  "vitals",
  "cardio",
  "body",
  "sleepRecovery",
  "sleepApnea",
  "activity",
  "mobility",
  "environment",
  "glucose",
  "labs",
  "imaging",
  "customMetrics",
  "medications",
  "history",
  "sensitive",
] as const;

export type ReportGroupId = (typeof REPORT_GROUP_ORDER)[number];

/**
 * The fenced tier. It renders below a separator with no group checkbox, so no
 * single control can turn on more than one of these at a time, and it is never
 * in the shipped template. Mental-health screening totals, mood and cycle are
 * the user's own sensitive data, and so are the symptoms they named; family history is third-party information
 * about people who consented to nothing.
 */
export const SENSITIVE_GROUP_ID = "sensitive" satisfies ReportGroupId;

/**
 * Measurement leaf → group. Exhaustive over the enum by construction.
 *
 * Two placements carry a stated reason. `PAIN_NRS` sits in vitals because pain
 * is read as a vital sign in every intake, not because it is a device reading.
 * The four screening totals are fenced because a depression or anxiety
 * instrument is not something to hand over as part of a bundle.
 */
export const MEASUREMENT_LEAF_GROUP: Record<MeasurementType, ReportGroupId> = {
  // ── vitals ──
  BLOOD_PRESSURE_SYS: "vitals",
  BLOOD_PRESSURE_DIA: "vitals",
  PULSE: "vitals",
  OXYGEN_SATURATION: "vitals",
  RESPIRATORY_RATE: "vitals",
  FEV1: "vitals",
  FVC: "vitals",
  PEAK_EXPIRATORY_FLOW: "vitals",
  INHALER_USAGE: "vitals",
  BODY_TEMPERATURE: "vitals",
  PAIN_NRS: "vitals",

  // ── cardio ──
  RESTING_HEART_RATE: "cardio",
  HEART_RATE_VARIABILITY: "cardio",
  HRV_RMSSD: "cardio",
  VO2_MAX: "cardio",
  WALKING_HEART_RATE_AVERAGE: "cardio",
  AVERAGE_HEART_RATE: "cardio",
  MAX_HEART_RATE: "cardio",
  CARDIO_RECOVERY: "cardio",
  CARDIO_LOAD: "cardio",
  ACUTE_TRAINING_LOAD: "cardio",
  PULSE_WAVE_VELOCITY: "cardio",
  VASCULAR_AGE: "cardio",
  IRREGULAR_RHYTHM_NOTIFICATION: "cardio",
  HIGH_HEART_RATE_EVENT: "cardio",
  LOW_HEART_RATE_EVENT: "cardio",
  HYPERTENSION_EVENT: "cardio",
  LOW_CARDIO_FITNESS_EVENT: "cardio",
  AFIB_BURDEN: "cardio",

  // ── body ──
  WEIGHT: "body",
  BODY_MASS_INDEX: "body",
  BODY_FAT: "body",
  FAT_MASS: "body",
  FAT_FREE_MASS: "body",
  MUSCLE_MASS: "body",
  LEAN_BODY_MASS: "body",
  TOTAL_BODY_WATER: "body",
  EXTRACELLULAR_WATER: "body",
  INTRACELLULAR_WATER: "body",
  NERVE_RESPONSE_SCORE: "body",
  BONE_MASS: "body",
  VISCERAL_FAT: "body",
  WAIST_CIRCUMFERENCE: "body",
  WAIST_TO_HEIGHT: "body",

  // ── sleep & recovery ──
  SLEEP_DURATION: "sleepRecovery",
  SLEEP_SCORE: "sleepRecovery",
  SLEEP_PERFORMANCE: "sleepRecovery",
  SLEEP_EFFICIENCY: "sleepRecovery",
  SLEEP_CONSISTENCY: "sleepRecovery",
  SLEEP_NEED: "sleepRecovery",
  SLEEP_QUALITY_SELF: "sleepRecovery",
  SLEEP_DEBT: "sleepRecovery",
  SLEEP_DISTURBANCE_COUNT: "sleepRecovery",
  BREATHING_DISTURBANCES: "sleepRecovery",
  BREATHING_DISTURBANCE_EVENT: "sleepRecovery",
  RECOVERY_SCORE: "sleepRecovery",
  STRESS_SCORE: "sleepRecovery",
  RESILIENCE: "sleepRecovery",
  ANS_CHARGE: "sleepRecovery",
  BODY_BATTERY: "sleepRecovery",
  STRESS_LEVEL: "sleepRecovery",
  TRAINING_READINESS: "sleepRecovery",
  SKIN_TEMPERATURE: "sleepRecovery",
  WRIST_TEMPERATURE: "sleepRecovery",
  BODY_TEMPERATURE_DEVIATION: "sleepRecovery",

  // ── sleep apnea therapy ──
  PAP_USAGE: "sleepApnea",
  PAP_AHI: "sleepApnea",
  PAP_LEAK: "sleepApnea",
  PAP_PRESSURE: "sleepApnea",

  // ── activity ──
  ACTIVITY_STEPS: "activity",
  WALKING_RUNNING_DISTANCE: "activity",
  FLIGHTS_CLIMBED: "activity",
  ACTIVE_ENERGY_BURNED: "activity",
  BASAL_ENERGY_BURNED: "activity",
  ENERGY_EXPENDITURE_KJ: "activity",
  STRAIN_SCORE: "activity",
  DAY_STRAIN: "activity",
  WORKOUT_STRAIN: "activity",
  WORKOUT_EFFORT_SCORE: "activity",
  ESTIMATED_WORKOUT_EFFORT_SCORE: "activity",
  PHYSICAL_EFFORT: "activity",
  CYCLING_DISTANCE: "activity",
  ROWING_DISTANCE: "activity",
  WHEELCHAIR_PUSHES: "activity",
  WHEELCHAIR_DISTANCE: "activity",
  ROWING_SPEED: "activity",
  RUNNING_SPEED: "activity",
  RUNNING_POWER: "activity",
  RUNNING_GROUND_CONTACT_TIME: "activity",
  RUNNING_VERTICAL_OSCILLATION: "activity",
  RUNNING_STRIDE_LENGTH: "activity",
  EXERCISE_MINUTES: "activity",
  MODERATE_ACTIVITY_MINUTES: "activity",
  VIGOROUS_ACTIVITY_MINUTES: "activity",
  STAND_MINUTES: "activity",
  STAND_HOURS: "activity",
  // Phone usage from the Android sync, a day behaviour like the above.
  SCREEN_TIME: "activity",
  SCREEN_TIME_EVENING: "activity",
  PHONE_UNLOCKS: "activity",

  // ── mobility & gait ──
  WALKING_SPEED: "mobility",
  WALKING_ASYMMETRY: "mobility",
  WALKING_DOUBLE_SUPPORT: "mobility",
  WALKING_STEP_LENGTH: "mobility",
  WALKING_STEADINESS: "mobility",
  WALKING_STEADINESS_EVENT: "mobility",
  STAIR_ASCENT_SPEED: "mobility",
  STAIR_DESCENT_SPEED: "mobility",
  SIX_MINUTE_WALK_DISTANCE: "mobility",
  FALL_COUNT: "mobility",
  GRIP_STRENGTH: "mobility",

  // ── environment ──
  AUDIO_EXPOSURE_ENV: "environment",
  AUDIO_EXPOSURE_HEADPHONE: "environment",
  AUDIO_EXPOSURE_EVENT: "environment",
  TIME_IN_DAYLIGHT: "environment",
  INDOOR_CO2: "environment",
  INDOOR_TEMPERATURE: "environment",
  INDOOR_HUMIDITY: "environment",

  // ── glucose ──
  BLOOD_GLUCOSE: "glucose",
  BLOOD_KETONES: "glucose",
  INSULIN_DELIVERY: "glucose",

  // ── fenced ──
  // Mindful minutes and the State of Mind valence are mental-health
  // self-care and self-report: fenced like the screening totals, so they
  // reach a report only when the person picks them.
  MINDFUL_MINUTES: "sensitive",
  STATE_OF_MIND_VALENCE: "sensitive",
  // The menopause states are reproductive health: fenced too.
  MENOPAUSAL_STATE: "sensitive",
  BLEEDING_AFTER_MENOPAUSE: "sensitive",
  PHQ9_SCORE: "sensitive",
  GAD7_SCORE: "sensitive",
  WHO5_SCORE: "sensitive",
  SCI_SCORE: "sensitive",
};

/** Structured leaf → group. Exhaustive over the closed union. */
export const STRUCTURED_LEAF_GROUP: Record<StructuredLeafId, ReportGroupId> = {
  PATIENT_IDENTITY: "identity",
  EMERGENCY: "identity",
  INSURANCE: "identity",
  GLUCOSE_PANEL: "glucose",
  LAB_RESULTS: "labs",
  MEDICATION_LIST: "medications",
  MEDICATION_ADMINISTRATIONS: "medications",
  MEDICATION_COMPLIANCE: "medications",
  MEDICATION_EFFECT: "medications",
  MEDICATION_SIDE_EFFECTS: "medications",
  GLP1_THERAPY: "medications",
  WORKOUTS: "activity",
  ALLERGIES: "history",
  ILLNESS_EPISODES: "history",
  SEIZURES: "history",
  VISITS: "history",
  // What the person wants to ask at a booked visit. Its own leaf, so nothing
  // that carries VISITS today starts to show it.
  VISIT_QUESTIONS: "history",
  SURGICAL_HISTORY: "history",
  IMMUNIZATIONS: "history",
  // Its own group beside the labs, the section it belongs to: an exam is a
  // finding, not a condition, so it does not sit under conditions & allergies.
  IMAGING_EXAMS: "imaging",
  ECG_RECORDINGS: "cardio",
  // Their own row: only the person knows what they stand for, so no clinical
  // group fits them all.
  CUSTOM_METRICS: "customMetrics",
  // Named by the person, so a whole group ticked at once never carries them.
  SYMPTOMS: "sensitive",
  FAMILY_HISTORY: "sensitive",
  MOOD: "sensitive",
  CYCLE: "sensitive",
  ANAMNESIS: "sensitive",
};

/** i18n label keys for the structured leaves. */
export const STRUCTURED_LEAF_LABEL_KEYS: Record<StructuredLeafId, string> = {
  PATIENT_IDENTITY: "reportSelection.leafPatientIdentity",
  EMERGENCY: "reportSelection.leafEmergency",
  INSURANCE: "reportSelection.leafInsurance",
  GLUCOSE_PANEL: "reportSelection.leafGlucosePanel",
  LAB_RESULTS: "reportSelection.leafLabResults",
  MEDICATION_LIST: "reportSelection.leafMedicationList",
  MEDICATION_ADMINISTRATIONS: "reportSelection.leafMedicationAdministrations",
  MEDICATION_COMPLIANCE: "reportSelection.leafMedicationCompliance",
  MEDICATION_EFFECT: "reportSelection.leafMedicationEffect",
  MEDICATION_SIDE_EFFECTS: "reportSelection.leafMedicationSideEffects",
  GLP1_THERAPY: "reportSelection.leafGlp1Therapy",
  WORKOUTS: "reportSelection.leafWorkouts",
  ALLERGIES: "reportSelection.leafAllergies",
  ILLNESS_EPISODES: "reportSelection.leafIllnessEpisodes",
  SYMPTOMS: "reportSelection.leafSymptoms",
  SEIZURES: "reportSelection.leafSeizures",
  VISITS: "reportSelection.leafVisits",
  VISIT_QUESTIONS: "encounters.questions.title",
  SURGICAL_HISTORY: "reportSelection.leafSurgicalHistory",
  IMMUNIZATIONS: "reportSelection.leafImmunizations",
  IMAGING_EXAMS: "reportSelection.leafImagingExams",
  ECG_RECORDINGS: "insights.ecg.crossLink.title",
  CUSTOM_METRICS: "customMetrics.sectionTitle",
  FAMILY_HISTORY: "reportSelection.leafFamilyHistory",
  MOOD: "reportSelection.leafMood",
  CYCLE: "reportSelection.leafCycle",
  ANAMNESIS: "reportSelection.leafAnamnesis",
};

/** i18n label keys for the groups, including the fenced tier's heading. */
export const REPORT_GROUP_LABEL_KEYS: Record<ReportGroupId, string> = {
  identity: "reportSelection.groupIdentity",
  vitals: "reportSelection.groupVitals",
  cardio: "reportSelection.groupCardio",
  body: "reportSelection.groupBody",
  sleepRecovery: "reportSelection.groupSleepRecovery",
  sleepApnea: "reportSelection.groupSleepApnea",
  activity: "reportSelection.groupActivity",
  mobility: "reportSelection.groupMobility",
  environment: "reportSelection.groupEnvironment",
  glucose: "reportSelection.groupGlucose",
  labs: "reportSelection.groupLabs",
  imaging: "reportSelection.groupImaging",
  customMetrics: "customMetrics.sectionTitle",
  medications: "reportSelection.groupMedications",
  history: "reportSelection.groupHistory",
  sensitive: "reportSelection.groupSensitive",
};

/**
 * v1.18.0 — leaf → owning module. The module map still ANDs over the
 * selection: a disabled module wins over a selected leaf, and a deselected
 * leaf wins over an enabled module. Neither softens the other.
 *
 * Core clinical leaves (blood pressure, weight, pulse, body composition,
 * identity) carry no module and are never gated here.
 */
export const LEAF_MODULE: Partial<Record<ReportLeafId, ModuleKey>> = {
  // Activity / movement series and the training-load scores.
  ACTIVITY_STEPS: "workouts",
  ACTIVE_ENERGY_BURNED: "workouts",
  BASAL_ENERGY_BURNED: "workouts",
  EXERCISE_MINUTES: "workouts",
  MODERATE_ACTIVITY_MINUTES: "workouts",
  VIGOROUS_ACTIVITY_MINUTES: "workouts",
  STAND_MINUTES: "workouts",
  STAND_HOURS: "workouts",
  ENERGY_EXPENDITURE_KJ: "workouts",
  FLIGHTS_CLIMBED: "workouts",
  WALKING_RUNNING_DISTANCE: "workouts",
  WHEELCHAIR_PUSHES: "workouts",
  WHEELCHAIR_DISTANCE: "workouts",
  WALKING_SPEED: "workouts",
  WALKING_ASYMMETRY: "workouts",
  WALKING_STEP_LENGTH: "workouts",
  WALKING_DOUBLE_SUPPORT: "workouts",
  WALKING_STEADINESS: "workouts",
  WALKING_STEADINESS_EVENT: "workouts",
  SIX_MINUTE_WALK_DISTANCE: "workouts",
  STAIR_ASCENT_SPEED: "workouts",
  STAIR_DESCENT_SPEED: "workouts",
  STRAIN_SCORE: "workouts",
  DAY_STRAIN: "workouts",
  WORKOUT_STRAIN: "workouts",
  WORKOUT_EFFORT_SCORE: "workouts",
  ESTIMATED_WORKOUT_EFFORT_SCORE: "workouts",
  PHYSICAL_EFFORT: "workouts",
  CYCLING_DISTANCE: "workouts",
  ROWING_DISTANCE: "workouts",
  ROWING_SPEED: "workouts",
  RUNNING_SPEED: "workouts",
  RUNNING_POWER: "workouts",
  RUNNING_GROUND_CONTACT_TIME: "workouts",
  RUNNING_VERTICAL_OSCILLATION: "workouts",
  RUNNING_STRIDE_LENGTH: "workouts",
  // The per-sport workout block.
  WORKOUTS: "workouts",
  // Readiness signals.
  RECOVERY_SCORE: "recovery",
  STRESS_SCORE: "recovery",
  RESILIENCE: "recovery",
  ANS_CHARGE: "recovery",
  BODY_BATTERY: "recovery",
  STRESS_LEVEL: "recovery",
  TRAINING_READINESS: "recovery",
  ACUTE_TRAINING_LOAD: "workouts",
  // Sleep.
  SLEEP_DURATION: "sleep",
  SLEEP_SCORE: "sleep",
  SLEEP_PERFORMANCE: "sleep",
  SLEEP_EFFICIENCY: "sleep",
  SLEEP_CONSISTENCY: "sleep",
  SLEEP_NEED: "sleep",
  SLEEP_QUALITY_SELF: "sleep",
  SLEEP_DEBT: "sleep",
  SLEEP_DISTURBANCE_COUNT: "sleep",
  BREATHING_DISTURBANCES: "sleep",
  BREATHING_DISTURBANCE_EVENT: "sleep",
  PAP_USAGE: "sleep",
  PAP_AHI: "sleep",
  PAP_LEAK: "sleep",
  PAP_PRESSURE: "sleep",
  // Environment exposure.
  AUDIO_EXPOSURE_ENV: "environment",
  AUDIO_EXPOSURE_HEADPHONE: "environment",
  AUDIO_EXPOSURE_EVENT: "environment",
  TIME_IN_DAYLIGHT: "environment",
  INDOOR_CO2: "environment",
  INDOOR_TEMPERATURE: "environment",
  INDOOR_HUMIDITY: "environment",
  // Glucose: the raw series and the derived panel.
  BLOOD_GLUCOSE: "glucose",
  BLOOD_KETONES: "glucose",
  INSULIN_DELIVERY: "glucose",
  GLUCOSE_PANEL: "glucose",
  // The screening totals ride the mental-health module as well as being
  // fenced in the panel. Item-level answers are never a Measurement, so only
  // the total — the intended clinical artefact — can reach this path at all.
  PHQ9_SCORE: "mentalHealth",
  GAD7_SCORE: "mentalHealth",
  WHO5_SCORE: "mentalHealth",
  SCI_SCORE: "mentalHealth",
  // The State of Mind valence and mindful minutes ride the mood module: a
  // person who turned mood tracking off does not see them on a report.
  STATE_OF_MIND_VALENCE: "mood",
  MINDFUL_MINUTES: "mood",
  // Structured sections with an owning module.
  LAB_RESULTS: "labs",
  MOOD: "mood",
  CYCLE: "cycle",
  ILLNESS_EPISODES: "illness",
  // The person's own symptoms ride the illness module, as everywhere else.
  SYMPTOMS: "illness",
  // The seizure diary is its own opt-in module; the leaf and the module
  // exclude independently, like `ILLNESS_EPISODES`.
  SEIZURES: "seizures",
  MEDICATION_LIST: "medications",
  MEDICATION_ADMINISTRATIONS: "medications",
  MEDICATION_COMPLIANCE: "medications",
  MEDICATION_EFFECT: "medications",
  MEDICATION_SIDE_EFFECTS: "medications",
  GLP1_THERAPY: "medications",
  // The immunization log is its own opt-out module: the leaf hides when the
  // `vaccinations` module is off, and the deselected leaf hides regardless of
  // the module — the two exclude independently, like `ILLNESS_EPISODES`.
  IMMUNIZATIONS: "vaccinations",
  // Imaging exams ride their own default-on module, like the immunizations.
  IMAGING_EXAMS: "imaging",
  // VISITS is deliberately absent, like ALLERGIES beside it. A visit carries
  // no module of its own — it is core, like the checkups page it lives on —
  // and the whole report is already gated by `doctorReport`. Reading the
  // absence as an oversight is the mistake this comment exists to prevent.
  // SURGICAL_HISTORY and VISIT_QUESTIONS are absent for the same reason.
};

/** Every measurement leaf id, in enum order. */
export const MEASUREMENT_LEAF_IDS = Object.keys(
  MEASUREMENT_LEAF_GROUP,
) as MeasurementType[];

/** Every structured leaf id. */
export const STRUCTURED_LEAF_IDS = Object.keys(
  STRUCTURED_LEAF_GROUP,
) as StructuredLeafId[];

/**
 * Every leaf id, grouped and ordered the way the panel renders them: group
 * order first, structured leaves before measurement leaves inside a group.
 * The PDF and the clinician view read the same order, so the panel is a table
 * of contents for the artefact.
 */
export const REPORT_GROUPS: ReadonlyArray<{
  id: ReportGroupId;
  labelKey: string;
  leaves: readonly ReportLeafId[];
}> = REPORT_GROUP_ORDER.map((id) => ({
  id,
  labelKey: REPORT_GROUP_LABEL_KEYS[id],
  leaves: [
    ...STRUCTURED_LEAF_IDS.filter((leaf) => STRUCTURED_LEAF_GROUP[leaf] === id),
    ...MEASUREMENT_LEAF_IDS.filter(
      (leaf) => MEASUREMENT_LEAF_GROUP[leaf] === id,
    ),
  ],
}));

/** The full ordered leaf list — the stable order a stored selection uses. */
export const ALL_LEAF_IDS: readonly ReportLeafId[] = REPORT_GROUPS.flatMap(
  (group) => group.leaves,
);

/**
 * The wire shape for `GET /api/meta/capabilities` `share.groups`: each group
 * carries its own member leaves, and the fenced tier carries `sensitive:
 * true`, derived from `SENSITIVE_GROUP_ID` rather than a second string
 * literal. A native client that cannot see group membership cannot mirror the
 * fence (no single control switching on more than one sensitive leaf), so
 * this — not `REPORT_GROUP_ORDER` alone — is what the endpoint should ship.
 *
 * Order matches `REPORT_GROUPS` exactly: group order is `REPORT_GROUP_ORDER`,
 * leaf order within a group is structured-then-measurement, so this shape and
 * the flat `ALL_LEAF_IDS` list agree leaf-for-leaf.
 */
export const SHARE_GROUPS: ReadonlyArray<{
  id: ReportGroupId;
  leaves: readonly ReportLeafId[];
  sensitive?: true;
}> = REPORT_GROUPS.map((group) => ({
  id: group.id,
  leaves: group.leaves,
  ...(group.id === SENSITIVE_GROUP_ID ? { sensitive: true as const } : {}),
}));

const ALL_LEAF_SET = new Set<string>(ALL_LEAF_IDS);

/** Whether a raw string is a leaf id this build knows. */
export function isReportLeafId(value: unknown): value is ReportLeafId {
  return typeof value === "string" && ALL_LEAF_SET.has(value);
}

const STRUCTURED_LEAF_SET = new Set<string>(STRUCTURED_LEAF_IDS);

/** Whether a leaf id is one of the structured sections. */
export function isStructuredLeafId(
  leaf: ReportLeafId,
): leaf is StructuredLeafId {
  return STRUCTURED_LEAF_SET.has(leaf);
}

/** The fenced leaves, as a set, for the template-purity guard and the panel. */
export const SENSITIVE_LEAF_IDS: readonly ReportLeafId[] = ALL_LEAF_IDS.filter(
  (leaf) =>
    isStructuredLeafId(leaf)
      ? STRUCTURED_LEAF_GROUP[leaf] === SENSITIVE_GROUP_ID
      : MEASUREMENT_LEAF_GROUP[leaf] === SENSITIVE_GROUP_ID,
);

/**
 * The i18n label key a report artefact prints a measurement type under: the
 * metric's full name. Heart-rate variability comes as two statistics that
 * are not interchangeable (SDNN from Apple Health and Withings, RMSSD from
 * Oura, WHOOP, Polar and Fitbit), and both full names say which one it is.
 */
export function reportMeasurementLabelKey(type: MeasurementType): string {
  return MEASUREMENT_TYPE_LABEL_KEYS[type];
}

/** The i18n label key for any leaf. */
export function leafLabelKey(leaf: ReportLeafId): string {
  return isStructuredLeafId(leaf)
    ? STRUCTURED_LEAF_LABEL_KEYS[leaf]
    : reportMeasurementLabelKey(leaf);
}

/** The group a leaf belongs to. */
export function leafGroup(leaf: ReportLeafId): ReportGroupId {
  return isStructuredLeafId(leaf)
    ? STRUCTURED_LEAF_GROUP[leaf]
    : MEASUREMENT_LEAF_GROUP[leaf];
}

const LEAF_ORDER = new Map<ReportLeafId, number>(
  ALL_LEAF_IDS.map((leaf, index) => [leaf, index]),
);

/** Stable ordering helper, exported for the panel's own state folding. */
export function orderLeaves(
  leaves: Iterable<ReportLeafId>,
): readonly ReportLeafId[] {
  return [...new Set(leaves)].sort(
    (a, b) => (LEAF_ORDER.get(a) ?? 0) - (LEAF_ORDER.get(b) ?? 0),
  );
}
