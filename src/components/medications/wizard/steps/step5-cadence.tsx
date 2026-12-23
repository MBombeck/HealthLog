"use client";

import { encodeCadence } from "@/components/medications/scheduling/cadence-picker";
import { useTranslations } from "@/lib/i18n/context";

import type { WizardPayload } from "../wizard-payload";
import type { StepProps } from "./step1-name";

/**
 * The seven cadence rows surfaced in Step 5. Each maps to a (mode,
 * cadenceKind) decision. "Einmalig" flips the wizard onto the
 * one-shot path; "Bei Bedarf" (v1.16.11, #316) onto the as-needed
 * path (no schedule at all); every other row stays recurring.
 */
type Step5Row =
  | "daily"
  | "weekdays"
  | "everyNWeeks"
  | "monthly"
  | "rolling"
  | "oneShot"
  | "asNeeded";

const STEP5_ROWS: readonly Step5Row[] = [
  "daily",
  "weekdays",
  "everyNWeeks",
  "monthly",
  "rolling",
  "oneShot",
  "asNeeded",
];

function rowFromPayload(payload: WizardPayload): Step5Row | null {
  if (payload.mode === "oneShot") return "oneShot";
  if (payload.mode === "asNeeded") return "asNeeded";
  if (payload.mode === "recurring") {
    switch (payload.cadence.kind) {
      case "daily":
      case "weekdays":
      case "everyNWeeks":
      case "monthly":
      case "rolling":
        return payload.cadence.kind;
      default:
        return null;
    }
  }
  return null;
}

export function Step5Cadence({ payload, applyPartial }: StepProps) {
  const { t } = useTranslations();
  const current = rowFromPayload(payload);
  return (
    <div
      role="radiogroup"
      aria-label={t("medications.wizard.steps.step5.title")}
      className="space-y-2"
      data-slot="wizard-step5"
    >
      {STEP5_ROWS.filter(
        // A one-time dose is the whole medication: picked beside another
        // schedule it would drop that one on save.
        (row) => row !== "oneShot" || payload.schedules.length === 1,
      ).map((row) => {
        const selected = current === row;
        const label = t(`medications.wizard.cadence.${row}.label`);
        const description = t(`medications.wizard.cadence.${row}.description`);
        return (
          <label
            key={row}
            className={[
              "block min-h-11 cursor-pointer rounded-md border p-3 transition-colors",
              selected
                ? "border-primary bg-primary/5"
                : "border-border hover:bg-muted/40",
            ].join(" ")}
            data-slot="wizard-cadence-row"
            data-row={row}
            data-selected={selected ? "true" : "false"}
          >
            <input
              type="radio"
              name="wizard-cadence"
              value={row}
              checked={selected}
              onChange={() => applyPartial(rowPick(row, payload))}
              className="sr-only"
              aria-label={label}
            />
            <div className="text-sm font-medium">{label}</div>
            <p
              className="text-muted-foreground mt-0.5 text-xs"
              data-slot="wizard-cadence-description"
            >
              {description}
            </p>
          </label>
        );
      })}
    </div>
  );
}

/**
 * What picking a row changes on the draft. The end date is not part of it: a
 * one-time dose ends on its start date in the body and on the screen, and the
 * end the person chose is still there when they pick another row after it.
 */
export function rowPick(
  row: Step5Row,
  payload: WizardPayload,
): Partial<WizardPayload> {
  // v1.16.11 — as-needed clears schedule configuration: the wizard emits an
  // empty `schedules` array on save (`buildCreateBody`), so the cadence value
  // left on the draft is inert.
  if (row === "asNeeded") return { mode: "asNeeded" };
  return {
    mode: row === "oneShot" ? "oneShot" : "recurring",
    cadence: encodeCadence(row, payload.subControls),
  };
}
