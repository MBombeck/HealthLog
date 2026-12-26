/**
 * The medicine registries by name, without the search templates
 * (`leaflet-registries.ts`): the account hook checks the stored choice on
 * every page, and only the medication pages build a link.
 */

/** The registries a person can pick, as ISO 3166 alpha-2 codes plus `EU`. */
export const MEDICINE_REGISTRIES = [
  "PL",
  "DE",
  "ES",
  "FR",
  "GB",
  "BE",
  "NL",
  "US",
  "CA",
  "AU",
  "BR",
  "EU",
] as const;

export type MedicineRegistry = (typeof MEDICINE_REGISTRIES)[number];

/** What the setting stores: a registry, or `NONE` for no leaflet search. */
export const MEDICINE_REGISTRY_CHOICES = [
  ...MEDICINE_REGISTRIES,
  "NONE",
] as const;

export type MedicineRegistryChoice = (typeof MEDICINE_REGISTRY_CHOICES)[number];

export function isMedicineRegistryChoice(
  value: unknown,
): value is MedicineRegistryChoice {
  return (
    typeof value === "string" &&
    (MEDICINE_REGISTRY_CHOICES as readonly string[]).includes(value)
  );
}
