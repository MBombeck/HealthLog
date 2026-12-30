"use client";

import { onDemandSheet } from "@/components/layout/on-demand-sheet";

/** The sheets of the Care page, which load with their first open. */
export const CareCustomizeSheet = onDemandSheet(
  () => import("./care-customize-sheet").then((m) => m.CareCustomizeSheet),
  (props) => props.onOpenChange(false),
);

export const ReminderFormSheet = onDemandSheet(
  () =>
    import("@/components/measurement-reminders/checkups/reminder-form-sheet").then(
      (m) => m.ReminderFormSheet,
    ),
  (props) => props.onClose(),
);
