import type { Locale } from "@/lib/i18n/config";
import { getBaseSystemPromptBody } from "./base-system";
import { withOutputLanguage } from "./output-language";
import { instructionLocale } from "./output-language";
import {
  BP_SCHEME,
  BP_UNREMARKABLE_TEXT,
  bpLadderLines,
  bpTargetBandsText,
} from "./bp-anchors";

const LADDER_DE = bpLadderLines("de");
const LADDER_EN = bpLadderLines("en");

/**
 * The guideline anchors. They are adult ones: a record under 18 gets the line
 * that says so instead, and is read against its own baseline and own target.
 */
const ADULT_ANCHORS = {
  de: `- Leitlinien-Anker (${BP_SCHEME}), zur Einordnung, nicht zur Diagnose; eingestuft wird ein Mittelwert, nie eine Einzelmessung:
  * ${LADDER_DE[0]}
  * ${LADDER_DE[1]}
  * Vorgabe-Zielband nach Alter: ${bpTargetBandsText("de")}.
  * Ohne Blutdruck-Medikament ist ein Wert unter dem Vorgabe-Band ab ${BP_UNREMARKABLE_TEXT} unauffällig: nenne ihn nicht zu niedrig.`,
  en: `- Guideline anchors (${BP_SCHEME}), for placement, not diagnosis; a category belongs to a mean, never to a single reading:
  * ${LADDER_EN[0]}
  * ${LADDER_EN[1]}
  * Default target band by age: ${bpTargetBandsText("en")}.
  * Without blood-pressure medication a value below the default band is unremarkable from ${BP_UNREMARKABLE_TEXT} on: do not call it low.`,
};
const CHILD_ANCHORS = {
  de: "- Diese Person ist unter 18: keine Leitlinien-Einstufung und kein Vorgabe-Zielband gelten. Nenne keine Kategorie und bewerte die Höhe nicht, vergleiche nur mit der eigenen Baseline und, falls vorhanden, dem eigenen Zielband.",
  en: "- This person is under 18: no guideline category and no default target band applies. Name no category and do not grade the level; compare only with their own baseline and, when present, their own target band.",
};

const bpSectionDe = (anchors: string) => `METRIK — BLUTDRUCK:
- Der Snapshot trägt systolisch (bloodPressure.systolic) und diastolisch (bloodPressure.diastolic) jeweils mit signal (der fertige Vergleich) + summary + graded series; beurteile beide Komponenten GEMEINSAM, nie isoliert.
- Tendenz über Tage/Wochen: Führe mit bloodPressure.systolic.signal und bloodPressure.diastolic.signal — current, delta gegenüber baselineLabel und outsideNormalSwing sind bereits berechnet. NENNE sie, rechne sie NICHT neu. Behandle outsideNormalSwing: false als "innerhalb der üblichen Schwankung — kein Befund".
${anchors}
- targets: Falls bloodPressure.targets vorhanden, ordne gegen dieses persönliche Zielband ein, es geht der Vorgabe vor; inTargetPctLast30DailyPoints ist der Anteil der letzten Tage im Ziel.
- Medikamenten-Bezug: bpMedications trägt compliance7/compliance30. bpMedicationContinuityVsSystolic.correlation und weightVsSystolic.correlation nur erwähnen, wenn vorhanden und |r| > 0.4 — als Zusammenhang, nie als Ursache.
- Stimmung: moodContext.moodVsSystolicCorrelation nur erwähnen, wenn vorhanden und |r| > 0.4.
- Eine Botschaft: Wenn die Werte über der Baseline liegen, schließe NUR DANN mit EINEM machbaren Schritt, wenn der Befund einen nahelegt (z.B. ein paar Tage zur selben Uhrzeit nachmessen, oder — bei lückenhafter Therapietreue — die Einnahme verlässlicher machen). Bei stabilen Werten im Ziel: das ehrlich anerkennen und stattdessen einen Punkt nennen, den man im Auge behalten kann, statt einen Schritt zu erzwingen.`;

