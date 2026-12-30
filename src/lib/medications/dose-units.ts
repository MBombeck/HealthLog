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

/** The `dose` contract, printed on every schema that carries the field. */
export const DOSE_DESCRIPTION = `Free text, at most 50 characters. HealthLog's own forms write "{amount} {unit}" with the unit as a key: ${DOSE_UNIT_KEYS.join(", ")}. The list grows (\`sachets\` and \`pumps\` since v1.51), so a client that does not know a unit shows and keeps it as it stands: leave \`dose\` out of an update that does not change it, or send the stored text back.`;
