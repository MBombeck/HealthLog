/**
 * Canonical dose-unit key list — the single source of truth shared by the
 * wizard's dose step (the unit `<Select>`) and the display-time
 * {@link formatDose} helper. Keep both in lock-step by importing from here;
 * never re-declare the array.
 *
 * Ordered so mg / ml / IE / µg lead and the device-form units
 * (Tablette, Hub, Sprühstoß, …) follow. Mirrors the v1.5.3 list with the
 * maintainer-requested order tightening.
 *
 * Each key resolves to a localised label at
 * `medications.wizard.steps.step3.unit.<key>` in every locale bundle.
 */
export const DOSE_UNIT_KEYS = [
  "mg",
  "ml",
  "iu",
  "mcg",
  "g",
  "tablets",
  "capsules",
  "sachets",
  "drops",
  "puffs",
  "sprays",
  "pumps",
  "pieces",
  "applications",
  "other",
] as const;

/**
 * Units counted from the supply one by one. With one of these the dose itself
 * says how many units it takes ("2 tablets"); a strength unit (mg, ml, …)
 * does not say how many tablets that is.
 */
export const COUNT_UNITS: ReadonlySet<string> = new Set([
  "tablets",
  "capsules",
  "sachets",
  "drops",
  "puffs",
  "sprays",
  "pumps",
  "pieces",
]);

/**
 * Whether a dose says nothing about how much of the pack it takes: one
 * application of a cream weighs what it weighs. Such a dose takes nothing
 * from the supply, and nothing is worked out from the supply: no doses left,
 * no days, no low-stock notice, the rule a medication without a consuming
 * schedule already has.
 */
export function isUnmeasuredDose(dose: string | null | undefined): boolean {
  return /^\s*(\d+([.,]\d+)?)?\s*applications\s*$/i.test(dose ?? "");
}

/**
 * The dose beside a medication's name in a label or a list, null when it says
 * nothing: "Cream" reads better than "Cream 1 applications", and these labels
 * go out without a language to word the unit in.
 */
export function namedDose(dose: string | null | undefined): string | null {
  return dose && !isUnmeasuredDose(dose) ? dose : null;
}

/** The `dose` contract, printed on every schema that carries the field. */
export const DOSE_DESCRIPTION = `Free text, at most 50 characters. HealthLog's own forms write "{amount} {unit}" with the unit as a key: ${DOSE_UNIT_KEYS.join(", ")}. The list grows (\`sachets\`, \`pumps\` and \`applications\` since v1.51), so a client that does not know a unit shows and keeps it as it stands: leave \`dose\` out of an update that does not change it, or send the stored text back.`;