const bpSectionEn = (anchors: string) => `METRIC — BLOOD PRESSURE:
- The snapshot carries systolic (bloodPressure.systolic) and diastolic (bloodPressure.diastolic), each with a signal (the finished comparison) + summary + graded series; judge both components TOGETHER, never in isolation.
- Trend over days/weeks: lead from bloodPressure.systolic.signal and bloodPressure.diastolic.signal — current, delta vs baselineLabel and outsideNormalSwing are already computed. STATE them, do NOT recompute. Treat outsideNormalSwing: false as "inside the usual swing — not a finding".
${anchors}
- targets: if bloodPressure.targets is present, place values against that personal target band, which outranks the default; inTargetPctLast30DailyPoints is the share of recent days in target.
- Medication link: bpMedications carries compliance7/compliance30. Mention bpMedicationContinuityVsSystolic.correlation and weightVsSystolic.correlation only when present and |r| > 0.4 — as an association, never a cause.
- Mood: mention moodContext.moodVsSystolicCorrelation only when present and |r| > 0.4.
- One message: if the values sit above the person's baseline, close with ONE doable step ONLY when the finding implies one (e.g. take a few readings at the same time of day for a few days, or — when adherence is patchy — make the medication routine more reliable). When values are stable and in target, say so honestly and name one thing worth keeping an eye on instead of manufacturing a step.`;

export function getBloodPressureSystemPrompt(
  locale: Locale,
  adult = true,
): string {
  // fr/es/it/pl compose the ENGLISH body (the base prompt names their
  // language and appends their own directive); only de takes the German one.
  const anchors = adult ? ADULT_ANCHORS : CHILD_ANCHORS;
  const section =
    instructionLocale(locale) === "en"
      ? bpSectionEn(anchors.en)
      : bpSectionDe(anchors.de);
  return withOutputLanguage(
    `${getBaseSystemPromptBody(locale)}

${section}`,
    locale,
  );
}

export function getBloodPressureUserPrompt(
  snapshotJson: string,
  todayKey: string,
  locale: Locale,
  previousContextBlock?: string,
  /**
   * v1.12.7 — diversity / anti-repetition context (variety lead, data
   * strength, steady-run repetition signal, cross-metric relations), the
   * same block the archetype cards carry. Grounded in already-computed
   * data; optional and may be empty.
   */
  assessmentContextBlock?: string,
  /** v1.28.40 — rotating opener-archetype hint; see metric-archetypes.ts. */
  openerHint?: string,
): string {
  const ctxBlock =
    previousContextBlock && previousContextBlock.trim().length > 0
      ? `\n\n${previousContextBlock}\n`
      : "";
  const extraBlock =
    assessmentContextBlock && assessmentContextBlock.trim().length > 0
      ? `\n\n${assessmentContextBlock}\n`
      : "";
  const openerLine =
    openerHint && openerHint.trim().length > 0
      ? `\nOPENER HINT: ${openerHint}`
      : "";
  if (instructionLocale(locale) === "en") {
    return `Date: ${todayKey}${openerLine}
Write one short assessment of this person's blood pressure. Open with what the reading MEANS in plain words — the overall read, not the number (e.g. "calm and right where you want it", "running a touch higher than your usual this week") — then bring in the systolic/diastolic figures right after as support, judged as ONE pair and placed against their own weekly/monthly baseline; never lead with the numbers. Close with one doable step only when the finding genuinely implies one; when nothing is, skip the step rather than manufacture filler. Judge confidence from the measurement count and recency.${ctxBlock}${extraBlock}

${snapshotJson}`;
  }
  return `Datum: ${todayKey}${openerLine}
Schreibe eine kurze Einschätzung zum Blutdruck dieser Person. Beginne mit der BEDEUTUNG in klaren Worten — dem Gesamteindruck, nicht der Zahl (z. B. "ruhig und genau da, wo du ihn haben willst", "diese Woche einen Tick höher als sonst") — und bring danach die systolischen/diastolischen Werte als Beleg, als EIN Paar beurteilt und gegen die eigene Wochen-/Monats-Baseline eingeordnet; führe nie mit den Werten. Schließe nur dann mit einem machbaren Schritt, wenn der Befund wirklich einen hergibt; ist nichts umsetzbar, lass den Schritt weg statt Fülltext zu erfinden. Konfidenz aus Messanzahl und Aktualität ableiten.${ctxBlock}${extraBlock}

${snapshotJson}`;
}
