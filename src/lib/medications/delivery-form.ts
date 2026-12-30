/**
 * How a medication is taken, as the API names it and as the row stores it.
 *
 * `TOPICAL` (on the skin, #2278) is stored as `delivery_form = OTHER` plus
 * `applied_to_skin`: the previous image reads the column with a client that
 * rejects an enum value it was not built with, so a new value there would
 * break its medication list. The flag counts only beside OTHER, because that
 * image can move the form to ORAL without knowing the flag.
 */
import type { MedicationDeliveryForm as StoredForm } from "@/generated/prisma/client";

/**
 * Route of administration. Decoupled from `treatmentClass`:
 * the injection-site picker surfaces for any `INJECTION` dose, and a
 * one-time injection is `oneShot: true` + `deliveryForm: "INJECTION"`.
 * ORAL is the default the migration backfilled onto every existing row.
 * TOPICAL is on the skin; the row stores it as OTHER with a flag
 * (above).
 */
export const MEDICATION_DELIVERY_FORM_VALUES = [
  "ORAL",
  "INJECTION",
  "TOPICAL",
  "OTHER",
] as const;
export type MedicationDeliveryForm =
  (typeof MEDICATION_DELIVERY_FORM_VALUES)[number];

/** Coerce a served `deliveryForm` string onto the closed list. */
export function asMedicationDeliveryForm(
  value: string | undefined,
): MedicationDeliveryForm {
  return MEDICATION_DELIVERY_FORM_VALUES.find((v) => v === value) ?? "ORAL";
}

/** SNOMED CT "Cutaneous route": what `TOPICAL` is in a FHIR export. */
export const SNOMED_CUTANEOUS_ROUTE = "448598008";

interface StoredDelivery {
  deliveryForm: StoredForm;
  appliedToSkin: boolean;
}

/** The form the API serves for a stored row. */
export function shownDeliveryForm(row: StoredDelivery): MedicationDeliveryForm {
  return row.deliveryForm === "OTHER" && row.appliedToSkin
    ? "TOPICAL"
    : row.deliveryForm;
}

/** The two columns a form from a request is stored in. */
export function storedDeliveryForm(
  form: MedicationDeliveryForm,
): StoredDelivery {
  return form === "TOPICAL"
    ? { deliveryForm: "OTHER", appliedToSkin: true }
    : { deliveryForm: form, appliedToSkin: false };
}

/** A row as it may leave the server: one form, the flag folded into it. */
export function withShownDeliveryForm<T extends StoredDelivery>(row: T) {
  const { appliedToSkin: _flag, ...rest } = row;
  const deliveryForm: string = shownDeliveryForm(row);
  return { ...rest, deliveryForm };
}
