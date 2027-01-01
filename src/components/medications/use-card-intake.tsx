"use client";

import { useState, type ReactNode } from "react";

import type { IntakeControl } from "@/components/medications/already-recorded-toast";
import type { LogIntakeMedication } from "@/components/medications/log-intake-dialog";
import { LogIntakeDialog } from "@/components/medications/medication-dialogs.lazy";
import { useInjectionSitePrompt } from "@/components/medications/use-injection-site-prompt";
import { useMedicationIntake } from "@/components/medications/use-medication-intake";
import type { IntakeOutcome } from "@/components/medications/intake-form/intake-form";
import type { TakeSlot } from "@/lib/medications/dose-state/pill";
import type { InjectionSiteKey } from "@/lib/medications/injection-sites";

/**
 * The take and skip of a card, a table row and the detail page. They record
 * the dose the control names. With none open behind and none within six hours
 * (`binding: "extra"`), or right after a take with the next dose over an hour
 * off (`asks`), they record nothing and open the intake form, where the person
 * says what they took and when. Render `dialog` once.
 */
export function useCardIntake(
  medication: Pick<
    LogIntakeMedication,
    "id" | "name" | "dose" | "unitsPerDose" | "schedules"
  > & {
    note?: string | null;
    deliveryForm?: string | null;
    offeredInjectionSites?: string[] | null;
  },
  siteHistory?: ReadonlyArray<InjectionSiteKey>,
  control?: IntakeControl,
): {
  intakeLoading: string | null;
  recordIntake: (skipped: boolean, slot: TakeSlot | null) => void;
  dialog: ReactNode;
} {
  const sitePrompt = useInjectionSitePrompt(medication, siteHistory);
  const { intakeLoading, recordIntake } = useMedicationIntake({
    medication,
    onRecorded: sitePrompt.onRecorded,
    control,
  });
  const [form, setForm] = useState<{
    outcome: IntakeOutcome;
    slotAt: string | undefined;
  } | null>(null);

  return {
    intakeLoading,
    recordIntake: (skipped, slot) => {
      if (opensIntakeForm(slot)) {
        setForm({
          outcome: skipped ? "skipped" : "taken",
          slotAt: slot?.at.toISOString(),
        });
      } else void recordIntake(skipped, slot);
    },
    dialog: (
      <>
        {sitePrompt.dialog}
        {form ? (
          <LogIntakeDialog
            open
            onOpenChange={(open) => !open && setForm(null)}
            initialOutcome={form.outcome}
            initialSlotAt={form.slotAt}
            control={control}
            medications={[
              {
                id: medication.id,
                name: medication.name,
                dose: medication.dose,
                unitsPerDose: medication.unitsPerDose,
                note: medication.note,
                deliveryForm: medication.deliveryForm,
                offeredInjectionSites:
                  medication.offeredInjectionSites ?? undefined,
                schedules: medication.schedules,
                active: true,
                intakeActionable: true,
              },
            ]}
          />
        ) : null}
      </>
    ),
  };
}

/** Whether a tap has no dose to record and opens the form instead. */
export function opensIntakeForm(slot: TakeSlot | null): boolean {
  return slot?.binding === "extra" || slot?.asks === true;
}
