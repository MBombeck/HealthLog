/**
 * The one shipped template: what a general doctor's visit usually needs.
 *
 * Nothing applies it on its own. It reaches a selection only when a person
 * presses the button that carries its name, on a panel they are looking at —
 * never on load, never on a stored selection, never on a share link, never on
 * a surface that cannot ask a human. A set that arrives without being asked
 * for is a preselection whatever it is called, and the one thing this release
 * refuses is material in a report nobody ticked.
 *
 * The template intersects the fenced tier at zero leaves, and
 * `catalogue-guard.test.ts` fails the build if that stops being true.
 */
import { type ReportLeafId } from "./catalogue";

/**
 * Identity and insurer (the cover page a practice files the document under),
 * the three classic vitals, weight and BMI, the glucose series and its panel,
 * labs, the drug list, adherence, the effect around each start and the side
 * effects noted per medication, sleep, both heart-rate-variability statistics,
 * daily steps and the workout summary, allergies, past illness episodes, the
 * questions for the visit, the surgical history and the immunization record.
 *
 * The wearable picks (v1.44) are the four a general visit reads: sleep
 * duration, SDNN and RMSSD as two labelled rows, steps and the per-sport
 * workout block. Each is one table row or one compact block, and each still
 * rides its module: an account with sleep or workouts switched off gets none
 * of it.
 *
 * Deliberately not in it: the rest of what a wearable produces, gait and
 * mobility, environment exposure, the per-dose administration ledger (a
 * clinician asks for adherence, not for every logged dose), the GLP-1 block,
 * the symptoms and own metrics somebody named themselves (a name can be
 * private, so it is ticked on purpose), the ECG recordings (a device's verdict
 * on a rhythm belongs in front of a doctor when the visit is about it, not in
 * every report), and the whole fenced tier.
 */
export const STANDARD_TEMPLATE_LEAVES: readonly ReportLeafId[] = [
  "PATIENT_IDENTITY",
  "EMERGENCY",
  "INSURANCE",
  "BLOOD_PRESSURE_SYS",
  "BLOOD_PRESSURE_DIA",
  "PULSE",
  "WEIGHT",
  "BODY_MASS_INDEX",
  "BLOOD_GLUCOSE",
  "GLUCOSE_PANEL",
  "LAB_RESULTS",
  "MEDICATION_LIST",
  "MEDICATION_COMPLIANCE",
  "MEDICATION_EFFECT",
  "MEDICATION_SIDE_EFFECTS",
  "SLEEP_DURATION",
  "HEART_RATE_VARIABILITY",
  "HRV_RMSSD",
  "ACTIVITY_STEPS",
  "WORKOUTS",
  "ALLERGIES",
  "ILLNESS_EPISODES",
  // The seizure diary rides its opt-in module: on the template, absent from
  // the report of every record that never turned the diary on.
  "SEIZURES",
  // The questions for the visit the report is made for; absent from every
  // report that is not made for one.
  "VISIT_QUESTIONS",
  "SURGICAL_HISTORY",
  "IMMUNIZATIONS",
  "IMAGING_EXAMS",
];

/** The template's i18n label — it is named on the button, never anonymous. */
export const STANDARD_TEMPLATE_LABEL_KEY = "reportSelection.templateStandard";

/**
 * The template as one surface can offer it: the shipped set minus the leaves
 * that surface may not carry (the share-link form hides the insurance leaf,
 * which the server refuses anyway).
 *
 * Pure, so "one click applies exactly the standard set and nothing outside it"
 * is provable without a DOM.
 */
export function standardTemplateFor(
  hiddenLeaves: readonly ReportLeafId[] = [],
): ReportLeafId[] {
  const hidden = new Set(hiddenLeaves);
  return STANDARD_TEMPLATE_LEAVES.filter((leaf) => !hidden.has(leaf));
}
