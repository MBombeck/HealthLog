import type { MedicationDeliveryForm } from "@/lib/medications/delivery-form";
import { isUnmeasuredDose } from "@/lib/medications/dose-units";
import { parseUnitsPerDoseInput } from "@/lib/medications/units-per-dose";

import type { WizardPayload } from "./wizard-payload";

/**
 * Units counted from the supply one by one. With one of these the dose
 * itself says how many units a dose takes ("2 tablets"), so the step does not
 * ask "tablets per dose" a second time; with a strength unit (mg, ml, …) it
 * does, because "5 mg" does not say how many tablets that is.
 */
const COUNT_UNITS = new Set([
  "tablets",
  "capsules",
  "sachets",
  "drops",
  "puffs",
  "sprays",
  "pumps",
  "pieces",
]);

/** The units a counted dose takes from the supply, or null when unreadable. */
export function countedUnits(amount: string, unit: string): string | null {
  if (!COUNT_UNITS.has(unit)) return null;
  const value = parseUnitsPerDoseInput(amount.trim());
  return value === null ? null : String(value);
}

/**
 * The form a unit brings along. The preset "Oral" is no way to take an
 * application, so it moves to the skin, and back with the next unit unless
 * somebody chose the form in between.
 */
export function formForUnit(
  payload: Pick<WizardPayload, "doseUnit" | "deliveryForm" | "formFromUnit">,
  doseUnit: string,
): Partial<WizardPayload> {
  if (!isUnmeasuredDose(doseUnit)) {
    return payload.formFromUnit && payload.deliveryForm === "TOPICAL"
      ? { deliveryForm: "ORAL", formFromUnit: false }
      : {};
  }
  return payload.doseUnit !== doseUnit && payload.deliveryForm === "ORAL"
    ? { deliveryForm: "TOPICAL", formFromUnit: true }
    : {};
}

/** The form somebody chose: it stays whatever the unit. */
export function formChoice(
  deliveryForm: MedicationDeliveryForm,
): Partial<WizardPayload> {
  return { deliveryForm, formFromUnit: false };
}

/**
 * What choosing an amount and a unit sets besides the two. A counted dose
 * sets the units per dose with it, so the supply count follows "2 tablets"
 * without a second question. An application hides both fields for the units,
 * so what stood in them must not hold a step.
 */
export function doseChoice(
  payload: Parameters<typeof formForUnit>[0],
  doseAmount: string,
  doseUnit: string,
): Partial<WizardPayload> {
  const next: Partial<WizardPayload> = {
    doseAmount,
    doseUnit,
    ...formForUnit(payload, doseUnit),
  };
  if (!isUnmeasuredDose(doseUnit)) {
    const unitsPerDose = countedUnits(doseAmount, doseUnit);
    return unitsPerDose === null ? next : { ...next, unitsPerDose };
  }
  return { ...next, unitsPerDose: "1", scheduleUnitsPerDose: "" };
}
