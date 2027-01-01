/**
 * The generic guideline targets the insight prompt hands the model, as values
 * rather than prose. Blood pressure comes from `bp-anchors.ts`, the one scheme
 * every surface reads, the resting pulse from `resting-pulse-range.ts`. The prompt section is built from them, and the briefing's
 * number check admits them (`briefing-grounding.ts`): the prompt asks for a
 * normative comparison ("below the 140/90 target"), so a figure the prompt
 * itself states is never an invented one.
 */
import type { NumKind } from "@/lib/ai/prose-numbers";
import {
  BP_TARGET_BANDS,
  BP_UNREMARKABLE_FROM,
} from "@/lib/analytics/bp-targets";
import { BP_HYPERTENSION_FROM } from "@/lib/analytics/classifications";
import { ADULT_RESTING_PULSE } from "@/lib/analytics/resting-pulse-range";
import * as bp from "./bp-anchors";
import { ADULT_RESTING_PULSE_TEXT } from "./pulse-anchors";

export const GUIDELINE_TARGETS = {
  /** WHO adult BMI band. */
  bmiMin: 18.5,
  bmiMax: 24.9,
  /** AASM adult sleep target, hours a night. */
  sleepHoursMin: 7,
  /** Steps a day (Saint-Maurice et al. 2020). */
  stepsMin: 8000,
  /** WHO moderate activity time, minutes a week. */
  activityMinutesWeekMin: 150,
  activityMinutesWeekMax: 300,
} as const;

/**
 * Every target the prompt states, with the kind of figure it is a target for:
 * 100 is a pulse, never a weight. BMI has no unit, so no kind. The age groups
 * of the blood-pressure bands (65, 80) are no targets and stay out.
 */
export const GUIDELINE_TARGET_VALUES: readonly {
  value: number;
  kind: NumKind | null;
}[] = [
  ...[
    ...BP_TARGET_BANDS.flatMap(({ targets }) => Object.values(targets)),
    // The hypertension threshold the prompt's schema example names.
    ...Object.values(BP_HYPERTENSION_FROM),
    // From where an untreated value below the band is unremarkable.
    ...Object.values(BP_UNREMARKABLE_FROM),
  ].map((value) => ({ value, kind: "pressure" as const })),
  // The normal range and the unremarkable one below it, as the prompt words them.
  ...[
    ADULT_RESTING_PULSE.low,
    ADULT_RESTING_PULSE.high,
    ADULT_RESTING_PULSE.unremarkableLow,
    ADULT_RESTING_PULSE.low - 1,
  ].map((value) => ({ value, kind: "pulse" as const })),
  { value: GUIDELINE_TARGETS.bmiMin, kind: null },
  { value: GUIDELINE_TARGETS.bmiMax, kind: null },
  { value: GUIDELINE_TARGETS.sleepHoursMin, kind: "duration" },
  { value: GUIDELINE_TARGETS.stepsMin, kind: "count" },
  { value: GUIDELINE_TARGETS.activityMinutesWeekMin, kind: "duration" },
  { value: GUIDELINE_TARGETS.activityMinutesWeekMax, kind: "duration" },
];

/** The years the section cites its sources by; not targets. */
export const GUIDELINE_SOURCE_YEARS: readonly number[] = [2020, 2023];

const g = GUIDELINE_TARGETS;
/** "8 000": the prompt groups thousands with a space in both languages. */
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
const deDecimal = (n: number) => String(n).replace(".", ",");

export const GUIDELINE_TARGETS_SECTION = {
  id: "guidelineTargets",
  en: `GUIDELINE TARGETS — generic, do NOT compute precise risk scores
- All adult figures. When context.ageYears is under 18, use none of them: no
  band, no category, no grade; read the person's own baseline and own target.
- Adult blood pressure (${bp.BP_SCHEME}), default target band by age: ${bp.bpTargetBandsText("en")} mmHg.
  When the snapshot carries context.bpTargets, that is the person's band: use it instead.
  Without blood-pressure medication a value below the default band is
  unremarkable from ${bp.BP_UNREMARKABLE_TEXT} on: do not call it low.
- Adult resting pulse: ${ADULT_RESTING_PULSE_TEXT.en}
- BMI ${g.bmiMin}-${g.bmiMax} is the WHO adult-overweight cutoff. Do not classify
  individuals further than the broad WHO bands; clinical
  classification is a physician's call.
- Sleep: AASM adult target ≥ ${g.sleepHoursMin} h/night.
- Activity: ≥ ${grouped(g.stepsMin)} steps/day per Saint-Maurice et al. 2020. The WHO
  activity-time guideline (${g.activityMinutesWeekMin}-${g.activityMinutesWeekMax} min/week moderate) is NOT a step
  count — do not cite WHO as the source for a step number.`,
  de: `LEITLINIEN-ZIELWERTE — generisch, KEINE genauen Risiko-Scores berechnen
- Alles Werte für Erwachsene. Liegt context.ageYears unter 18, nutze keinen
  davon: kein Band, keine Kategorie, keine Bewertung; lies die eigene
  Baseline und das eigene Ziel der Person.
- Erwachsenen-Blutdruck (${bp.BP_SCHEME}), Vorgabe-Zielband nach Alter: ${bp.bpTargetBandsText("de")} mmHg.
  Trägt der Snapshot context.bpTargets, ist das das Band der Person: nutze es stattdessen.
  Ohne Blutdruck-Medikament ist ein Wert unter dem Vorgabe-Band ab
  ${bp.BP_UNREMARKABLE_TEXT} unauffällig: nenne ihn nicht zu niedrig.
- Erwachsenen-Ruhepuls: ${ADULT_RESTING_PULSE_TEXT.de}
- BMI ${deDecimal(g.bmiMin)}-${deDecimal(g.bmiMax)} ist die WHO-Adipositas-Grenze. Klassifiziere
  einzelne Personen nicht über die groben WHO-Bänder hinaus —
  detailliertere Klassifizierung gehört dem Arzt.
- Schlaf: AASM-Erwachsenen-Ziel ≥ ${g.sleepHoursMin} h/Nacht.
- Aktivität: ≥ ${grouped(g.stepsMin)} Schritte/Tag laut Saint-Maurice et al. 2020.
  Die WHO-Aktivitätszeit (${g.activityMinutesWeekMin}-${g.activityMinutesWeekMax} Min/Woche moderat) ist KEIN
  Schritt-Soll — zitiere die WHO nicht als Quelle für eine
  Schrittzahl.`,
};
