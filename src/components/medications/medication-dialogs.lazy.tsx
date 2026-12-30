"use client";

import dynamic from "next/dynamic";

import { openOnDemand } from "@/components/ui/open-on-demand";

/** The dialogs of the medication list, which load with their first open. */
export const MedicationWizardDialog = openOnDemand(
  dynamic(
    () =>
      import("./wizard/medication-wizard-dialog").then(
        (m) => m.MedicationWizardDialog,
      ),
    { ssr: false },
  ),
);

export const TakeAllDueDialog = openOnDemand(
  dynamic(
    () => import("./take-all-due-dialog").then((m) => m.TakeAllDueDialog),
    { ssr: false },
  ),
);

export const MedicationCategoriesSheet = openOnDemand(
  dynamic(
    () =>
      import("./medication-categories-sheet").then(
        (m) => m.MedicationCategoriesSheet,
      ),
    { ssr: false },
  ),
);
