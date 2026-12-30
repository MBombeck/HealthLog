"use client";

import dynamic from "next/dynamic";

import { openOnDemand } from "@/components/ui/open-on-demand";

/** The dialogs of the medication pages, which load with their first open. */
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

export const LedgerAddDialog = openOnDemand(
  dynamic(
    () => import("./dose-history-add-dialog").then((m) => m.LedgerAddDialog),
    { ssr: false },
  ),
);

export const BackfillDosesSheet = openOnDemand(
  dynamic(
    () => import("./backfill-doses-sheet").then((m) => m.BackfillDosesSheet),
    { ssr: false },
  ),
);

export const RetargetSheet = openOnDemand(
  dynamic(
    () =>
      import("./detail/efficacy/retarget-sheet").then((m) => m.RetargetSheet),
    { ssr: false },
  ),
);

export const SideEffectLogSheet = openOnDemand(
  dynamic(
    () => import("./side-effect-log-sheet").then((m) => m.SideEffectLogSheet),
    { ssr: false },
  ),
);

export const LogIntakeDialog = openOnDemand(
  dynamic(() => import("./log-intake-dialog").then((m) => m.LogIntakeDialog), {
    ssr: false,
  }),
);

export const LogInjectionSiteDialog = openOnDemand(
  dynamic(
    () =>
      import("./log-injection-site-dialog").then(
        (m) => m.LogInjectionSiteDialog,
      ),
    { ssr: false },
  ),
);
