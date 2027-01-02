import { ageInYears } from "@/lib/tz/date-only";

import { adultReferencesApply } from "./classifications";

/**
 * Automatic BP target calculation based on ESH 2023 guidelines (the
 * last *joint* ESC/ESH document was 2018; ESC withdrew from the 2023
 * authoring, so "ESC/ESH 2023" does not exist as a reference). Target
 * bands are unchanged 2018 → 2023 — only the citation moves.
 *
 *   Mancia G et al. "2023 ESH Guidelines for the management of
 *   arterial hypertension." J Hypertens. 2023.
 *   https://journals.lww.com/jhypertension/fulltext/2023/12000/2023_esh_guidelines_for_the_management_of_arterial.2.aspx
 *
 * Age-based systolic/diastolic target ranges:
 * - 18–64: Sys 120–129, Dia 70–79
 * - 65–79: Sys 130–139, Dia 70–79
 * - ≥80:  Sys 130–150, Dia 70–79
 *
 * Under 18 there is no band (`adultReferencesApply`).
 *
 * These are the guideline's office treatment-target ranges, not its
 * classification table (optimal <120/<80, normal 120–129/80–84,
 * high-normal 130–139/85–89, which `classifyBP` implements). The two
 * answer different questions, so a reading below the target band can
 * still classify as "Optimal". For 80 and over ESH 2023 names 140–150 as
 * the primary systolic range and 130–139 as acceptable when tolerated
 * (section 14.3); the band joins both arms, so neither reads as off target.
 *
 * Cross-checked against:
 * - ACC/AHA 2017 hypertension guideline (≥130/80 stage 1) — HealthLog
 *   intentionally uses the European bands; ACC/AHA's lower threshold
 *   is referenced only as a comparison anchor in the AI prompt.
 * - DEGAM S3 / Hausärzteverband (2024 update): aligns with ESH
 *   targets for primary care.
 */

export interface BpTargets {
  sysLow: number;
  sysHigh: number;
  diaLow: number;
  diaHigh: number;
}

export function bpTargetsEqual(
  left: BpTargets | null,
  right: BpTargets | null,
): boolean {
  return (
    left?.sysLow === right?.sysLow &&
    left?.sysHigh === right?.sysHigh &&
    left?.diaLow === right?.diaLow &&
    left?.diaHigh === right?.diaHigh
  );
}

/** The scheme every blood-pressure target and category here is named by. */
export const BP_SCHEME = "ESH 2023";

/**
 * The age-based target bands, youngest first: the one place their numbers
 * live. A band applies from its `fromAge` until the next one's; below the
 * first there is none. The cards,
 * the score, the chart lines and the AI prompts all read them from here.
 */
export const BP_TARGET_BANDS: readonly {
  fromAge: number;
  targets: Readonly<BpTargets>;
}[] = [
  {
    fromAge: 18,
    targets: { sysLow: 120, sysHigh: 129, diaLow: 70, diaHigh: 79 },
  },
  {
    fromAge: 65,
    targets: { sysLow: 130, sysHigh: 139, diaLow: 70, diaHigh: 79 },
  },
  // The primary 140–150 arm and the 130–139 arm ESH 2023 accepts when
  // tolerated.
  {
    fromAge: 80,
    targets: { sysLow: 130, sysHigh: 150, diaLow: 70, diaHigh: 79 },
  },
];

/**
 * The amber wings of an age-based blood pressure band: 10 below, and above
 * it 20 for systolic, 10 for diastolic. The one place the dashboard's tile
 * and chart and the target card's bar read them.
 *
 * The lower diastolic wing never reaches 60 mmHg: sustained diastolic at or
 * under 60 is a hypotension and perfusion-risk threshold, not "mildly low":
 * - General-adult hypotension: <90/60 (AHA, NIH).
 * - J-curve evidence in older / treated hypertensives: DBP <70 raises
 *   events. Boehm M et al. (Lancet 2017) ONTARGET / TRANSCEND.
 *   https://www.thelancet.com/journals/lancet/article/PIIS0140-6736(17)32478-7/fulltext
 * - ESH 2023 caution: "treatment should not lower DBP below 70 in the
 *   elderly and below 80 in those with significant CAD".
 *   https://journals.lww.com/jhypertension/fulltext/2023/12000/2023_esh_guidelines_for_the_management_of_arterial.2.aspx
 * It is floored at 65 across ages, so a reading of 60 mmHg lands in red.
 */
export function bpOrangeWings(
  component: "sys" | "dia",
  band: { min: number; max: number },
): { orangeMin: number; orangeMax: number } {
  return component === "sys"
    ? { orangeMin: band.min - 10, orangeMax: band.max + 20 }
    : { orangeMin: Math.max(band.min - 10, 65), orangeMax: band.max + 10 };
}

/**
 * Where low blood pressure starts for an adult (<90/60, AHA and NIH, see
 * `bpOrangeWings`). Without blood-pressure medication nothing pushes a
 * pressure down, so from here up to the target band a reading is not too low:
 * it classifies as optimal or normal and carries no warning tone. Under
 * treatment the stretch keeps its tone, the J-curve caution above.
 */
export const BP_UNREMARKABLE_FROM = { sys: 90, dia: 60 } as const;

/**
 * The unremarkable stretch below a default band, as the piece of a
 * `TrafficRange` that carries it, laid over `bpOrangeWings`: no amber below
 * the band, red from the hypotension line down. `takesBpMedication` undefined means the
 * caller does not know, and the stretch keeps its warning tone.
 */
export function bpUnremarkable(
  component: "sys" | "dia",
  takesBpMedication: boolean | undefined,
): { orangeMin?: number; unremarkableMin?: number } {
  const from = BP_UNREMARKABLE_FROM[component];
  return takesBpMedication === false
    ? { orangeMin: from, unremarkableMin: from }
    : {};
}

/**
 * The band of an age, for a caller that already holds the age from
 * `ageInYears`; null under 18. Every surface reads this one ladder.
 */
export function bpTargetsForAge(age: number): BpTargets | null {
  if (!adultReferencesApply(age)) return null;
  let band = BP_TARGET_BANDS[0];
  for (const entry of BP_TARGET_BANDS) if (age >= entry.fromAge) band = entry;
  return { ...band.targets };
}

export function getBpTargets(
  dateOfBirth: Date | null,
  timezone: string,
  now: Date = new Date(),
): BpTargets | null {
  const age = ageInYears(dateOfBirth, timezone, now);
  return age === null ? null : bpTargetsForAge(age);
}
