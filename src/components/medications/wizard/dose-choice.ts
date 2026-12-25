import type { MedicationDeliveryForm } from "@/lib/validations/medication";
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
 * What choosing an amount and a unit sets besides the two. A counted dose
 * sets the units per dose with it, so the supply count follows "2 tablets"
 * without a second question. An application hides both fields for the units,
 * so what stood in them must not hold a step, and the preset "Oral" is no way
 * to take one; any other form was somebody's choice and stays.
 */
export function doseChoice(
  payload: Pick<WizardPayload, "doseUnit" | "deliveryForm">,
  doseAmount: string,
  doseUnit: string,
): Partial<WizardPayload> {
  const next: Partial<WizardPayload> = { doseAmount, doseUnit };
  if (!isUnmeasuredDose(doseUnit)) {
    const unitsPerDose = countedUnits(doseAmount, doseUnit);
    return unitsPerDose === null ? next : { ...next, unitsPerDose };
  }
  const deliveryForm: MedicationDeliveryForm = "TOPICAL";
  return {
    ...next,
    unitsPerDose: "1",
    scheduleUnitsPerDose: "",
    ...(payload.doseUnit !== doseUnit &&
      payload.deliveryForm === "ORAL" && { deliveryForm }),
  };
}
